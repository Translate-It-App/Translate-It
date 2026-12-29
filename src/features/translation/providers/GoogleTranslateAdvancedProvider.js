import { BaseTranslateProvider } from "@/features/translation/providers/BaseTranslateProvider.js";
import { ProviderNames } from "@/features/translation/providers/ProviderConstants.js";
import { ErrorTypes } from "@/shared/error-management/ErrorTypes.js";
import { getCanonicalCode, getProviderLanguageCode, PROVIDER_SUPPORTED_LANGUAGES } from "@/shared/config/languageConstants.js";
import { AUTO_DETECT_VALUE } from "@/shared/constants/core.js";
import { TRANSLATION_CONSTANTS } from "@/shared/config/translationConstants.js";
import { TraditionalTextProcessor, getTextInfo } from "./utils/TraditionalTextProcessor.js";

const RPC_ID = "MkEWBc";
const MODEL_ADVANCED = 1;
const ENDPOINT = "https://translate.google.com/_/TranslateWebserverUi/data/batchexecute?rpcids=MkEWBc";

function invalidResponse(message = "Google Advanced response has invalid format") {
  const error = new Error(message);
  error.type = ErrorTypes.API_RESPONSE_INVALID;
  return error;
}

function decodeFrames(text) {
  const body = text.replace(/^\)\]\}'(?:\r?\n)?/u, "");
  const unframedJson = body.trimStart();
  if (unframedJson.startsWith("[")) {
    try {
      const envelope = JSON.parse(unframedJson);
      if (!Array.isArray(envelope)) throw invalidResponse();
      return [envelope];
    } catch {
      throw invalidResponse();
    }
  }
  const lines = body.split(/\r?\n/u).filter(Boolean);
  const frames = [];
  for (let index = 0; index < lines.length;) {
    const length = Number(lines[index]);
    if (!Number.isInteger(length) || length < 0 || index + 1 >= lines.length) {
      throw invalidResponse();
    }
    const frame = lines[index + 1];
    if (new TextEncoder().encode(frame).length !== length && frame.length + 2 !== length) throw invalidResponse();
    try {
      frames.push(JSON.parse(frame));
    } catch {
      throw invalidResponse();
    }
    index += 2;
  }
  return frames;
}

function parseRpcResponse(raw) {
  let frames;
  if (typeof raw === "string") frames = decodeFrames(raw);
  else if (Array.isArray(raw)) frames = [raw];
  else throw invalidResponse();

  const record = frames.flat().find(item =>
    Array.isArray(item) && item[0] === "wrb.fr" && item[1] === RPC_ID && typeof item[2] === "string");
  if (!record) throw invalidResponse("Google Advanced RPC record is missing");
  let payload;
  try {
    payload = JSON.parse(record[2]);
  } catch {
    throw invalidResponse();
  }
  if (!Array.isArray(payload) || !Array.isArray(payload[1]) || typeof payload[2] !== "string") {
    throw invalidResponse();
  }
  return { payload, detectedLanguage: payload[2] };
}

function findTranslationRows(value, rows = []) {
  if (!Array.isArray(value)) return rows;
  if (value.length >= 8 && typeof value[0] === "string" && typeof value[6] === "string") {
    rows.push({ translated: value[0], source: value[6], pos: value[10] ?? "" });
    return rows;
  }
  for (const child of value) findTranslationRows(child, rows);
  return rows;
}

function normalizeEcho(value) {
  return String(value ?? "").replace(/\u00a0/gu, " ").replace(/[\u200b-\u200f\ufeff]/gu, "").replace(/\s+/gu, " ").trim();
}

function alignEchoAtRowJoins(actual, expected, joins) {
  const actualChars = Array.from(normalizeEcho(actual));
  const expectedChars = Array.from(normalizeEcho(expected));
  const rawChars = Array.from(actual);
  const joinPositions = joins.map(join =>
    Array.from(normalizeEcho(rawChars.slice(0, join).join(""))).length);
  const alignedJoins = [];
  let expectedIndex = 0;
  for (let actualIndex = 0; actualIndex <= actualChars.length; actualIndex++) {
    while (joinPositions[alignedJoins.length] === actualIndex) {
      const hasWhitespace = /\s/u.test(expectedChars[expectedIndex] ?? "");
      const precedingCharacter = expectedChars[expectedIndex - 1] ?? "";
      while (/\s/u.test(expectedChars[expectedIndex] ?? "")
        && actualChars[actualIndex] !== expectedChars[expectedIndex]
        && expectedIndex < expectedChars.length) {
        expectedIndex++;
      }
      alignedJoins.push({
        hasSentenceWhitespace: hasWhitespace && /[.!?。！？]/u.test(precedingCharacter),
      });
    }
    if (actualIndex < actualChars.length && actualChars[actualIndex] !== expectedChars[expectedIndex++]) return null;
  }
  return expectedIndex === expectedChars.length && alignedJoins.length === joins.length ? alignedJoins : null;
}

function splitTranslatedSegments(text) {
  const parts = text.split("[[---]]");
  return parts.map((part, index) => {
    if (index > 0) part = part.replace(/^\r?\n/u, "");
    if (index < parts.length - 1) part = part.replace(/\r?\n$/u, "");
    return part;
  });
}

function scrubTranslatedSegment(text) {
  const [, leading, content, trailing] = String(text).match(/^(\s*)([\s\S]*?)(\s*)$/u);
  if (!content) return text;
  return `${leading}${TraditionalTextProcessor.scrubBidiArtifacts(content)}${trailing}`;
}

function usesSpacesBetweenWords(language) {
  const code = getCanonicalCode(language);
  if (!code || code === "auto"
    || !PROVIDER_SUPPORTED_LANGUAGES.google.some(supported => getCanonicalCode(supported) === code)) return false;
  return !/^(zh(?:-|$)|yue$|ja$|th$|lo$|km$|my$|bo$|dz$)/u.test(code);
}

function restoreRowBoundarySpaces(translated, joins, targetLanguage) {
  const translatedChars = Array.from(translated);
  const cuts = [0, ...joins.map(join => join.translated), translatedChars.length];
  let result = "";
  for (let index = 0; index < cuts.length - 1; index++) {
    const fragment = scrubTranslatedSegment(translatedChars.slice(cuts[index], cuts[index + 1]).join(""));
    if (index > 0 && usesSpacesBetweenWords(targetLanguage)) {
      const join = joins[index - 1];
      const left = Array.from(result).at(-1);
      const right = Array.from(fragment)[0];
      if (join.hasSentenceWhitespace
        && left && right && !/\s/u.test(left) && !/\s/u.test(right)
        && /[\p{L}\p{N}.!?。！？]/u.test(left) && /[\p{L}\p{N}]/u.test(right)) {
        result += " ";
      }
    }
    result += fragment;
  }
  return result;
}

function reconstruct(sourceTexts, rows, targetLanguage) {
  if (!rows.length) throw invalidResponse("Google Advanced translation rows are missing");
  if (sourceTexts.length > 1 && sourceTexts.some(text => text.includes("[[---]]"))) {
    throw invalidResponse("Google Advanced source contains a delimiter collision");
  }
  const fail = message => { throw invalidResponse(message); };
  if (sourceTexts.length > 1) {
    const countDelimiters = text => (text.match(/\[\[---\]\]/gu) || []).length;
    const rowDelimiterCount = rows.reduce((count, row) =>
      count + countDelimiters(row.source) + countDelimiters(row.translated), 0);
    const joinedRowsDelimiterCount = countDelimiters(rows.map(row => row.source).join(""))
      + countDelimiters(rows.map(row => row.translated).join(""));
    if (joinedRowsDelimiterCount !== rowDelimiterCount) {
      fail("Google Advanced delimiter crosses response row boundaries");
    }
  }
  if (sourceTexts.length === 1) {
    if (rows.some(row => !normalizeEcho(row.source) && row.translated.trim())) {
      fail("Google Advanced translation has no source owner");
    }
    const echoedSource = rows.map(row => row.source).join("");
    let sourceOffset = 0;
    let translatedOffset = 0;
    const joins = rows.slice(1).map((row, index) => {
      sourceOffset += Array.from(rows[index].source).length;
      translatedOffset += Array.from(rows[index].translated).length;
      return { source: sourceOffset, translated: translatedOffset };
    });
    const sourceAlignment = alignEchoAtRowJoins(echoedSource, sourceTexts[0], joins.map(join => join.source));
    if (!sourceAlignment) {
      fail("Google Advanced source echoes do not match");
    }
    const translatedText = rows.map(row => row.translated).join("");
    const translated = sourceTexts[0].includes("[[---]]") ? translatedText
      : restoreRowBoundarySpaces(translatedText, joins.map((join, index) => ({
        translated: join.translated,
        ...sourceAlignment[index],
      })), targetLanguage);
    if (sourceTexts[0].trim() ? !translated.trim() : !!translated.trim()) fail("Google Advanced translation is empty or unowned");
    return [translated];
  }
  if (rows.every((row, index) => normalizeEcho(row.source) === normalizeEcho(sourceTexts[index])
    && index < sourceTexts.length)) {
    if (rows.length !== sourceTexts.length) fail("Google Advanced response contains unowned rows");
    const directTranslations = rows.map(row => row.translated);
    if (directTranslations.some(text => text.includes("[[---]]"))) {
      fail("Google Advanced translation contains an unexpected delimiter");
    }
    if (directTranslations.some((text, index) => sourceTexts[index].trim() ? !text.trim() : !!text.trim())) {
      fail("Google Advanced translation is empty or unowned");
    }
    return directTranslations.map(scrubTranslatedSegment);
  }
  const originalParts = [];
  const originalPartJoins = [];
  const translatedPartJoins = [];
  const translatedParts = [];
  let originalPart = "";
  let originalJoins = [];
  let translatedJoins = [];
  let hasOriginalPartRow = false;
  let translatedPart = "";
  let inStructuralDelimiterZone = false;
  for (const row of rows) {
    const sourceDelimiters = (row.source.match(/\[\[---\]\]/gu) || []).length;
    const translatedDelimiters = (row.translated.match(/\[\[---\]\]/gu) || []).length;
    const structural = row.source.trim() === "[[---]]";
    if (structural) {
      if (sourceDelimiters !== 1 || translatedDelimiters !== 1
        || row.translated.replace(/\[\[---\]\]/gu, "").trim()) fail("Google Advanced structural row is invalid");
      if (!inStructuralDelimiterZone) {
        originalParts.push(originalPart);
        originalPartJoins.push(originalJoins);
        translatedPartJoins.push(translatedJoins);
        translatedParts.push(translatedPart);
        originalPart = "";
        originalJoins = [];
        translatedJoins = [];
        hasOriginalPartRow = false;
        translatedPart = "";
      } else {
        const nextSourceIndex = originalParts.length;
        if (nextSourceIndex < sourceTexts.length - 1 && !normalizeEcho(sourceTexts[nextSourceIndex])) {
          originalParts.push(originalPart);
          originalPartJoins.push(originalJoins);
          translatedPartJoins.push(translatedJoins);
          translatedParts.push(translatedPart);
          originalPart = "";
          originalJoins = [];
          translatedJoins = [];
          hasOriginalPartRow = false;
          translatedPart = "";
        }
      }
      inStructuralDelimiterZone = true;
      continue;
    }
    inStructuralDelimiterZone = false;
    if (hasOriginalPartRow) {
      originalJoins.push(Array.from(originalPart).length);
      translatedJoins.push(Array.from(translatedPart).length);
    }
    if (sourceDelimiters !== translatedDelimiters) fail("Google Advanced row delimiter boundaries do not match");
    const sourceSegments = row.source.split("[[---]]");
    const translatedSegments = splitTranslatedSegments(row.translated);
    if (sourceSegments.length !== translatedSegments.length) fail("Google Advanced row segment cardinality does not match");
    for (let index = 0; index < sourceSegments.length; index++) {
      if (!normalizeEcho(sourceSegments[index]) && translatedSegments[index].trim()) {
        fail("Google Advanced translation has no source owner");
      }
      originalPart += sourceSegments[index];
      translatedPart += translatedSegments[index];
      if (index < sourceSegments.length - 1) {
        originalParts.push(originalPart);
        originalPartJoins.push(originalJoins);
        translatedPartJoins.push(translatedJoins);
        translatedParts.push(translatedPart);
        originalPart = "";
        originalJoins = [];
        translatedJoins = [];
        hasOriginalPartRow = false;
        translatedPart = "";
      }
    }
    hasOriginalPartRow = true;
  }
  originalParts.push(originalPart);
  originalPartJoins.push(originalJoins);
  translatedPartJoins.push(translatedJoins);
  translatedParts.push(translatedPart);
  if (originalParts.length !== sourceTexts.length) {
    fail("Google Advanced source echoes do not match");
  }
  const sourceAlignments = originalParts.map((part, index) =>
    alignEchoAtRowJoins(part, sourceTexts[index], originalPartJoins[index]));
  if (sourceAlignments.some(alignment => !alignment)) {
    fail("Google Advanced source echoes do not match");
  }
  const output = translatedParts.map((text, index) =>
    restoreRowBoundarySpaces(
      text, translatedPartJoins[index].map((translated, joinIndex) => ({
        translated,
        ...sourceAlignments[index][joinIndex],
      })), targetLanguage,
    ));
  if (output.some((item, index) => sourceTexts[index].trim() ? !item.trim() : !!item.trim())) {
    throw invalidResponse("Google Advanced translation is empty or unowned");
  }
  return output;
}

export class GoogleTranslateAdvancedProvider extends BaseTranslateProvider {
  static type = "translate";
  static displayName = "Google Translate (Advanced)";
  static reliableJsonMode = false;
  static supportsDictionary = false;
  static supportsStreaming = TRANSLATION_CONSTANTS.SUPPORTS_STREAMING.GOOGLE;
  static chunkingStrategy = TRANSLATION_CONSTANTS.CHUNKING_STRATEGIES.GOOGLE;
  static characterLimit = TRANSLATION_CONSTANTS.CHARACTER_LIMITS.GOOGLE;
  static maxChunksPerBatch = TRANSLATION_CONSTANTS.MAX_CHUNKS_PER_BATCH.GOOGLE;

  constructor() {
    super(ProviderNames.GOOGLE_TRANSLATE_ADVANCED);
  }

  _getLangCode(lang) {
    if (!lang || lang === AUTO_DETECT_VALUE) return "auto";
    return getProviderLanguageCode(lang, "GOOGLE");
  }

  async _translateChunk(chunkTexts, sourceLang, targetLang, translateMode, abortController, retryAttempt, segmentCount, chunkIndex, totalChunks, options = {}) {
    const sourceTexts = chunkTexts.map(item => getTextInfo(item).text);
    const combinedText = sourceTexts.join(TRANSLATION_CONSTANTS.TEXT_DELIMITER);
    const payload = [[combinedText, this._getLangCode(sourceLang), this._getLangCode(targetLang), MODEL_ADVANCED, null, 1], []];
    const rpcRequest = [[RPC_ID, JSON.stringify(payload), null, "generic"]];
    const body = new URLSearchParams({ "f.req": JSON.stringify([rpcRequest]) });
    const response = await this._executeApiCall({
      url: ENDPOINT,
      fetchOptions: {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" },
        body: body.toString(),
        credentials: "omit",
      },
      extractResponse: async response => {
        const { payload: parsed, detectedLanguage } = parseRpcResponse(await response.text());
        const rows = findTranslationRows(parsed[1]);
        const translatedText = reconstruct(sourceTexts, rows, this._getLangCode(targetLang));
        this._setExecutionDetectedLanguage(options, detectedLanguage);
        return { translatedText };
      },
      context: "googleadvanced-translate-chunk",
      abortController,
      sessionId: options.sessionId,
      charCount: this._calculateTraditionalCharCount(chunkTexts),
      originalCharCount: options.originalCharCount || TraditionalTextProcessor.calculateTraditionalCharCount(chunkTexts),
      callPurpose: options.callPurpose,
    });

    return chunkTexts.length === 1 ? response.translatedText[0] : response.translatedText;
  }
}

export { parseRpcResponse, reconstruct, RPC_ID, MODEL_ADVANCED };
