const readmeParagraphs = [
  {
    id: 'readme-zero-pressure',
    source: '**Translate It** is more than a translator, it\'s a modular translation ecosystem built around a **zero-pressure** philosophy. Designed to stay lightweight during everyday browsing, it brings text, page, document, image, subtitle, and live-audio translation into one extension across desktop, touch, and mobile environments.',
    html: '<p><strong>Translate It</strong> is more than a translator, it\'s a modular translation ecosystem built around a <strong>zero-pressure</strong> philosophy. Designed to stay lightweight during everyday browsing, it brings text, page, document, image, subtitle, and live-audio translation into one extension across desktop, touch, and mobile environments.</p>',
    anchors: ['Translate It', 'zero-pressure', 'text', 'page', 'document', 'image', 'subtitle', 'live-audio', 'desktop', 'touch', 'mobile'],
  },
  {
    id: 'readme-providers',
    source: 'Powered by **10+ translation providers**, Translate It focuses on privacy, flexibility, performance, and giving users control over how and where their translations are processed.',
    html: '<p>Powered by <strong>10+ translation providers</strong>, Translate It focuses on privacy, flexibility, performance, and giving users control over how and where their translations are processed.</p>',
    anchors: ['10+', 'translation providers', 'privacy', 'flexibility', 'performance', 'control'],
  },
];

const samples = [
  ['plain-sentence', 'A clear sentence makes a useful baseline.', [], ['clear sentence', 'baseline']],
  ['nested-emphasis', 'Keep <strong>important <em>nested words</em></strong> together.', ['strong', 'em'], ['important', 'nested words']],
  ['link-protected-url', 'Visit <a href="https://example.test/path?q=1">the project page</a> for details.', ['a'], ['the project page', 'details']],
  ['code-inline', 'Run <code>pnpm test:run</code> before shipping.', ['code'], ['pnpm test:run']],
  ['abbr-title', 'The <abbr title="HyperText Markup Language">HTML</abbr> document is ready.', ['abbr'], ['HTML']],
  ['superscript', 'A note<sup>2</sup> explains the result.', ['sup'], ['2']],
  ['subscript', 'The formula uses H<sub>2</sub>O.', ['sub'], ['2']],
  ['mixed-formatting', '<strong>Bold</strong>, <em>italic</em>, and <u>underlined</u> text.', ['strong', 'em', 'u'], ['Bold', 'italic', 'underlined']],
  ['adjacent-elements', '<b>First</b><i>second</i> follows immediately.', ['b', 'i'], ['First', 'second']],
  ['whitespace', '  Keep   the spacing around <em>this phrase</em>.  ', ['em'], ['this phrase']],
  ['punctuation', '“Quoted words”—and punctuation: remain intact!', [], ['Quoted words', 'punctuation']],
  ['unicode', '日本語と العربية meet café and naïve.', [], ['日本語', 'العربية', 'café']],
  ['emoji', 'A helpful guide 🌿 keeps the mood light.', [], ['🌿']],
  ['numbers', 'Compare 12 items, 3.5 points, and 2026 results.', [], ['12', '3.5', '2026']],
  ['long-sentence', 'When a page contains several clauses, its meaning depends on how each idea connects to the next and should remain readable after translation.', [], ['several clauses', 'meaning', 'readable']],
  ['short-label', 'Save changes', [], ['Save']],
  ['protected-brand', 'Translate It works with <code>OpenAI</code> and other providers.', ['code'], ['Translate It', 'OpenAI']],
  ['link-and-emphasis', 'Read <a href="/guide"><strong>the quick guide</strong></a> now.', ['a', 'strong'], ['the quick guide']],
  ['quoted-attribute', 'The label says <span title="A &quot;quoted&quot; title">continue</span>.', ['span'], ['continue']],
  ['literal-angle-text', 'Use 2 < 3 and 5 > 4 in this example.', [], ['2 < 3', '5 > 4']],
  ['literal-marker-text', 'The text contains [[BENCH:1:OPEN]] as ordinary content.', [], ['[[BENCH:1:OPEN]]']],
  ['literal-placeholder-text', 'Do not alter __BENCH_1__ when it is literal user text.', [], ['__BENCH_1__']],
  ['nested-link-emphasis', 'Open <a href="https://example.test"><em>the <strong>reference</strong></em></a>.', ['a', 'em', 'strong'], ['reference']],
  ['empty-inline', 'Before <span></span> after.', ['span'], ['Before', 'after']],
  ['blockish-inline', 'A line with <br> a break and <mark>highlight</mark>.', ['br', 'mark'], ['highlight']],
  ['mixed-scripts', 'English, Ελληνικά, हिन्दी, and 한국어.', [], ['Ελληνικά', 'हिन्दी', '한국어']],
  ['apostrophes', 'Readers’ words and a developer\'s notes.', [], ['Readers’', 'developer']],
  ['dash-and-ellipsis', 'Wait—then continue… once ready.', [], ['continue']],
  ['email-like-text', 'Contact support@example.test for help.', [], ['support@example.test']],
  ['currency', 'The total is €19.95 (about $21).', [], ['€19.95', '$21']],
  ['list-like-text', 'First: prepare. Second: review. Third: publish.', [], ['First', 'Second', 'Third']],
  ['multiple-bold', 'Keep <strong>the first</strong> and <b>the second</b> phrase visible.', ['strong', 'b'], ['the first', 'the second']],
  ['multiple-links', 'Read <a href="https://one.invalid/a">the guide</a> or <a href="https://two.invalid/b">the FAQ</a>.', ['a'], ['the guide', 'the FAQ']],
  ['sentence-boundary-formatting', '<strong>Start here.</strong> Then continue with the next sentence.', ['strong'], ['Start here', 'next sentence']],
  ['word-split-inline', 'The word trans<strong>lation</strong> stays split across nodes.', ['strong'], ['trans', 'lation']],
  ['repeated-ambiguous-phrase', 'I saw a <em>light</em> in the room, then packed a <em>light</em> bag.', ['em'], ['light', 'room', 'bag']],
  ['target-reordering', 'Although the device is compact, the useful feature remains easy to find.', [], ['although', 'useful feature']],
  ['non-translatable-subtree', 'Press <code>Ctrl+C</code> to copy the selected text.', ['code'], ['Ctrl+C']],
  ['mixed-language-fa-en', 'صفحهٔ <strong>settings</strong> is open beside تنظیمات.', ['strong'], ['settings', 'تنظیمات']],
  ['rtl-ltr-mixed', '<span dir="rtl">سلام</span> — English label (LTR).', ['span'], ['سلام', 'English label']],
  ['line-break-and-whitespace', 'A sentence<br>continues after the break with  spaces.', ['br'], ['continues', 'spaces']],
  ['html-entities', 'Use &amp; to join; preserve &quot;quotes&quot; and &nbsp; boundaries.', [], ['&', 'quotes']],
  ['multi-paragraph', 'First paragraph with <em>emphasis</em>. Second paragraph is independent.', ['em'], ['First paragraph', 'Second paragraph']],
  ['navigation-sidebar-interference', '<nav><a href="/home">Home</a><a href="/pricing">Pricing</a></nav><p>Translate only this descriptive paragraph.</p>', ['nav', 'a'], ['descriptive paragraph']],
  ['near-provider-limit', `A long descriptive sentence ${'with several words and clauses '.repeat(105)}ends with an inline <strong>anchor phrase</strong>.`, ['strong'], ['anchor phrase']],
  ['dynamic-mutation', 'Before the request, this <em>phrase changes</em> while the provider is translating.', ['em'], ['phrase changes']],
  ['protected-no-translate', 'Keep <span translate="no">TranslateItBrand</span> unchanged in this sentence.', ['span'], ['TranslateItBrand']],
  ['persian-source-inline', 'ترجمهٔ <strong>متن فارسی</strong> باید طبیعی و دقیق باشد.', ['strong'], ['متن فارسی']],
  ['persian-source-plain', 'این یک جملهٔ فارسی برای ارزیابی ترجمه است.', [], ['جملهٔ فارسی', 'ترجمه']],
];

export const inlineTranslationFixtures = [
  ...readmeParagraphs.map(fixture => ({ ...fixture, category: 'readme-source', sourceLanguage: 'en', languageClass: 'monolingual', protectedContent: [], translatableContent: fixture.source.replaceAll('**', ''), targetSelector: 'p', structural: { tags: ['strong'] } })),
  ...samples.map(([id, html, tags, anchors]) => ({
    id,
    category: id.startsWith('literal-') ? 'marker-safety'
      : id === 'navigation-sidebar-interference' ? 'interference'
        : id === 'dynamic-mutation' ? 'dynamic-dom'
          : id === 'near-provider-limit' ? 'long-form'
            : tags.length ? 'inline-structure' : 'text-shape',
    source: id === 'navigation-sidebar-interference'
      ? 'Translate only this descriptive paragraph.'
      : html.replace(/<[^>]*>/g, '').replace(/&quot;/g, '"'),
    html: id === 'navigation-sidebar-interference'
      ? `<main><nav><a href="/home">Home navigation</a><a href="/help">Help label</a></nav><aside>Sidebar label</aside><p class="neighbor">Neighbor paragraph must stay outside the target.</p><p id="target-paragraph">Translate only this descriptive paragraph.</p><p class="neighbor">Another neighboring paragraph.</p></main>`
      : id === 'multi-paragraph'
        ? '<section><p>First paragraph with <em>emphasis</em>.</p><p>Second paragraph is independent.</p></section>'
        : `<p>${html}</p>`,
    targetSelector: id === 'navigation-sidebar-interference' ? '#target-paragraph' : id === 'multi-paragraph' ? 'p:first-of-type' : 'p',
    sourceLanguage: id.startsWith('persian-source-') ? 'fa'
      : ['mixed-language-fa-en', 'mixed-scripts', 'rtl-ltr-mixed'].includes(id) ? null : 'en',
    languageClass: ['mixed-language-fa-en', 'mixed-scripts', 'rtl-ltr-mixed'].includes(id) ? 'mixed' : 'monolingual',
    dynamicScenario: id === 'dynamic-mutation' ? 'Change the emphasized text after provider request begins.' : null,
    structural: { tags },
    translatableContent: (id === 'navigation-sidebar-interference' ? 'Translate only this descriptive paragraph.' : html)
      .replace(/<code>.*?<\/code>/gu, '')
      .replace(/<[^>]+translate="no"[^>]*>.*?<\/[^>]+>/gu, '')
      .replace(/<[^>]*>/g, ''),
    protectedContent: [
      ...[...html.matchAll(/<code>(.*?)<\/code>/gu)].map(match => match[1]),
      ...[...html.matchAll(/<[^>]+translate="no"[^>]*>(.*?)<\/[^>]+>/gu)].map(match => match[1]),
    ],
    anchors,
  })),
];

export function fixtureSupportsSourceLanguage(fixture, sourceLanguage) {
  if (sourceLanguage === 'auto') return ['monolingual', 'mixed'].includes(fixture.languageClass);
  if (fixture.languageClass === 'mixed') return false;
  return fixture.sourceLanguage === sourceLanguage;
}
