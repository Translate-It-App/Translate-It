/**
 * Pure schema validation, safe HTML-to-AST parsing, canonical dataset identity,
 * dataset splitting, and session validation for the offline blinded human
 * evaluation tool.
 *
 * Shared across CLI preparation, the localhost server, browser UI, and Vitest.
 * Zero Node-only imports, zero DOM innerHTML usage, zero external dependencies.
 */

export const SCHEMA_VERSION = 1;

export const ALLOWED_TAGS = new Set(['div', 'p', 'span', 'strong', 'b', 'em', 'i', 'a']);
export const VOID_TAGS = new Set(['br']);
export const RTL_LANGS = new Set(['fa', 'ar', 'he', 'ur', 'ps', 'ckb', 'sd', 'ug', 'yi']);
export const STRATEGIES = new Set(['baseline', 'candidate']);
export const VARIANT_IDS = new Set(['v1', 'v2']);
export const EVIDENCE_STATUSES = new Set([
  'previously-observed',
  'unseen',
  'synthetic-example',
  'custom-imported',
]);

export const LANG_LABELS = {
  en: 'انگلیسی (en)',
  fa: 'فارسی (fa)',
  de: 'آلمانی (de)',
  ar: 'عربی (ar)',
  ja: 'ژاپنی (ja)',
  fr: 'فرانسوی (fr)',
  es: 'اسپانیایی (es)',
  ru: 'روسی (ru)',
  zh: 'چینی (zh)',
  tr: 'ترکی (tr)',
  it: 'ایتالیایی (it)',
  pt: 'پرتغالی (pt)',
  ko: 'کره‌ای (ko)',
  he: 'عبری (he)',
  ur: 'اردو (ur)',
};

export const CRITERIA = [
  {
    id: 'semantic',
    titleFa: 'دقت انتقال مفهوم',
    titleEn: 'Semantic accuracy',
    description: 'آیا معنای اصلی جمله، روابط منطقی و اصطلاحات بدون تحریف منتقل شده‌اند؟',
  },
  {
    id: 'fluency',
    titleFa: 'روان بودن و طبیعی بودن ترجمه',
    titleEn: 'Fluency and naturalness',
    description: 'آیا خواندن ترجمه در زبان مقصد طبیعی، یکپارچه و بدون ساختار ترجمه‌زده است؟',
  },
  {
    id: 'formatting',
    titleFa: 'صحت محل تأکیدها و قالب‌بندی متن',
    titleEn: 'Formatting association',
    description: 'آیا قالب‌بندی‌های پررنگ، مورب، تودرتو و لینک‌ها دقیقاً روی واژگان معادل و درست قرار گرفته‌اند؟',
  },
  {
    id: 'overall',
    titleFa: 'ترجمه بهتر در مجموع',
    titleEn: 'Overall preference',
    description: 'با در نظر گرفتن تمام جنبه‌ها، کدام ترجمه برای کاربر نهایی مناسب‌تر است؟',
  },
];

export const CRITERIA_IDS = new Set(CRITERIA.map((c) => c.id));

export const VOTE_OPTIONS = [
  { value: 'A', label: 'A بهتر است' },
  { value: 'B', label: 'B بهتر است' },
  { value: 'tie', label: 'تفاوت محسوسی ندارند' },
  { value: 'both_unacceptable', label: 'هر دو نامناسب هستند' },
  { value: 'unable', label: 'قادر به ارزیابی نیستم' },
];

export const VALID_VOTES = new Set(VOTE_OPTIONS.map((o) => o.value));

export const ISSUE_TAGS = [
  { id: 'incorrect_meaning', labelFa: 'معنای نادرست', labelEn: 'Incorrect meaning' },
  { id: 'missing_content', labelFa: 'حذف محتوا', labelEn: 'Missing content' },
  { id: 'untranslated_words', labelFa: 'کلمات ترجمه‌نشده', labelEn: 'Untranslated words' },
  { id: 'incorrect_word_order', labelFa: 'ترتیب نادرست واژگان', labelEn: 'Incorrect word order' },
  {
    id: 'incorrect_formatting_association',
    labelFa: 'ارتباط نادرست قالب‌بندی',
    labelEn: 'Incorrect formatting association',
  },
  { id: 'added_content', labelFa: 'افزودن محتوای اضافی', labelEn: 'Added content' },
  { id: 'awkward_phrasing', labelFa: 'بیان غیرطبیعی / نامأنوس', labelEn: 'Awkward phrasing' },
];

export const ISSUE_IDS = new Set(ISSUE_TAGS.map((t) => t.id));
export const VALID_ISSUE_SIDES = new Set(['A', 'B', 'both']);
export const MAX_NOTE_LENGTH = 4000;

const STRUCTURAL_MARKER_RE = new RegExp(
  [
    // Strategy F placeholder tags
    '__(?:END)?BENCH(?:_X)*TAG\\d+__',
    // Benchmark protected opaque slot tokens
    '§§BENCHOPAQUE(?:_X)*_\\d+§§',
    // Complete double-bracket paired marker with supported namespace (TIINL, TIINL2..16, spaced TI INL, BENCH, BENCH_X)
    '\\[\\[\\s*(?:TI\\s*INL[A-Z0-9]{0,11}|BENCH(?:_X)*)\\s*:\\s*\\d+\\s*:\\s*(?:OPEN|CLOSE)\\s*\\]\\]',
    // Empty-namespace double-bracket paired marker
    '\\[\\[\\s*:\\s*\\d+\\s*:\\s*(?:OPEN|CLOSE)\\s*\\]\\]',
    // Malformed or truncated double-bracket prefix with supported namespace
    '\\[\\[\\s*(?:TI\\s*INL[A-Z0-9]{0,11}|BENCH(?:_X)*)\\s*:\\s*\\d+\\s*:(?:\\s*(?:OPEN|CLOSE)\\s*\\]?)?',
    // Single-bracket residual with supported namespace
    '\\[\\s*(?:TI\\s*INL[A-Z0-9]{0,11}|BENCH(?:_X)*)\\s*:\\s*\\d+\\s*:\\s*(?:OPEN|CLOSE)\\s*\\]',
    // Unbracketed full token with supported namespace
    '\\b(?:TIINL[A-Z0-9]{0,11}|BENCH(?:_X)*)\\s*:\\s*\\d+\\s*:\\s*(?:OPEN|CLOSE)\\b',
    // Trailing residual :id:OPEN] or :id:CLOSE]
    ':\\s*\\d+\\s*:\\s*(?:OPEN|CLOSE)\\s*\\]',
  ].join('|'),
  'giu',
);

export const NAMED_HTML_ENTITIES = Object.freeze({
  lt: '<',
  LT: '<',
  gt: '>',
  GT: '>',
  amp: '&',
  AMP: '&',
  quot: '"',
  QUOT: '"',
  apos: "'",
  nbsp: '\u00A0',
  ensp: '\u2002',
  emsp: '\u2003',
  thinsp: '\u2009',
  shy: '\u00AD',
  zwnj: '\u200C',
  zwj: '\u200D',
  lrm: '\u200E',
  rlm: '\u200F',
  mdash: '\u2014',
  ndash: '\u2013',
  hellip: '\u2026',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201C',
  rdquo: '\u201D',
  laquo: '\u00AB',
  raquo: '\u00BB',
  copy: '\u00A9',
  COPY: '\u00A9',
  reg: '\u00AE',
  REG: '\u00AE',
  trade: '\u2122',
  TRADE: '\u2122',
  deg: '\u00B0',
  plusmn: '\u00B1',
  times: '\u00D7',
  divide: '\u00F7',
  minus: '\u2212',
  middot: '\u00B7',
  bull: '\u2022',
  sect: '\u00A7',
  para: '\u00B6',
  euro: '\u20AC',
  pound: '\u00A3',
  yen: '\u00A5',
  cent: '\u00A2',
  sol: '/',
  excl: '!',
  quest: '?',
  num: '#',
  percnt: '%',
  lpar: '(',
  rpar: ')',
  lsqb: '[',
  rsqb: ']',
  lcub: '{',
  rcub: '}',
  colon: ':',
  semi: ';',
  comma: ',',
  period: '.',
  equals: '=',
  plus: '+',
  ast: '*',
  lowbar: '_',
  verbar: '|',
  tilde: '\u02DC',
  grave: '`',
  acute: '\u00B4',
  frac12: '\u00BD',
  frac14: '\u00BC',
  frac34: '\u00BE',
  ne: '\u2260',
  le: '\u2264',
  ge: '\u2265',
  approx: '\u2248',
  equiv: '\u2261',
  infin: '\u221E',
  rarr: '\u2192',
  larr: '\u2190',
  uarr: '\u2191',
  darr: '\u2193',
  harr: '\u2194',
});

// WHATWG HTML Living Standard numeric character reference compatibility mappings (0x80-0x9F)
const HTML5_NUMERIC_COMPAT = Object.freeze({
  128: '\u20AC',
  130: '\u201A',
  131: '\u0192',
  132: '\u201E',
  133: '\u2026',
  134: '\u2020',
  135: '\u2021',
  136: '\u02C6',
  137: '\u2030',
  138: '\u0160',
  139: '\u2039',
  140: '\u0152',
  142: '\u017D',
  145: '\u2018',
  146: '\u2019',
  147: '\u201C',
  148: '\u201D',
  149: '\u2022',
  150: '\u2013',
  151: '\u2014',
  152: '\u02DC',
  153: '\u2122',
  154: '\u0161',
  155: '\u203A',
  156: '\u0153',
  158: '\u017E',
  159: '\u0178',
});

const BIDI_CODE_POINTS = new Set([
  0x200b, 0x200c, 0x200d, 0x200e, 0x200f,
  0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
  0x2066, 0x2067, 0x2068, 0x2069,
  0xfeff,
]);

export function getLangDir(lang) {
  return RTL_LANGS.has(String(lang || '').toLowerCase()) ? 'rtl' : 'ltr';
}

export function getLangLabel(lang) {
  const code = String(lang || '').toLowerCase();
  return LANG_LABELS[code] || code.toUpperCase();
}

export function formatPairLabel(pair) {
  const [src, tgt] = String(pair || '').split('-');
  if (!src || !tgt) return String(pair || '');
  return `${getLangLabel(src)} ← ${getLangLabel(tgt)}`;
}

export function formatPairShort(pair) {
  const [src, tgt] = String(pair || '').split('-');
  if (!src || !tgt) return String(pair || '');
  return `${src.toUpperCase()} → ${tgt.toUpperCase()}`;
}

export function cryptoRandomInt(maxExclusive) {
  if (maxExclusive <= 0) throw new Error('maxExclusive must be positive');
  const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
  const buf = new Uint32Array(1);
  while (true) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0] < limit) {
      return buf[0] % maxExclusive;
    }
  }
}

export function cryptoShuffle(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = cryptoRandomInt(i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function generateSessionId() {
  const bytes = new Uint8Array(12);
  globalThis.crypto.getRandomValues(bytes);
  return 'sess-' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function collectBidiStats(text) {
  const counts = {};
  for (const ch of text) {
    const cp = ch.codePointAt(0);
    if (BIDI_CODE_POINTS.has(cp)) {
      const key = `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
      counts[key] = (counts[key] || 0) + 1;
    }
  }
  return counts;
}

function countStructuralMarkers(text) {
  const counts = new Map();
  STRUCTURAL_MARKER_RE.lastIndex = 0;
  let match;
  while ((match = STRUCTURAL_MARKER_RE.exec(text)) !== null) {
    const key = match[0].toUpperCase();
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

export function hasMarkerLeak(sourceText, translatedText) {
  const sourceCounts = countStructuralMarkers(sourceText);
  const translatedCounts = countStructuralMarkers(translatedText);
  for (const [token, count] of translatedCounts.entries()) {
    if (count > (sourceCounts.get(token) || 0)) {
      return true;
    }
  }
  return false;
}

function decodeHtmlEntities(input) {
  return input.replace(
    /&(#(?:[xX][0-9a-fA-F]*|[0-9]*)|[a-zA-Z][a-zA-Z0-9]*);/g,
    (full, ent) => {
      if (ent.startsWith('#')) {
        const isHex = ent[1] === 'x' || ent[1] === 'X';
        const digits = isHex ? ent.slice(2) : ent.slice(1);
        if (!digits) {
          throw new Error(`مرجع عددی HTML نامعتبر است: ${full}`);
        }
        const cp = Number.parseInt(digits, isHex ? 16 : 10);
        if (cp === 0) {
          return '\uFFFD';
        }
        if (
          !Number.isInteger(cp) ||
          cp < 0 ||
          cp > 0x10ffff ||
          (cp >= 0xd800 && cp <= 0xdfff)
        ) {
          throw new Error(`کدپوینت HTML خارج از بازه مجاز است: ${full}`);
        }
        if (Object.prototype.hasOwnProperty.call(HTML5_NUMERIC_COMPAT, cp)) {
          return HTML5_NUMERIC_COMPAT[cp];
        }
        return String.fromCodePoint(cp);
      }
      if (Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, ent)) {
        return NAMED_HTML_ENTITIES[ent];
      }
      throw new Error(`موجودیت HTML پشتیبانی‌نشده در sourceHtml: ${full}`);
    },
  );
}

function isWhitespaceChar(ch) {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function isTagNameChar(ch) {
  const code = ch.charCodeAt(0);
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 90) || // A-Z
    (code >= 97 && code <= 122) // a-z
  );
}

function isAttrNameChar(ch) {
  return (
    !isWhitespaceChar(ch) &&
    ch !== '<' &&
    ch !== '>' &&
    ch !== '=' &&
    ch !== '"' &&
    ch !== "'" &&
    ch !== '/'
  );
}

/**
 * Character-scanning HTML -> allowlisted AST parser.
 * Properly skips quoted attribute values containing '<' or '>', rejects
 * comments, void tags, disallowed tags, unbalanced nesting, and malformed
 * or unterminated attributes.
 */
export function parseHtmlToAst(html) {
  if (typeof html !== 'string' || !html.trim()) {
    throw new Error('sourceHtml باید یک رشته غیرخالی باشد.');
  }

  const root = { t: 'root', children: [] };
  const stack = [root];
  const sourceNodes = [];
  const len = html.length;
  let pos = 0;

  while (pos < len) {
    if (html[pos] !== '<') {
      const nextLt = html.indexOf('<', pos);
      const end = nextLt === -1 ? len : nextLt;
      const decoded = decodeHtmlEntities(html.slice(pos, end));
      const slotIndex = sourceNodes.length;
      sourceNodes.push(decoded);
      stack[stack.length - 1].children.push({ t: 'slot', index: slotIndex });
      pos = end;
      continue;
    }

    if (html.startsWith('<!--', pos)) {
      throw new Error('توضیحات HTML (comment) مجاز نیستند.');
    }

    if (html[pos + 1] === '/') {
      pos += 2;
      const nameStart = pos;
      while (pos < len && isTagNameChar(html[pos])) pos += 1;
      if (pos === nameStart) {
        throw new Error(`ساختار تگ بسته‌شدن نامعتبر در موقعیت ${nameStart}`);
      }
      const closeTag = html.slice(nameStart, pos).toLowerCase();
      while (pos < len && isWhitespaceChar(html[pos])) pos += 1;
      if (pos >= len || html[pos] !== '>') {
        throw new Error(`تگ بسته‌شدن ناقص در موقعیت ${pos}`);
      }
      pos += 1;
      if (!ALLOWED_TAGS.has(closeTag)) {
        throw new Error(`تگ HTML غیرمجاز: </${closeTag}>`);
      }
      const top = stack.pop();
      if (!top || top.tag !== closeTag) {
        throw new Error(`تگ بسته‌شدن نامنطبق: </${closeTag}>`);
      }
      continue;
    }

    // Opening or self-closing tag
    pos += 1;
    const nameStart = pos;
    while (pos < len && isTagNameChar(html[pos])) pos += 1;
    if (pos === nameStart) {
      throw new Error(`ساختار تگ باز نامعتبر در موقعیت ${nameStart}`);
    }
    const openTag = html.slice(nameStart, pos).toLowerCase();
    let selfClosing = false;

    while (true) {
      const wsStart = pos;
      while (pos < len && isWhitespaceChar(html[pos])) pos += 1;
      if (pos >= len) {
        throw new Error(`تگ باز HTML بسته نشده است: <${openTag}>`);
      }
      if (html[pos] === '>') {
        pos += 1;
        break;
      }
      if (html[pos] === '/' && html[pos + 1] === '>') {
        selfClosing = true;
        pos += 2;
        break;
      }
      if (pos === wsStart) {
        throw new Error(`فاصله لازم پیش از صفت HTML در تگ <${openTag}> (موقعیت ${pos})`);
      }

      const attrStart = pos;
      while (pos < len && isAttrNameChar(html[pos])) pos += 1;
      if (pos === attrStart) {
        throw new Error(`نام صفت HTML نامعتبر در تگ <${openTag}> (موقعیت ${pos})`);
      }

      const afterNamePos = pos;
      while (pos < len && isWhitespaceChar(html[pos])) pos += 1;
      if (pos >= len) {
        throw new Error(`تگ باز HTML بسته نشده است: <${openTag}>`);
      }
      if (html[pos] === '=') {
        pos += 1;
        while (pos < len && isWhitespaceChar(html[pos])) pos += 1;
        if (pos >= len) {
          throw new Error(`مقدار صفت HTML ناقص در تگ <${openTag}>`);
        }
        const ch = html[pos];
        if (ch === '"' || ch === "'") {
          pos += 1;
          const closeQuote = html.indexOf(ch, pos);
          if (closeQuote === -1) {
            throw new Error(`مقدار صفت HTML بدون نقل‌قول پایانی در تگ <${openTag}>`);
          }
          pos = closeQuote + 1;
          // After a quoted attribute value, require whitespace, '>', or '/>'
          if (
            pos < len &&
            !isWhitespaceChar(html[pos]) &&
            html[pos] !== '>' &&
            !(html[pos] === '/' && html[pos + 1] === '>')
          ) {
            throw new Error(`جداکننده نامعتبر پس از مقدار صفت HTML در تگ <${openTag}>`);
          }
        } else {
          const valStart = pos;
          while (pos < len && !isWhitespaceChar(html[pos]) && html[pos] !== '>') {
            const c = html[pos];
            if (c === '<' || c === '"' || c === "'" || c === '=' || c === '`') {
              throw new Error(`کاراکتر نامعتبر در مقدار صفت بدون نقل‌قول در تگ <${openTag}>`);
            }
            if (c === '/' && html[pos + 1] === '>') break;
            pos += 1;
          }
          if (pos === valStart) {
            throw new Error(`مقدار صفت HTML خالی یا نامعتبر در تگ <${openTag}>`);
          }
        }
      } else {
        // Restore position right after the valueless attribute name so the next
        // iteration sees the required separator whitespace (or '>' / '/>').
        pos = afterNamePos;
      }
    }

    if (VOID_TAGS.has(openTag)) {
      throw new Error(`تگ خالی <${openTag}> پشتیبانی نمی‌شود.`);
    }
    if (!ALLOWED_TAGS.has(openTag)) {
      throw new Error(`تگ HTML غیرمجاز: <${openTag}>`);
    }
    const node = { t: 'el', tag: openTag, children: [] };
    stack[stack.length - 1].children.push(node);
    if (!selfClosing) {
      stack.push(node);
    }
  }

  if (stack.length !== 1) {
    throw new Error(`تگ بازمانده در HTML: <${stack[stack.length - 1].tag}>`);
  }

  return { template: root.children, sourceNodes };
}

function validateAstNodes(nodes, slotIndicesSeen) {
  if (!Array.isArray(nodes)) {
    throw new Error('ساختار template نامعتبر است.');
  }
  for (const node of nodes) {
    if (!node || typeof node !== 'object') {
      throw new Error('گره AST نامعتبر است.');
    }
    if (node.t === 'slot') {
      if (!Number.isInteger(node.index) || node.index < 0 || slotIndicesSeen.has(node.index)) {
        throw new Error('شماره slot در AST نامعتبر یا تکراری است.');
      }
      slotIndicesSeen.add(node.index);
    } else if (node.t === 'el') {
      if (typeof node.tag !== 'string' || !ALLOWED_TAGS.has(node.tag.toLowerCase())) {
        throw new Error(`تگ غیرمجاز در AST: ${String(node.tag)}`);
      }
      validateAstNodes(node.children, slotIndicesSeen);
    } else {
      throw new Error(`نوع گره ناشناخته در AST: ${String(node.t)}`);
    }
  }
}

export function validateStringArray(arr, expectedLen, label) {
  if (!Array.isArray(arr) || arr.length !== expectedLen) {
    throw new Error(`تعداد بخش‌های متن در ${label} با ساختار مبدأ هم‌خوانی ندارد.`);
  }
  for (const s of arr) {
    if (typeof s !== 'string') {
      throw new Error(`مقدار متنی غیررشته‌ای در ${label}.`);
    }
  }
}

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function countByKeyNullProto(rows, keyFn) {
  const counts = new Map();
  for (const row of rows) {
    const k = keyFn(row);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  const out = Object.create(null);
  for (const [k, v] of counts.entries()) {
    out[k] = v;
  }
  return out;
}

function canonicalEntryPayload(entry) {
  return JSON.stringify({
    fixture: entry.fixture,
    pair: entry.pair,
    sourceLang: entry.sourceLang,
    targetLang: entry.targetLang,
    template: entry.template,
    sourceNodes: entry.sourceNodes,
    baselineNodes: entry.baselineNodes,
    candidateNodes: entry.candidateNodes,
  });
}

function isValidIsoTimestamp(val) {
  return typeof val === 'string' && val.trim().length > 0 && Number.isFinite(Date.parse(val));
}

export function validateBlindDataset(data) {
  if (!isPlainObject(data)) {
    throw new Error('ساختار مجموعه داده باید یک شیء JSON باشد.');
  }
  if (data.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`نسخه شمای مجموعه داده پشتیبانی نمی‌شود: ${String(data.schemaVersion)}`);
  }
  if (typeof data.datasetId !== 'string' || !data.datasetId.trim()) {
    throw new Error('datasetId نامعتبر است.');
  }
  if (typeof data.datasetHash !== 'string' || !/^[0-9a-f]{64}$/i.test(data.datasetHash)) {
    throw new Error('datasetHash نامعتبر است.');
  }
  if (!Array.isArray(data.cases) || data.cases.length === 0) {
    throw new Error('مجموعه داده فاقد مورد ارزیابی است.');
  }

  const seenIds = new Set();
  for (const c of data.cases) {
    if (!isPlainObject(c)) throw new Error('مورد ارزیابی نامعتبر است.');
    if (typeof c.caseId !== 'string' || !c.caseId.trim() || seenIds.has(c.caseId)) {
      throw new Error(`caseId نامعتبر یا تکراری: ${String(c.caseId)}`);
    }
    seenIds.add(c.caseId);
    if (typeof c.pair !== 'string' || !/^[a-z]{2,8}-[a-z]{2,8}$/i.test(c.pair)) {
      throw new Error(`جفت زبان نامعتبر در ${c.caseId}`);
    }
    if (typeof c.sourceLang !== 'string' || typeof c.targetLang !== 'string') {
      throw new Error(`کد زبان مبدأ/مقصد نامعتبر در ${c.caseId}`);
    }
    const seenSlots = new Set();
    validateAstNodes(c.template, seenSlots);
    const expectedLen = seenSlots.size;
    if (expectedLen === 0) throw new Error(`مورد ${c.caseId} بدون متن است.`);
    for (let i = 0; i < expectedLen; i++) {
      if (!seenSlots.has(i)) throw new Error(`ترتیب slot در ${c.caseId} ناقص است.`);
    }
    validateStringArray(c.sourceNodes, expectedLen, `sourceNodes (${c.caseId})`);
    if (!isPlainObject(c.variants)) {
      throw new Error(`بخش variants در ${c.caseId} نامعتبر است.`);
    }
    validateStringArray(c.variants.v1, expectedLen, `variants.v1 (${c.caseId})`);
    validateStringArray(c.variants.v2, expectedLen, `variants.v2 (${c.caseId})`);
  }

  return data;
}

export function validateAnswerKey(key, blindDataset) {
  if (!isPlainObject(key)) {
    throw new Error('کلید پاسخ نامعتبر است.');
  }
  if (key.schemaVersion !== SCHEMA_VERSION) {
    throw new Error('نسخه شمای کلید پاسخ پشتیبانی نمی‌شود.');
  }
  if (key.datasetId !== blindDataset.datasetId || key.datasetHash !== blindDataset.datasetHash) {
    throw new Error('کلید پاسخ با این مجموعه داده مطابقت ندارد (datasetId/datasetHash mismatch).');
  }
  if (!isPlainObject(key.entries)) {
    throw new Error('بخش entries در کلید پاسخ نامعتبر است.');
  }
  for (const c of blindDataset.cases) {
    const entry = key.entries[c.caseId];
    if (!isPlainObject(entry)) {
      throw new Error(`کلید پاسخ برای مورد ${c.caseId} یافت نشد.`);
    }
    if (!STRATEGIES.has(entry.v1) || !STRATEGIES.has(entry.v2) || entry.v1 === entry.v2) {
      throw new Error(`نگاشت استراتژی برای مورد ${c.caseId} نامعتبر است.`);
    }
  }
  return key;
}

/**
 * Splits a canonical matchedPairs dataset into:
 * - blindDataset: opaque deterministic caseIds and v1/v2 variant slots
 * - answerKey: separate strategy mapping and reveal metadata
 * - validationReport: slot, text, BiDi, and marker-leak diagnostics
 *
 * Dataset identity (datasetHash, datasetId, caseIds, v1/v2 assignments) is
 * derived exclusively from canonical source data, formatting AST, and both
 * exact translation variants so identical datasets imported in separate
 * profiles remain 100% portable while rejecting any edited text or formatting.
 */
export async function splitImportedMatchedPairsDataset(
  raw,
  fallbackLabel = 'مجموعه داده واردشده',
  options = {},
) {
  if (!isPlainObject(raw) || !Array.isArray(raw.matchedPairs) || raw.matchedPairs.length === 0) {
    throw new Error('فایل JSON باید شامل آرایه غیرخالی matchedPairs باشد.');
  }

  const strictNoMarkerLeak = options.strictNoMarkerLeak !== false;
  const seenFixtures = new Set();
  const tempEntries = [];
  const validationRows = [];

  for (const item of raw.matchedPairs) {
    if (!isPlainObject(item)) throw new Error('هر عنصر matchedPairs باید یک شیء JSON باشد.');
    if (typeof item.fixture !== 'string' || !item.fixture.trim()) {
      throw new Error('فیلد fixture در یکی از موارد نامعتبر است.');
    }
    if (seenFixtures.has(item.fixture)) {
      throw new Error(`شناسه fixture تکراری است: ${item.fixture}`);
    }
    seenFixtures.add(item.fixture);

    if (typeof item.pair !== 'string' || !/^[a-z]{2,8}-[a-z]{2,8}$/i.test(item.pair)) {
      throw new Error(`جفت زبان نامعتبر در ${item.fixture}: ${String(item.pair)}`);
    }
    const [sourceLang, targetLang] = item.pair.toLowerCase().split('-');
    const { template, sourceNodes } = parseHtmlToAst(item.sourceHtml);

    validateStringArray(item.baselineNodeValues, sourceNodes.length, `baseline (${item.fixture})`);
    validateStringArray(item.candidateNodeValues, sourceNodes.length, `candidate (${item.fixture})`);

    const sourceJoined = sourceNodes.join('');
    const baselineJoined = item.baselineNodeValues.join('');
    const candidateJoined = item.candidateNodeValues.join('');

    if (typeof item.sourcePlainText === 'string' && sourceJoined !== item.sourcePlainText) {
      throw new Error(`عدم تطابق sourcePlainText با sourceHtml در ${item.fixture}`);
    }
    if (typeof item.baselineTranslatedText === 'string' && baselineJoined !== item.baselineTranslatedText) {
      throw new Error(`عدم تطابق baselineTranslatedText با baselineNodeValues در ${item.fixture}`);
    }
    if (typeof item.candidateTranslatedText === 'string' && candidateJoined !== item.candidateTranslatedText) {
      throw new Error(`عدم تطابق candidateTranslatedText با candidateNodeValues در ${item.fixture}`);
    }

    const markerLeakDetected =
      hasMarkerLeak(sourceJoined, baselineJoined) ||
      hasMarkerLeak(sourceJoined, candidateJoined);
    if (strictNoMarkerLeak && markerLeakDetected) {
      throw new Error(`نشت نشانگر در fixture ${item.fixture} شناسایی شد.`);
    }

    const pair = `${sourceLang}-${targetLang}`;
    const category =
      typeof item.category === 'string' && item.category.trim() ? item.category : 'uncategorized';

    tempEntries.push({
      fixture: item.fixture,
      browser: typeof item.browser === 'string' ? item.browser : 'unknown',
      pair,
      sourceLang,
      targetLang,
      effectiveLanguagePair: isPlainObject(item.effectiveLanguagePair)
        ? {
            baseline: String(item.effectiveLanguagePair.baseline || `${sourceLang}->${targetLang}`),
            candidate: String(item.effectiveLanguagePair.candidate || `${sourceLang}->${targetLang}`),
          }
        : {
            baseline: `${sourceLang}->${targetLang}`,
            candidate: `${sourceLang}->${targetLang}`,
          },
      category,
      sourcePlainText: sourceJoined,
      baselineOrigin: typeof item.baselineOrigin === 'string' ? item.baselineOrigin : 'imported',
      candidateOrigin: typeof item.candidateOrigin === 'string' ? item.candidateOrigin : 'imported',
      template,
      sourceNodes,
      baselineNodes: [...item.baselineNodeValues],
      candidateNodes: [...item.candidateNodeValues],
    });

    validationRows.push({
      fixture: item.fixture,
      pair,
      category,
      slotCount: sourceNodes.length,
      sourceMatchesPlainText: true,
      baselineJoinedExact: true,
      candidateJoinedExact: true,
      emptySlotsBaseline: item.baselineNodeValues.filter((s) => s === '').length,
      emptySlotsCandidate: item.candidateNodeValues.filter((s) => s === '').length,
      bidiMarksSource: collectBidiStats(sourceJoined),
      bidiMarksBaseline: collectBidiStats(baselineJoined),
      bidiMarksCandidate: collectBidiStats(candidateJoined),
      markerLeakDetected,
    });
  }

  tempEntries.sort((a, b) => compareCodeUnits(a.fixture, b.fixture));
  validationRows.sort((a, b) => compareCodeUnits(a.fixture, b.fixture));

  const entryHashes = [];
  const hashedEntries = [];
  for (const entry of tempEntries) {
    const entryHash = await sha256Hex(canonicalEntryPayload(entry));
    entryHashes.push(entryHash);
    hashedEntries.push({ entry, entryHash });
  }

  const datasetHash = await sha256Hex(JSON.stringify(entryHashes));

  const seenCaseIds = new Set();
  const cases = [];
  const entries = {};

  for (const { entry, entryHash } of hashedEntries) {
    const caseId = `c-${entryHash.slice(0, 12)}`;
    if (seenCaseIds.has(caseId)) {
      throw new Error(`برخورد شناسه caseId برای fixture: ${entry.fixture}`);
    }
    seenCaseIds.add(caseId);

    const variantHash = await sha256Hex(`ti-variant-v1:${datasetHash}:${caseId}`);
    const v1IsCandidate = (Number.parseInt(variantHash.slice(0, 2), 16) & 1) === 1;

    cases.push({
      caseId,
      pair: entry.pair,
      sourceLang: entry.sourceLang,
      targetLang: entry.targetLang,
      template: entry.template,
      sourceNodes: entry.sourceNodes,
      variants: v1IsCandidate
        ? { v1: entry.candidateNodes, v2: entry.baselineNodes }
        : { v1: entry.baselineNodes, v2: entry.candidateNodes },
    });
    entries[caseId] = {
      v1: v1IsCandidate ? 'candidate' : 'baseline',
      v2: v1IsCandidate ? 'baseline' : 'candidate',
      fixture: entry.fixture,
      category: entry.category,
      browser: entry.browser,
      effectiveLanguagePair: entry.effectiveLanguagePair,
      baselineOrigin: entry.baselineOrigin,
      candidateOrigin: entry.candidateOrigin,
      sourcePlainText: entry.sourcePlainText,
    };
  }

  cases.sort((a, b) => compareCodeUnits(a.caseId, b.caseId));

  const datasetIdSource = options.datasetId ?? raw.datasetId;
  const datasetId =
    typeof datasetIdSource === 'string' && datasetIdSource.trim()
      ? datasetIdSource.trim()
      : `custom-${datasetHash.slice(0, 12)}`;

  const statusSource = options.evidenceStatus ?? raw.evidenceStatus;
  const evidenceStatus = EVIDENCE_STATUSES.has(statusSource) ? statusSource : 'custom-imported';

  const noteSource = options.evidenceNote ?? raw.evidenceNote;
  const evidenceNote =
    typeof noteSource === 'string' && noteSource.trim()
      ? noteSource.trim()
      : evidenceStatus === 'unseen'
        ? 'این مجموعه داده به عنوان داده دیده‌نشده (unseen) مشخص شده است.'
        : evidenceStatus === 'synthetic-example'
          ? 'این موارد داده مصنوعی و نمایشی هستند و نشان‌دهنده خروجی واقعی هیچ ارائه‌دهنده‌ای نیستند.'
          : 'مجموعه داده واردشده سفارشی.';

  const labelSource = options.datasetLabel ?? raw.datasetLabel;
  const datasetLabel =
    typeof labelSource === 'string' && labelSource.trim()
      ? labelSource.trim()
      : `${fallbackLabel} (${cases.length} مورد)`;

  const generatedAt = new Date().toISOString();

  const blindDataset = validateBlindDataset({
    schemaVersion: SCHEMA_VERSION,
    datasetId,
    datasetLabel,
    evidenceStatus,
    evidenceNote,
    generatedAt,
    caseCount: cases.length,
    datasetHash,
    cases,
  });

  const extraUnmatched = isPlainObject(options.unmatchedOrFailed) ? options.unmatchedOrFailed : null;
  const unmatchedCases = Array.isArray(extraUnmatched?.cases)
    ? extraUnmatched.cases
    : Array.isArray(raw.unmatchedOrFailed)
      ? raw.unmatchedOrFailed
      : [];

  const unmatchedOrFailed = {
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    excludedFromScoring: true,
    cases: unmatchedCases,
    firefoxStatus: isPlainObject(extraUnmatched?.firefoxStatus)
      ? extraUnmatched.firefoxStatus
      : isPlainObject(raw.firefoxStatus)
        ? raw.firefoxStatus
        : null,
    notes: Array.isArray(extraUnmatched?.notes) ? extraUnmatched.notes : [],
  };

  const answerKey = validateAnswerKey(
    {
      schemaVersion: SCHEMA_VERSION,
      datasetId,
      datasetHash,
      evidenceStatus,
      evidenceNote,
      generatedAt,
      entries,
      unmatchedOrFailed,
    },
    blindDataset,
  );

  const validationReport = {
    schemaVersion: SCHEMA_VERSION,
    generatedAt,
    datasetId,
    datasetHash,
    evidenceStatus,
    totalMatchedPairs: validationRows.length,
    unmatchedCount: unmatchedOrFailed.cases.length,
    languagePairCounts: countByKeyNullProto(validationRows, (r) => r.pair),
    categoryCounts: countByKeyNullProto(validationRows, (r) => r.category),
    allSlotsMatch: validationRows.every(
      (r) => r.sourceMatchesPlainText && r.baselineJoinedExact && r.candidateJoinedExact,
    ),
    anyMarkerLeak: validationRows.some((r) => r.markerLeakDetected),
    rows: validationRows,
  };

  return { blindDataset, answerKey, unmatchedOrFailed, validationReport };
}

export function createEmptyResponse() {
  return {
    votes: {},
    issues: {},
    notes: '',
    skipped: false,
    updatedAt: null,
  };
}

export function validateSessionObject(session, blindDataset) {
  if (!isPlainObject(session)) {
    throw new Error('ساختار جلسه ارزیابی نامعتبر است.');
  }
  if (session.datasetId !== blindDataset.datasetId || session.datasetHash !== blindDataset.datasetHash) {
    throw new Error(
      'این فایل پیشرفت متعلق به مجموعه داده دیگری است و برای جلوگیری از ترکیب اشتباه جلسات رد شد.',
    );
  }
  if (typeof session.sessionId !== 'string' || !session.sessionId.trim()) {
    throw new Error('شناسه جلسه نامعتبر است.');
  }

  const caseById = new Map(blindDataset.cases.map((c) => [c.caseId, c]));
  const availablePairs = new Set(blindDataset.cases.map((c) => c.pair));

  if (!Array.isArray(session.selectedPairs) || session.selectedPairs.length === 0) {
    throw new Error('فهرست selectedPairs نامعتبر یا خالی است.');
  }
  const selectedPairSet = new Set();
  for (const p of session.selectedPairs) {
    if (typeof p !== 'string' || !availablePairs.has(p) || selectedPairSet.has(p)) {
      throw new Error(`جفت زبان نامعتبر، تکراری یا ناموجود در selectedPairs: ${String(p)}`);
    }
    selectedPairSet.add(p);
  }

  if (!Array.isArray(session.order) || session.order.length === 0) {
    throw new Error('ترتیب موارد ارزیابی نامعتبر یا خالی است.');
  }
  const seenOrder = new Set();
  for (const id of session.order) {
    if (typeof id !== 'string' || !caseById.has(id) || seenOrder.has(id)) {
      throw new Error(`شناسه مورد نامعتبر یا تکراری در order: ${String(id)}`);
    }
    if (!selectedPairSet.has(caseById.get(id).pair)) {
      throw new Error(`مورد ${id} با فهرست selectedPairs هم‌خوانی ندارد.`);
    }
    seenOrder.add(id);
  }

  for (const c of blindDataset.cases) {
    if (selectedPairSet.has(c.pair) && !seenOrder.has(c.caseId)) {
      throw new Error(`مورد ${c.caseId} از جفت زبان انتخاب‌شده ${c.pair} در order موجود نیست.`);
    }
  }

  if (!isPlainObject(session.abMap)) {
    throw new Error('نگاشت تصادفی abMap نامعتبر است.');
  }
  const normalizedAbMap = {};
  for (const id of session.order) {
    const m = session.abMap[id];
    if (!isPlainObject(m) || !VARIANT_IDS.has(m.A) || !VARIANT_IDS.has(m.B) || m.A === m.B) {
      throw new Error(`نگاشت A/B نامعتبر برای مورد ${id}.`);
    }
    normalizedAbMap[id] = { A: m.A, B: m.B };
  }

  if (
    !Number.isInteger(session.currentIndex) ||
    session.currentIndex < 0 ||
    session.currentIndex >= session.order.length
  ) {
    throw new Error('شاخص currentIndex خارج از بازه مجاز است.');
  }

  if (typeof session.completed !== 'boolean') {
    throw new Error('فیلد completed باید boolean باشد.');
  }

  let normalizedCompletedAt = null;
  if (session.completed) {
    if (!isValidIsoTimestamp(session.completedAt)) {
      throw new Error('در جلسه تکمیل‌شده، مقدار completedAt باید یک زمان معتبر باشد.');
    }
    normalizedCompletedAt = session.completedAt;
  } else if (session.completedAt !== null && session.completedAt !== undefined) {
    throw new Error('در جلسه تکمیل‌نشده، مقدار completedAt باید null باشد.');
  }

  if (session.createdAt !== undefined && session.createdAt !== null && !isValidIsoTimestamp(session.createdAt)) {
    throw new Error('مقدار createdAt نامعتبر است.');
  }
  if (session.updatedAt !== undefined && session.updatedAt !== null && !isValidIsoTimestamp(session.updatedAt)) {
    throw new Error('مقدار updatedAt نامعتبر است.');
  }

  if (!isPlainObject(session.responses)) {
    throw new Error('ساختار responses نامعتبر است.');
  }
  const normalizedResponses = {};
  for (const [caseId, resp] of Object.entries(session.responses)) {
    if (!seenOrder.has(caseId)) {
      throw new Error(`پاسخ ناشناخته خارج از این جلسه: ${caseId}`);
    }
    if (!isPlainObject(resp)) {
      throw new Error(`ساختار پاسخ نامعتبر برای مورد ${caseId}`);
    }
    const base = createEmptyResponse();

    if (resp.votes !== undefined) {
      if (!isPlainObject(resp.votes)) throw new Error(`votes نامعتبر در ${caseId}`);
      for (const [crit, val] of Object.entries(resp.votes)) {
        if (!CRITERIA_IDS.has(crit)) throw new Error(`معیار ناشناخته: ${crit}`);
        if (val !== null && val !== undefined && !VALID_VOTES.has(val)) {
          throw new Error(`رأی نامعتبر (${String(val)}) در ${caseId}.${crit}`);
        }
        if (val !== null && val !== undefined) {
          base.votes[crit] = val;
        }
      }
    }

    if (resp.issues !== undefined) {
      if (!isPlainObject(resp.issues)) throw new Error(`issues نامعتبر در ${caseId}`);
      for (const [issueId, side] of Object.entries(resp.issues)) {
        if (!ISSUE_IDS.has(issueId)) throw new Error(`برچسب خطای ناشناخته: ${issueId}`);
        if (side !== null && side !== undefined && !VALID_ISSUE_SIDES.has(side)) {
          throw new Error(`مقدار سمت خطا نامعتبر (${String(side)}) در ${caseId}.${issueId}`);
        }
        if (side !== null && side !== undefined) {
          base.issues[issueId] = side;
        }
      }
    }

    if (resp.notes !== undefined) {
      if (typeof resp.notes !== 'string') throw new Error(`یادداشت نامعتبر در ${caseId}`);
      if (resp.notes.length > MAX_NOTE_LENGTH) {
        throw new Error(`طول یادداشت در ${caseId} بیش از حد مجاز (${MAX_NOTE_LENGTH}) است.`);
      }
      base.notes = resp.notes;
    }

    if (resp.skipped !== undefined) {
      if (typeof resp.skipped !== 'boolean') throw new Error(`مقدار skipped نامعتبر در ${caseId}`);
      base.skipped = resp.skipped;
    }

    if (resp.updatedAt !== undefined && resp.updatedAt !== null) {
      if (!isValidIsoTimestamp(resp.updatedAt)) {
        throw new Error(`مقدار updatedAt نامعتبر در ${caseId}`);
      }
      base.updatedAt = resp.updatedAt;
    }

    normalizedResponses[caseId] = base;
  }

  if (session.revision !== undefined) {
    if (!Number.isInteger(session.revision) || session.revision < 1) {
      throw new Error('مقدار revision در جلسه نامعتبر است.');
    }
  }
  const normalizedRevision = session.revision === undefined ? 1 : session.revision;

  return {
    sessionId: session.sessionId,
    datasetId: session.datasetId,
    datasetHash: session.datasetHash,
    revision: normalizedRevision,
    selectedPairs: Array.from(selectedPairSet),
    order: [...session.order],
    abMap: normalizedAbMap,
    currentIndex: session.currentIndex,
    responses: normalizedResponses,
    completed: session.completed,
    createdAt: session.createdAt || null,
    updatedAt: session.updatedAt || null,
    completedAt: normalizedCompletedAt,
  };
}

export function validateProgressExport(payload, blindDataset) {
  if (!isPlainObject(payload)) {
    throw new Error('فایل واردشده یک شیء JSON معتبر نیست.');
  }
  if (payload.type !== 'ti-inline-eval-progress' || payload.schemaVersion !== SCHEMA_VERSION) {
    throw new Error('قالب فایل پیشرفت شناسایی نشد (type/schemaVersion نامعتبر).');
  }
  const sanitizedForCheck = {
    ...payload.session,
    responses: isPlainObject(payload.session?.responses)
      ? Object.fromEntries(
          Object.entries(payload.session.responses).map(([k, v]) => [
            k,
            isPlainObject(v) ? { ...v, notes: '' } : v,
          ]),
        )
      : payload.session?.responses,
  };
  const serialized = JSON.stringify(sanitizedForCheck);
  if (/"candidate"|"baseline"/.test(serialized)) {
    throw new Error('فایل پیشرفت شامل شناسه استراتژی غیرمنتظره است و رد شد.');
  }
  return validateSessionObject(payload.session, blindDataset);
}
