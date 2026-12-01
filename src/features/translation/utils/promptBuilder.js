// src/features/translation/utils/promptBuilder.js
import {
  getPromptAsync,
  getPromptAutoAsync,
  getPromptBASESelectAsync,
  getPromptPopupTranslateAsync,
  getPromptBASEFieldAsync,
  getPromptBASEFieldAutoAsync,
  getEnableDictionaryAsync,
  getPromptDictionaryAsync,
  getPromptBASEBatchAsync, // Import the new getter
  getPromptBASEAIBatchAsync,
  getPromptBASEAIBatchAutoAsync,
  getPromptBASEScreenCaptureAsync,
  getSourceLanguageAsync,
  TranslationMode,
  CONFIG,
} from "@/shared/config/config.js";
import { HISTORICAL_PROMPT_DEFAULTS } from '@/shared/config/promptHistoricalDefaults.js';

import { getLanguageNameFromCode, getCanonicalCode } from '@/shared/config/languageConstants.js';
import { shouldUseAutoPromptAsync } from '@/features/translation/utils/bilingualPromptHelper.js';
import { isStructuredBatchMode } from '@/features/translation/utils/translationModeHelper.js';

import { getScopedLogger } from '@/shared/logging/logger.js';
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js';
import { NewlineManager } from '@/features/translation/utils/NewlineManager.js';
const logger = getScopedLogger(LOG_COMPONENTS.BACKGROUND, 'promptBuilder');

export function getPromptDirectionConstraint({
  explicitWindowTarget = false,
  mixedLanguageRisk = false,
  forceForwardPrompt = false,
} = {}) {
  return [
    explicitWindowTarget === true
      && 'Request constraint: The requested target language is authoritative. Translate into it; do not swap or reverse the language direction.',
    mixedLanguageRisk === true
      && 'Request constraint: The input may contain multiple source languages. Translate each item into the requested target as written; do not infer one source language or swap/reverse the language direction.',
    forceForwardPrompt === true && explicitWindowTarget !== true && mixedLanguageRisk !== true
      && 'Request constraint: The source language is unresolved. Translate into the requested target; do not assume a fixed source language or reverse the direction.',
  ].filter(Boolean).join('\n\n');
}

export async function resolvePromptSourceName(sourceLang, allowAutoSourceResolution) {
  let actualSourceLang = sourceLang;
  if (actualSourceLang === 'auto' && allowAutoSourceResolution) {
    actualSourceLang = await getSourceLanguageAsync();
    if (actualSourceLang === 'auto') actualSourceLang = 'en';
  }
  if (!actualSourceLang || actualSourceLang === 'auto') return 'the input language';
  const capitalize = (value) => value.charAt(0).toUpperCase() + value.slice(1);
  return capitalize(getLanguageNameFromCode(getCanonicalCode(actualSourceLang)) || actualSourceLang);
}

export function makeStockPromptForwardOnly(template, { sourceUnresolved = false } = {}) {
  if (typeof template !== 'string') return template;
  const rewrite = (key, before, after) => (
    template === CONFIG[key] || HISTORICAL_PROMPT_DEFAULTS[key]?.some((entry) => template === (entry?.value ?? entry))
      ? template.replace(before, after)
      : null
  );
  const field = rewrite('PROMPT_BASE_FIELD',
    'accurately and fluently translate text between $_{SOURCE} and $_{TARGET}, or from any other language into $_{TARGET}, depending on the input.',
    sourceUnresolved
      ? 'accurately and fluently translate text into $_{TARGET}.'
      : 'accurately and fluently translate text from $_{SOURCE} into $_{TARGET}.',
  );
  if (field !== null || !sourceUnresolved) return field ?? template;
  return rewrite('PROMPT_TEMPLATE', 'from $_{SOURCE} (or any other language) into $_{TARGET}', 'into $_{TARGET}')
    ?? rewrite('PROMPT_BASE_BATCH',
      'translate a batch of texts from $_{SOURCE} to $_{TARGET}',
      'translate each text in the batch into $_{TARGET}',
    )
    ?? rewrite('PROMPT_BASE_AI_BATCH',
      'Translate from $_{SOURCE} to $_{TARGET}.',
      'Translate each input item into $_{TARGET}.',
    )
    ?? rewrite('PROMPT_BASE_AI_FOLLOWUP',
      'Continue translating from $_{SOURCE} to $_{TARGET}.',
      'Continue translating each input item into $_{TARGET}.',
    )
    ?? rewrite('PROMPT_BASE_SELECT',
      'translate text from $_{SOURCE} into $_{TARGET}',
      'translate each text into $_{TARGET}',
    )
    ?? template;
}

function appendDirectionConstraint(prompt, options) {
  const constraint = getPromptDirectionConstraint(options);
  return constraint ? `${prompt}\n\n${constraint}` : prompt;
}

/**
 * بررسی می‌کند که آیا آبجکت ورودی مطابق با فرمت JSON خاص است
 * (آرایه‌ای از آبجکت‌ها که هر کدام دارای ویژگی text به‌صورت رشته هستند).
 *
 * @param {any} obj - آبجکت مورد بررسی.
 * @returns {boolean}
 */
function isSpecificTextJsonFormat(obj) {
  return (
    Array.isArray(obj) &&
    obj.length > 0 &&
    obj.every(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        typeof item.text === "string",
    )
  );
}

/**
 * ساخت پرامت نهایی بر اساس ورودی، زبان‌ها و حالت ترجمه.
 *
 * @param {string} text - متنی که باید ترجمه شود.
 * @param {string} sourceLang - زبان مبدا.
 * @param {string} targetLang - زبان مقصد.
 * @param {string} [translateMode=TranslationMode.Field] - حالت ترجمه (مانند Popup_Translate، Dictionary_Translation، و غیره).
 * @param {string} [providerType='translate'] - The type of the provider ('ai' or 'translate').
 * @returns {Promise<string>} - پرامت نهایی ساخته شده.
 */
export async function buildPrompt(
  text = "$_{TEXT}",
  sourceLang,
  targetLang,
  translateMode = TranslationMode.Field,
  providerType = 'translate',
  {
    instructionsOnly = false,
    explicitWindowTarget = false,
    mixedLanguageRisk = false,
    forceForwardPrompt = false,
    originalMode,
  } = {},
) {
  let isJsonMode = false;
  try {
    const parsedText = JSON.parse(text);
    if (isSpecificTextJsonFormat(parsedText)) {
      isJsonMode = true;
    }
  } catch {
    // Not JSON
  }

  const isAI = providerType === 'ai';

  // Use full language names for better AI performance
  // Capitalize first letter of language names for better presentation
  const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  
  const bilingualMode = translateMode === TranslationMode.Dictionary_Translation && originalMode
    ? originalMode
    : translateMode;
  const useAutoPrompt = await shouldUseAutoPromptAsync(sourceLang, bilingualMode)
    && explicitWindowTarget !== true
    && mixedLanguageRisk !== true
    && forceForwardPrompt !== true
    && !isStructuredBatchMode(translateMode);
  const sourceUnresolved = sourceLang === 'auto' && !useAutoPrompt;
  const direction = { explicitWindowTarget, mixedLanguageRisk, forceForwardPrompt: sourceUnresolved };
  const sourceName = await resolvePromptSourceName(sourceLang, useAutoPrompt);
  const targetName = capitalize(getLanguageNameFromCode(getCanonicalCode(targetLang)) || targetLang);

  // Resolve instructions from template
  const rawPromptTemplate = useAutoPrompt
    ? await getPromptAutoAsync()
    : await getPromptAsync();
  const promptTemplate = makeStockPromptForwardOnly(rawPromptTemplate, { sourceUnresolved });

  // Remove $_{TEXT} from prompt instructions since it will be replaced in the base prompt
  const promptInstructionsWithoutText = promptTemplate
    .replace(/\$_{TEXT}\s*/g, '')  // Remove $_{TEXT} placeholder and trailing whitespace
    .replace(/\n\s*$/g, '');        // Remove trailing empty lines

  const promptInstructions = promptInstructionsWithoutText
    .replace(/\$_{SOURCE}/g, sourceName)
    .replace(/\$_{TARGET}/g, targetName);

  // Handle AI provider batch translation for select_element or any JSON text
  if (isAI && (translateMode === TranslationMode.Select_Element || translateMode === TranslationMode.PDF || isJsonMode)) {
    logger.debug('AI provider in Batch mode. Using AI batch prompt.');
    const batchPromptTemplate = makeStockPromptForwardOnly(useAutoPrompt
      ? await getPromptBASEAIBatchAutoAsync()
      : await getPromptBASEAIBatchAsync(), { sourceUnresolved });

    let jsonCount = 1;
    try {
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) {
        jsonCount = parsed.length;
      } else if (parsed && Array.isArray(parsed.translations)) {
        jsonCount = parsed.translations.length;
      }
    } catch {
      // Ignore JSON parsing errors for count estimation
    }

    return appendDirectionConstraint(batchPromptTemplate
      .replace(/\$_{SOURCE}/g, sourceName)
      .replace(/\$_{TARGET}/g, targetName)
      .replace(/\$_{PROMPT_INSTRUCTIONS}/g, promptInstructions)
      .replace(/\$_{COUNT}/g, String(jsonCount))
      .replace(/\$_{TEXT}/g, text), direction);
  }


  // If mode is Select_Element and text is NOT JSON,
  // it means it's a pre-processed batch of texts. Use the batch prompt.
  if ((translateMode === TranslationMode.Select_Element || translateMode === TranslationMode.PDF) && !isJsonMode) {
    logger.debug('AI provider in structured batch mode. Using batch prompt.');
    const batchPromptTemplate = makeStockPromptForwardOnly(await getPromptBASEBatchAsync(), { sourceUnresolved });
    return appendDirectionConstraint(batchPromptTemplate
      .replace(/\$_{SOURCE}/g, sourceName)
      .replace(/\$_{TARGET}/g, targetName)
      .replace(/\$_{PROMPT_INSTRUCTIONS}/g, promptInstructions)
      .replace(/\$_{TEXT}/g, text), direction);
  }

  // For other cases, select the base prompt accordingly.
  let promptBase;
  if (isJsonMode) {
    // This handles reliable AI providers in structured batch modes, as they get raw JSON.
    promptBase = await getPromptBASESelectAsync();
  } else if (
    translateMode === TranslationMode.Popup_Translate ||
    translateMode === TranslationMode.Sidepanel_Translate
  ) {
    promptBase = await getPromptPopupTranslateAsync();
  } else if (await getEnableDictionaryAsync() && translateMode === TranslationMode.Dictionary_Translation) {
    promptBase = await getPromptDictionaryAsync();
  } else {
    // Fallback for simple field translation or other modes (Selection, Field, ScreenCapture, etc.)
    if (translateMode === TranslationMode.ScreenCapture) {
      promptBase = await getPromptBASEScreenCaptureAsync();
    } else {
      promptBase = useAutoPrompt 
        ? await getPromptBASEFieldAutoAsync() 
        : await getPromptBASEFieldAsync();
    }
  }

  // Now, build the final prompt by injecting languages and instructions.
  promptBase = makeStockPromptForwardOnly(promptBase, { sourceUnresolved });
  let finalPromptWithInstructions = promptBase
    .replace(/\$_{SOURCE}/g, sourceName)
    .replace(/\$_{TARGET}/g, targetName)
    .replace(/\$_{PROMPT_INSTRUCTIONS}/g, promptInstructions)
    .replace(/\$_{COUNT}/g, '1');

  finalPromptWithInstructions = appendDirectionConstraint(finalPromptWithInstructions, direction);

  if (instructionsOnly) {
    return finalPromptWithInstructions.replace(/\$_{TEXT}/g, 'the text provided in the user message');
  }

  // Inject the actual text to be translated.
  // $_{TEXT} is now required in the prompt template, so we can safely replace it.
  const protectedText = isAI ? NewlineManager.protect(text) : text;
  const finalPrompt = finalPromptWithInstructions.replace(
    /\$_{TEXT}/g,
    protectedText,
  );

  return finalPrompt;
}
