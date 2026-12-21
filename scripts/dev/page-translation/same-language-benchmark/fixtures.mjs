/**
 * Detector-independent HTML regression fixtures for Page Translation
 * Same-Language Protection benchmarking.
 *
 * Fixtures are strictly partitioned into two splits:
 *   - `split: "tuning"`:     Original development/regression suite (reported
 *                            snippet, historical issues #485/#486, core cases).
 *   - `split: "validation"`: Independent holdout suite added after candidate
 *                            policies were defined (short foreign fragments
 *                            in target-language blocks, shared-script siblings,
 *                            ambiguous fragments, nested containers, and
 *                            multilingual blocks). Policies are NOT tuned to
 *                            these samples.
 *
 * Ground-truth labels (`data-expect`) are authored manually from the text's
 * actual language and role — never derived from browser detector output:
 *   - "skip":      already strictly in targetLanguage; must NOT be translated.
 *   - "translate": contains non-target or mixed-language content; must be sent
 *                  to the translation provider (avoiding false skips is P0).
 *   - "ambiguous": genuinely shared word/cognate valid in both target and
 *                  foreign languages; scored separately from confirmed
 *                  foreign ("translate") and target ("skip") units.
 *   - "ignore":    non-translatable structural token (standalone mention,
 *                  hashtag, URL, numeric, `translate="no"`, `.notranslate`).
 *
 * Provenance note for `fa-tweet-reported-snippet`:
 * Only the fragment "من قبلا" (and Google's rewrite "قبلا این کار را می کردم")
 * is verbatim in this session/repository. The full verbatim off-repo X post is
 * NOT present in git history, GitHub issues, or local scratch files, so the
 * surrounding Persian clauses, inline @mention, #hashtag, and URL remain
 * explicitly marked `reported-snippet-reconstructed-context`.
 */

export const BENCHMARK_SCHEMA_VERSION = 3;

export const DATASET_IDS = Object.freeze(['phase2', 'phase3']);

export const TRANSLATABLE_ATTRIBUTES = Object.freeze(['title', 'alt', 'placeholder']);

/**
 * Exact verbatim reported Persian tweet text (separate from reconstructed DOM).
 */
export const VERBATIM_REPORTED_FA_TWEET = Object.freeze({
  leadingFragment: 'من قبلا',
  mention: '@blubank_com',
  continuation:
    'رو از خارج با اینترنت خارجی و بدون وی پی ان ایرانی باز کردم و پول جابجا کردم الان با وی پی ان ایران هم نمیتونم بازش کنم.\n\nجریان چیه؟ میشه دوباره دسترسی بدین.',
});

export const POLICY_IDS = Object.freeze([
  'none',
  'item-trusted-only',
  'item-p4c',
  'item-p4c-split',
  'block-corroborated',
]);

export const FIXTURES = Object.freeze([
  // ===========================================================================
  // TUNING SPLIT — original regression suite
  // ===========================================================================
  {
    id: 'fa-tweet-reported-snippet',
    split: 'tuning',
    category: 'reported-regression',
    provenance: 'reported-snippet-reconstructed-context',
    targetLanguage: 'fa',
    description:
      'Reconstructed X/Twitter inline DOM around exact reported Persian fragment "من قبلا" split from its continuation by inline elements.',
    html: `
      <article data-testid="tweet">
        <div data-testid="tweetText" dir="auto">
          <a href="https://example.com/user" data-expect="ignore" data-segment-kind="mention">@tehran_dev</a>
          <span data-expect="skip" data-segment-kind="short-fragment" data-reported-exact="true">من قبلا</span>
          <span data-expect="skip" data-segment-kind="full-sentence">این تنظیم را روی چند سایت مختلف امتحان کرده بودم و نتیجه برای متن های فارسی خیلی پایدار بود، فقط بخش های کوتاه گاهی تغییر می کنند.</span>
          <br>
          <a href="https://example.com/tag" data-expect="ignore" data-segment-kind="hashtag">#ترجمه</a>
          <a href="https://example.com/post" data-expect="ignore" data-segment-kind="url">https://example.com/post</a>
        </div>
      </article>
    `,
  },
  {
    id: 'fa-tweet-multiline-variant',
    split: 'tuning',
    category: 'reported-regression',
    provenance: 'reported-snippet-reconstructed-context',
    targetLanguage: 'fa',
    description:
      'Multiline variant where "من قبلا" appears on its own line separated by <br> and inline mention inside a Persian post.',
    html: `
      <article>
        <div dir="auto">
          <span data-expect="skip" data-segment-kind="short-fragment" data-reported-exact="true">من قبلا</span><br>
          <a href="https://example.com/a" data-expect="ignore" data-segment-kind="mention">@someone</a>
          <span data-expect="skip" data-segment-kind="full-sentence">همین رفتار را در مرورگر دیدم وقتی متن صفحه چندخطی بود و چند لینک وسط جمله قرار داشت.</span>
        </div>
      </article>
    `,
  },
  {
    id: 'en-inline-short-fragments',
    split: 'tuning',
    category: 'short-inline-fragments',
    provenance: 'synthetic-regression',
    targetLanguage: 'en',
    description: 'Short English fragments created by inline <b>, <em>, and <a> tags inside an English paragraph.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="short-fragment">I used to</span>
        <b data-expect="skip" data-segment-kind="short-fragment">see this</b>
        <span data-expect="skip" data-segment-kind="full-sentence">exact problem whenever inline formatting broke a normal English sentence into separate DOM text nodes during page translation.</span>
        <a href="https://example.com/docs" data-expect="ignore" data-segment-kind="url">https://example.com/docs</a>
      </p>
    `,
  },
  {
    id: 'fr-inline-short-fragments',
    split: 'tuning',
    category: 'short-inline-fragments',
    provenance: 'synthetic-regression',
    targetLanguage: 'fr',
    description: 'Short French fragments split by inline formatting inside a French article paragraph.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="short-fragment">Avant cela</span>
        <em data-expect="skip" data-segment-kind="full-sentence">nous avons vérifié que chaque paragraphe de cette documentation reste lisible après la segmentation du navigateur.</em>
      </p>
    `,
  },
  {
    id: 'ja-inline-multi-script-native',
    split: 'tuning',
    category: 'multi-script-native',
    provenance: 'synthetic-regression',
    targetLanguage: 'ja',
    description: 'Naturally multi-script Japanese (Han + Hiragana + Katakana) with a short inline fragment.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="short-fragment">以前は</span>
        <span data-expect="skip" data-segment-kind="full-sentence">このページ翻訳ツールを使って毎日ニュース記事と技術ドキュメントを快適に読んでいました。</span>
      </p>
    `,
  },
  {
    id: 'ko-inline-multi-script-native',
    split: 'tuning',
    category: 'multi-script-native',
    provenance: 'synthetic-regression',
    targetLanguage: 'ko',
    description: 'Korean paragraph combining Hangul with incidental Hanja and a short inline lead-in.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="short-fragment">이전에</span>
        <span data-expect="skip" data-segment-kind="full-sentence">한국어 웹 페이지의 번역 품질을 개선하기 위해 다양한 문장 구조를 테스트하고 기록했습니다.</span>
      </p>
    `,
  },
  {
    id: 'multilingual-feed-target-fa',
    split: 'tuning',
    category: 'multilingual-page',
    provenance: 'synthetic-regression',
    targetLanguage: 'fa',
    description: 'Mixed-language social feed targeting Persian: Persian posts should skip, foreign posts must translate.',
    html: `
      <section>
        <article>
          <p data-expect="skip" data-segment-kind="full-sentence">این یک یادداشت کامل به زبان فارسی است که درباره تجربه کار با ابزارهای ترجمه متن در مرورگر توضیح می دهد.</p>
        </article>
        <article>
          <p data-expect="translate" data-segment-kind="full-sentence">This release changes how language detection evaluates each batch independently on multilingual web pages.</p>
        </article>
        <article>
          <p data-expect="translate" data-segment-kind="full-sentence">Cette mise à jour améliore la gestion des pages multilingues dans le navigateur sans verrouiller la langue source.</p>
        </article>
        <article>
          <p data-expect="translate" data-segment-kind="full-sentence">この更新により、多言語ページで各バッチの言語判定が独立して実行されるようになりました。</p>
        </article>
        <article>
          <p data-expect="translate" data-segment-kind="full-sentence">Это обновление исправляет определение исходного языка для многоязычных страниц в браузере.</p>
        </article>
      </section>
    `,
  },
  {
    id: 'multilingual-block-short-foreign-in-fa',
    split: 'tuning',
    category: 'multilingual-page',
    provenance: 'synthetic-regression',
    targetLanguage: 'fa',
    description: 'Short foreign English phrase embedded inside an otherwise Persian block: block corroboration must NOT falsely skip it.',
    html: `
      <article>
        <p>
          <span data-expect="skip" data-segment-kind="full-sentence">این توضیح کامل به زبان فارسی است و درباره تنظیمات مرورگر برای نمایش بهتر متن های طولانی صحبت می کند</span>
          <span data-expect="translate" data-segment-kind="short-fragment">open settings</span>
          <span data-expect="skip" data-segment-kind="full-sentence">را در منوی اصلی انتخاب کنید تا تغییرات جدید به صورت خودکار ذخیره شوند.</span>
        </p>
      </article>
    `,
  },
  {
    id: 'mixed-same-script-en-de-issue-485',
    split: 'tuning',
    category: 'mixed-same-script',
    provenance: 'historical-issue',
    targetLanguage: 'en',
    description: 'Issue #485: English + German mixed sentence sharing Latin script; must NOT be skipped.',
    html: `
      <article>
        <p data-expect="translate" data-segment-kind="mixed-same-script">The weather is warm; aber morgen regnet es.</p>
      </article>
    `,
  },
  {
    id: 'mixed-same-script-en-fr',
    split: 'tuning',
    category: 'mixed-same-script',
    provenance: 'synthetic-regression',
    targetLanguage: 'en',
    description: 'English sentence switching into French mid-sentence (same Latin script); must NOT be skipped.',
    html: `
      <article>
        <p data-expect="translate" data-segment-kind="mixed-same-script">This guide explains the setup clearly, mais vous devez redémarrer le navigateur ensuite.</p>
      </article>
    `,
  },
  {
    id: 'mixed-same-script-fa-ar',
    split: 'tuning',
    category: 'mixed-same-script',
    provenance: 'synthetic-regression',
    targetLanguage: 'fa',
    description: 'Persian sentence with an Arabic clause sharing Arabic script; must NOT be skipped.',
    html: `
      <article>
        <p data-expect="translate" data-segment-kind="mixed-same-script">این گزارش درباره ترجمه است، ولكن البيانات الجديدة لم تصل بعد إلى الخادم.</p>
      </article>
    `,
  },
  {
    id: 'mixed-cross-script-fa-with-en-term',
    split: 'tuning',
    category: 'mixed-cross-script',
    provenance: 'synthetic-regression',
    targetLanguage: 'fa',
    description: 'Persian technical sentence embedding an English term; must NOT be falsely skipped when targeting Persian.',
    html: `
      <article>
        <p data-expect="translate" data-segment-kind="mixed-cross-script">برای رفع این مشکل باید cache مرورگر را پاک کنید و صفحه را دوباره بارگذاری نمایید.</p>
      </article>
    `,
  },
  {
    id: 'mixed-cross-script-zh-issue-486',
    split: 'tuning',
    category: 'mixed-cross-script',
    provenance: 'historical-issue',
    targetLanguage: 'zh-cn',
    description: 'Issue #486 style Chinese text with embedded English product term; must NOT be skipped.',
    html: `
      <article>
        <p data-expect="translate" data-segment-kind="mixed-cross-script">请在浏览器中打开 Settings 页面并检查当前的语言检测选项是否正确配置。</p>
      </article>
    `,
  },
  {
    id: 'shared-script-arabic-family-target-fa',
    split: 'tuning',
    category: 'shared-script',
    provenance: 'synthetic-regression',
    targetLanguage: 'fa',
    description: 'Arabic, Urdu, Pashto, and Sorani Kurdish texts targeting Persian; ALL foreign siblings MUST translate.',
    html: `
      <section>
        <p data-expect="translate" data-segment-kind="shared-script-sibling">هذا المقال يشرح كيفية تحسين دقة اكتشاف اللغة في الصفحات متعددة اللغات داخل المتصفح.</p>
        <p data-expect="translate" data-segment-kind="shared-script-sibling">یہ مضمون بتاتا ہے کہ ویب صفحات پر درست زبان کی شناخت کس طرح بہتر بنائی جا سکتی ہے۔</p>
        <p data-expect="translate" data-segment-kind="shared-script-sibling">دا مقاله تشریح کوي چې څنګه په ویب پاڼو کې د ژبې پیژندنې دقت ښه کیدای شي.</p>
        <p data-expect="translate" data-segment-kind="shared-script-sibling">ئەم وتارە باسی چۆنیەتی باشترکردنی ناسینەوەی زمان لە پەڕە فرەزمانەکاندا دەکات.</p>
      </section>
    `,
  },
  {
    id: 'shared-script-latin-family-target-es',
    split: 'tuning',
    category: 'shared-script',
    provenance: 'synthetic-regression',
    targetLanguage: 'es',
    description: 'Portuguese and Catalan sentences targeting Spanish (same Latin script); foreign siblings MUST translate.',
    html: `
      <section>
        <p data-expect="translate" data-segment-kind="shared-script-sibling">Este guia explica como configurar corretamente a detecção de idioma em páginas multilíngues.</p>
        <p data-expect="translate" data-segment-kind="shared-script-sibling">Aquesta guia explica com configurar correctament la detecció d'idioma en pàgines multilingües.</p>
        <p data-expect="skip" data-segment-kind="full-sentence">Esta guía explica cómo configurar correctamente la detección de idioma en páginas multilingües.</p>
      </section>
    `,
  },
  {
    id: 'shared-script-cyrillic-family-target-ru',
    split: 'tuning',
    category: 'shared-script',
    provenance: 'synthetic-regression',
    targetLanguage: 'ru',
    description: 'Ukrainian and Bulgarian sentences targeting Russian (same Cyrillic script); foreign siblings MUST translate.',
    html: `
      <section>
        <p data-expect="translate" data-segment-kind="shared-script-sibling">Цей посібник пояснює, як правильно налаштувати визначення мови на багатомовних веб-сторінках.</p>
        <p data-expect="translate" data-segment-kind="shared-script-sibling">Това ръководство обяснява как правилно да настроите разпознаването на езика на многоезични страници.</p>
        <p data-expect="skip" data-segment-kind="full-sentence">Это руководство объясняет, как правильно настроить определение языка на многоязычных страницах.</p>
      </section>
    `,
  },
  {
    id: 'shared-script-malay-target-id',
    split: 'tuning',
    category: 'shared-script',
    provenance: 'synthetic-regression',
    targetLanguage: 'id',
    description: 'Malay (ms) sentence targeting Indonesian (id); known CLD2/CLD3 blind spot tracked as a false-skip risk.',
    html: `
      <section>
        <p data-expect="translate" data-segment-kind="shared-script-sibling">Panduan ini menerangkan cara meningkatkan ketepatan pengesanan bahasa pada halaman web berbilang bahasa di pelayar.</p>
      </section>
    `,
  },
  {
    id: 'regional-chinese-variants-target-zh-cn',
    split: 'tuning',
    category: 'regional-variants',
    provenance: 'synthetic-regression',
    targetLanguage: 'zh-cn',
    description: 'Traditional Chinese (zh-tw) vs Simplified Chinese (zh-cn) targeting zh-cn.',
    html: `
      <section>
        <p data-expect="skip" data-segment-kind="regional-variant">这份文档详细说明了如何在多语言网页中正确配置语言检测和页面翻译策略。</p>
        <p data-expect="translate" data-segment-kind="regional-variant">這份文件詳細說明瞭如何在多語言網頁中正確設定語言偵測與頁面翻譯策略。</p>
      </section>
    `,
  },
  {
    id: 'regional-pt-br-target-pt',
    split: 'tuning',
    category: 'regional-variants',
    provenance: 'synthetic-regression',
    targetLanguage: 'pt',
    description: 'Brazilian Portuguese sentence targeting generic Portuguese (pt); base language matches.',
    html: `
      <section>
        <p data-expect="skip" data-segment-kind="regional-variant">Você pode configurar a tradução automática da página nas opções avançadas do navegador com segurança.</p>
      </section>
    `,
  },
  {
    id: 'block-context-excludes-notranslate',
    split: 'tuning',
    category: 'block-exclusion-guard',
    provenance: 'synthetic-regression',
    targetLanguage: 'fa',
    description:
      'Block contains a `translate="no"` Persian paragraph and a short English node outside it; block corroboration must NOT use excluded text to skip the English node.',
    html: `
      <article>
        <div translate="no" data-expect="ignore" data-segment-kind="notranslate">این متن داخل بخش ممنوع برای ترجمه قرار دارد و نباید به عنوان زمینه زبان برای متن های دیگر استفاده شود.</div>
        <span data-expect="translate" data-segment-kind="short-fragment">Read more</span>
      </article>
    `,
  },
  {
    id: 'block-context-excludes-mentions-hashtags-urls',
    split: 'tuning',
    category: 'block-exclusion-guard',
    provenance: 'synthetic-regression',
    targetLanguage: 'en',
    description: 'Block full of @mentions, #hashtags, URLs, and a short Persian fragment; must NOT skip the Persian fragment.',
    html: `
      <article>
        <a href="https://example.com/u1" data-expect="ignore" data-segment-kind="mention">@alice</a>
        <a href="https://example.com/u2" data-expect="ignore" data-segment-kind="mention">@bob</a>
        <a href="https://example.com/t1" data-expect="ignore" data-segment-kind="hashtag">#news</a>
        <a href="https://example.com/x" data-expect="ignore" data-segment-kind="url">https://example.com/article</a>
        <span data-expect="translate" data-segment-kind="short-fragment">من قبلا</span>
      </article>
    `,
  },

  // ===========================================================================
  // VALIDATION SPLIT — independent holdout suite (NOT used for policy tuning)
  // ===========================================================================
  // 1. Short foreign fragments embedded inside target-language blocks (shared-script!)
  {
    id: 'val-short-ar-in-fa-block',
    split: 'validation',
    category: 'short-foreign-shared-script',
    provenance: 'independent-validation',
    targetLanguage: 'fa',
    description: 'Short Arabic phrase embedded inside a dominant Persian paragraph (shared Arabic script).',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">در این صفحه کاربران تجربه های روزمره خود را درباره استفاده از نسخه جدید مرورگر و تنظیمات زبان می نویسند و سپس عبارت</span>
        <em data-expect="translate" data-segment-kind="short-fragment">عرض المزيد الآن</em>
        <span data-expect="skip" data-segment-kind="full-sentence">را در انتهای یادداشت مشاهده می کنند تا ادامه بحث را دنبال نمایند.</span>
      </p>
    `,
  },
  {
    id: 'val-short-ur-in-fa-block',
    split: 'validation',
    category: 'short-foreign-shared-script',
    provenance: 'independent-validation',
    targetLanguage: 'fa',
    description: 'Short Urdu phrase embedded inside a dominant Persian paragraph (shared Arabic script).',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">این راهنما مراحل دقیق به روز رسانی افزونه و بررسی کیفیت ترجمه صفحات طولانی را برای کاربران توضیح می دهد ولی دکمه</span>
        <b data-expect="translate" data-segment-kind="short-fragment">مزید پڑھیں یہاں</b>
        <span data-expect="skip" data-segment-kind="full-sentence">هنوز به زبان اصلی نمایش داده می شود و باید ترجمه شود.</span>
      </p>
    `,
  },
  {
    id: 'val-short-fa-in-ar-block',
    split: 'validation',
    category: 'short-foreign-shared-script',
    provenance: 'independent-validation',
    targetLanguage: 'ar',
    description: 'Short Persian phrase embedded inside a dominant Arabic paragraph (shared Arabic script).',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">يشرح هذا الدليل طريقة ضبط إعدادات الترجمة داخل المتصفح وتحسين جودة العرض للنصوص الطويلة ولكن العبارة</span>
        <span data-expect="translate" data-segment-kind="short-fragment">بیشتر بخوانید اینجا</span>
        <span data-expect="skip" data-segment-kind="full-sentence">ما زالت تظهر بلغة مختلفة ويجب إرسالها إلى خدمة الترجمة.</span>
      </p>
    `,
  },
  {
    id: 'val-short-de-in-en-block',
    split: 'validation',
    category: 'short-foreign-shared-script',
    provenance: 'independent-validation',
    targetLanguage: 'en',
    description: 'Short German phrase embedded inside a dominant English paragraph (shared Latin script).',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">This handbook walks teams through every configuration option for browser localization while leaving the button label</span>
        <strong data-expect="translate" data-segment-kind="short-fragment">mehr erfahren</strong>
        <span data-expect="skip" data-segment-kind="full-sentence">in its original language so reviewers can verify the translation pipeline end to end.</span>
      </p>
    `,
  },
  {
    id: 'val-short-fr-in-en-block',
    split: 'validation',
    category: 'short-foreign-shared-script',
    provenance: 'independent-validation',
    targetLanguage: 'en',
    description: 'Short French phrase embedded inside a dominant English paragraph (shared Latin script).',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">Our release checklist verifies that every documentation page loads cleanly across browsers, yet the inline note</span>
        <em data-expect="translate" data-segment-kind="short-fragment">voir la suite</em>
        <span data-expect="skip" data-segment-kind="full-sentence">still appears untranslated inside the main paragraph container.</span>
      </p>
    `,
  },
  {
    id: 'val-short-pt-in-es-block',
    split: 'validation',
    category: 'short-foreign-shared-script',
    provenance: 'independent-validation',
    targetLanguage: 'es',
    description: 'Short Portuguese phrase embedded inside a dominant Spanish paragraph (shared Latin script).',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">Esta documentación describe cómo probar la detección de idioma en páginas complejas antes de publicar cambios, aunque el enlace</span>
        <span data-expect="translate" data-segment-kind="short-fragment">saiba mais agora</span>
        <span data-expect="skip" data-segment-kind="full-sentence">sigue escrito en otro idioma y debería traducirse correctamente.</span>
      </p>
    `,
  },
  {
    id: 'val-short-uk-in-ru-block',
    split: 'validation',
    category: 'short-foreign-shared-script',
    provenance: 'independent-validation',
    targetLanguage: 'ru',
    description: 'Short Ukrainian phrase embedded inside a dominant Russian paragraph (shared Cyrillic script).',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">Эта статья подробно описывает проверку многоязычных страниц в браузере перед выпуском обновления, однако короткая подпись</span>
        <span data-expect="translate" data-segment-kind="short-fragment">читати далі тут</span>
        <span data-expect="skip" data-segment-kind="full-sentence">осталась на другом языке и должна быть отправлена переводчику.</span>
      </p>
    `,
  },

  // 2. Ambiguous fragments (shared words / cognates across languages)
  {
    id: 'val-ambiguous-latin-cognates-target-en',
    split: 'validation',
    category: 'ambiguous-fragments',
    provenance: 'independent-validation',
    targetLanguage: 'en',
    description: 'Single Latin-script words shared by English/French/German embedded inside a French paragraph.',
    html: `
      <p>
        <span data-expect="translate" data-segment-kind="full-sentence">Cette section présente les paramètres principaux de l'application pour vérifier chaque élément avant publication.</span>
        <span data-expect="ambiguous" data-segment-kind="ambiguous-cognate">Menu</span>
        <span data-expect="ambiguous" data-segment-kind="ambiguous-cognate">Version</span>
      </p>
    `,
  },
  {
    id: 'val-ambiguous-arabic-shared-words-target-fa',
    split: 'validation',
    category: 'ambiguous-fragments',
    provenance: 'independent-validation',
    targetLanguage: 'fa',
    description: 'Single words shared across Arabic, Persian, and Urdu embedded in a Persian paragraph.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">این بخش تازه برای مرور خبرهای روز و مطالعه مقاله های کوتاه درباره طراحی رابط کاربری و فناوری آماده شده است.</span>
        <span data-expect="ambiguous" data-segment-kind="ambiguous-shared-word">خبر</span>
        <span data-expect="ambiguous" data-segment-kind="ambiguous-shared-word">تاریخ</span>
      </p>
    `,
  },

  // 3. Nested containers
  {
    id: 'val-nested-blockquote-en-in-fa',
    split: 'validation',
    category: 'nested-containers',
    provenance: 'independent-validation',
    targetLanguage: 'fa',
    description: 'Short English quote nested in a <blockquote> inside a dominant Persian <article>.',
    html: `
      <article>
        <p data-expect="skip" data-segment-kind="full-sentence">این یادداشت درباره تجربه کاربران با ترجمه خودکار صفحات طولانی در مرورگرهای مدرن نوشته شده است و جزئیات فنی آن را توضیح می دهد.</p>
        <blockquote>
          <span data-expect="translate" data-segment-kind="short-fragment">Keep it simple</span>
        </blockquote>
        <p data-expect="skip" data-segment-kind="full-sentence">نویسنده در پایان نتیجه می گیرد که جلوگیری از حذف اشتباه متن های خارجی اولویت بالاتری دارد.</p>
      </article>
    `,
  },
  {
    id: 'val-nested-card-fa-in-en',
    split: 'validation',
    category: 'nested-containers',
    provenance: 'independent-validation',
    targetLanguage: 'en',
    description: 'Short Persian label inside a nested <div> inside a dominant English <article>.',
    html: `
      <article>
        <p data-expect="skip" data-segment-kind="full-sentence">This engineering update summarizes our evaluation setup for cross-browser page translation reliability across multiple writing systems.</p>
        <section>
          <div>
            <span data-expect="translate" data-segment-kind="short-fragment">ادامه مطلب</span>
          </div>
        </section>
      </article>
    `,
  },
  {
    id: 'val-nested-notranslate-wrapper',
    split: 'validation',
    category: 'nested-containers',
    provenance: 'independent-validation',
    targetLanguage: 'fa',
    description: 'Nested translate="no" Persian block adjacent to a translatable short German fragment.',
    html: `
      <section>
        <div>
          <div translate="no" data-expect="ignore" data-segment-kind="notranslate">این بخش کاملا ثابت است و نباید هیچ تاثیری روی تصمیم زبان عناصر دیگر داخل صفحه بگذارد.</div>
          <span data-expect="translate" data-segment-kind="short-fragment">Jetzt starten</span>
        </div>
      </section>
    `,
  },

  // 4. Multilingual blocks (single block container mixing 3 languages)
  {
    id: 'val-multilingual-block-fa-en-ar',
    split: 'validation',
    category: 'multilingual-block',
    provenance: 'independent-validation',
    targetLanguage: 'fa',
    description: 'Single block container mixing Persian, English, and Arabic spans.',
    html: `
      <div>
        <span data-expect="skip" data-segment-kind="full-sentence">این بخش اول به زبان فارسی نوشته شده است و درباره نمایش درست متن های چندزبانه صحبت می کند.</span>
        <span data-expect="translate" data-segment-kind="full-sentence">This middle segment is written in English and must always be sent to the translation provider.</span>
        <span data-expect="translate" data-segment-kind="full-sentence">هذا الجزء الأخير مكتوب باللغة العربية ويجب ترجمته وعدم تخطيه أبداً.</span>
      </div>
    `,
  },
  {
    id: 'val-multilingual-block-es-pt-en',
    split: 'validation',
    category: 'multilingual-block',
    provenance: 'independent-validation',
    targetLanguage: 'es',
    description: 'Single paragraph mixing Spanish, Portuguese, and English spans (all Latin script).',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">Esta primera frase está escrita claramente en español para comprobar la detección dentro de un bloque mixto.</span>
        <span data-expect="translate" data-segment-kind="full-sentence">Esta segunda frase está escrita em português e precisa ser traduzida corretamente.</span>
        <span data-expect="translate" data-segment-kind="full-sentence">This final sentence is in English inside the exact same paragraph container.</span>
      </p>
    `,
  },

  // 5. Positive short inline validation cases across additional languages
  {
    id: 'val-short-de-inline-in-de',
    split: 'validation',
    category: 'short-inline-validation',
    provenance: 'independent-validation',
    targetLanguage: 'de',
    description: 'Short German inline fragment inside a German paragraph.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="short-fragment">Früher habe</span>
        <span data-expect="skip" data-segment-kind="full-sentence">ich dieses Verhalten immer wieder beobachtet, wenn kurze Textknoten durch Inline-Tags im Dokument getrennt wurden.</span>
      </p>
    `,
  },
  {
    id: 'val-short-es-inline-in-es',
    split: 'validation',
    category: 'short-inline-validation',
    provenance: 'independent-validation',
    targetLanguage: 'es',
    description: 'Short Spanish inline fragment inside a Spanish paragraph.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="short-fragment">Antes solía</span>
        <span data-expect="skip" data-segment-kind="full-sentence">encontrar este mismo problema cuando las etiquetas en línea dividían una oración normal en varios nodos de texto.</span>
      </p>
    `,
  },
  {
    id: 'val-short-ru-inline-in-ru',
    split: 'validation',
    category: 'short-inline-validation',
    provenance: 'independent-validation',
    targetLanguage: 'ru',
    description: 'Short Russian inline fragment inside a Russian paragraph.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="short-fragment">Раньше я</span>
        <span data-expect="skip" data-segment-kind="full-sentence">часто замечал эту проблему, когда встроенные теги разбивали обычное предложение на несколько отдельных текстовых узлов.</span>
      </p>
    `,
  },
  {
    id: 'val-short-ar-inline-in-ar',
    split: 'validation',
    category: 'short-inline-validation',
    provenance: 'independent-validation',
    targetLanguage: 'ar',
    description: 'Short Arabic inline fragment inside an Arabic paragraph.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="short-fragment">كنت سابقاً</span>
        <span data-expect="skip" data-segment-kind="full-sentence">ألاحظ هذه المشكلة باستمرار عندما تقوم العناصر المضمنة بتقسيم الجملة الواحدة إلى عدة عقد نصية منفصلة.</span>
      </p>
    `,
  },

  // ===========================================================================
  // PHASE 3 EXPANDED DATASET — dataset: "phase3"
  // Preserves all Phase 2 fixtures above untouched for baseline comparison.
  // Partitioned into independent tuning and held-out validation splits.
  // ===========================================================================

  // --- Phase 3 Tuning Split ---
  {
    id: 'p3-fa-tweet-verbatim-standard',
    dataset: 'phase3',
    split: 'tuning',
    category: 'reported-verbatim',
    provenance: 'verbatim-text-standard-inline-dom',
    targetLanguage: 'fa',
    description:
      'Exact reported Persian tweet verbatim text with standard inline <a> mention markup.',
    html: `
      <article>
        <div dir="auto">
          <span data-expect="skip" data-segment-kind="short-fragment" data-reported-exact="true">${VERBATIM_REPORTED_FA_TWEET.leadingFragment}</span>
          <a href="https://example.com/blubank_com" data-expect="ignore" data-segment-kind="mention">${VERBATIM_REPORTED_FA_TWEET.mention}</a>
          <span data-expect="skip" data-segment-kind="full-sentence">${VERBATIM_REPORTED_FA_TWEET.continuation}</span>
        </div>
      </article>
    `,
  },
  {
    id: 'p3-fa-tweet-verbatim-x-wrapper',
    dataset: 'phase3',
    split: 'tuning',
    category: 'reported-verbatim',
    provenance: 'verbatim-text-reconstructed-x-inline-dom',
    targetLanguage: 'fa',
    description:
      'Exact reported Persian tweet verbatim text inside reconstructed X/Twitter-style display:inline <div><span><a> mention wrappers.',
    html: `
      <article data-testid="tweet">
        <div data-testid="tweetText" dir="auto">
          <span data-expect="skip" data-segment-kind="short-fragment" data-reported-exact="true">${VERBATIM_REPORTED_FA_TWEET.leadingFragment}</span>
          <div style="display:inline"><span style="display:inline"><a href="https://example.com/blubank_com" dir="ltr" style="display:inline" data-expect="ignore" data-segment-kind="mention">${VERBATIM_REPORTED_FA_TWEET.mention}</a></span></div>
          <span data-expect="skip" data-segment-kind="full-sentence">${VERBATIM_REPORTED_FA_TWEET.continuation}</span>
        </div>
      </article>
    `,
  },
  {
    id: 'p3-fa-mention-hashtag-url-br',
    dataset: 'phase3',
    split: 'tuning',
    category: 'token-interruptions',
    provenance: 'phase3-tuning-synthetic',
    targetLanguage: 'fa',
    description: 'Persian post interrupted by @mention, #hashtag, URL, and <br> leaving multiple short Persian fragments.',
    html: `
      <article>
        <div dir="auto">
          <span data-expect="skip" data-segment-kind="short-fragment">دیروز با</span>
          <a href="https://example.com/dev" data-expect="ignore" data-segment-kind="mention">@tehran_dev</a>
          <span data-expect="skip" data-segment-kind="short-fragment">روی نسخه</span>
          <a href="https://example.com/tag" data-expect="ignore" data-segment-kind="hashtag">#مرورگر</a>
          <br>
          <span data-expect="skip" data-segment-kind="full-sentence">تنظیمات جدید را بررسی کردیم و متوجه شدیم جملات کوتاه وسط لینک ها بیشتر در معرض بازنویسی قرار می گیرند.</span>
          <a href="https://example.com/issue" data-expect="ignore" data-segment-kind="url">https://example.com/issue</a>
        </div>
      </article>
    `,
  },
  {
    id: 'p3-short-same-script-ar-in-fa-tune',
    dataset: 'phase3',
    split: 'tuning',
    category: 'short-foreign-same-script',
    provenance: 'phase3-tuning-synthetic',
    targetLanguage: 'fa',
    description: 'Short Arabic phrase (8 chars) adjacent to @mention inside a dominant Persian post.',
    html: `
      <article>
        <div dir="auto">
          <span data-expect="skip" data-segment-kind="full-sentence">این یادداشت درباره تجربه کاربران با ترجمه خودکار صفحات طولانی در مرورگر است و در انتها نوشته</span>
          <a href="https://example.com/bot" data-expect="ignore" data-segment-kind="mention">@help_bot</a>
          <span data-expect="translate" data-segment-kind="short-fragment">اضغط هنا</span>
          <span data-expect="skip" data-segment-kind="full-sentence">تا راهنمای کامل تنظیمات زبان را در صفحه اصلی مشاهده کنند.</span>
        </div>
      </article>
    `,
  },
  {
    id: 'p3-short-same-script-fr-in-en-tune',
    dataset: 'phase3',
    split: 'tuning',
    category: 'short-foreign-same-script',
    provenance: 'phase3-tuning-synthetic',
    targetLanguage: 'en',
    description: 'Short French inline link phrase (9 chars) inside a dominant English paragraph.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">This release note summarizes every compatibility update for multilingual pages while keeping the link</span>
        <a href="https://example.com/fr" data-expect="translate" data-segment-kind="short-fragment">Lire plus</a>
        <span data-expect="skip" data-segment-kind="full-sentence">inside the same inline paragraph container.</span>
      </p>
    `,
  },
  {
    id: 'p3-inline-controls-and-attrs-en-tune',
    dataset: 'phase3',
    split: 'tuning',
    category: 'inline-controls-attributes',
    provenance: 'phase3-tuning-synthetic',
    targetLanguage: 'en',
    description: 'Inline formatting, link, button, and title/alt/placeholder attributes in an English card.',
    html: `
      <article>
        <p>
          <span data-expect="skip" data-segment-kind="full-sentence">Open the settings panel to inspect how browser translation handles inline controls and short attributes.</span>
          <strong data-expect="skip" data-segment-kind="short-fragment">Quick tip</strong>
          <button type="button" data-expect="translate" data-segment-kind="short-fragment">Mehr dazu</button>
          <span data-expect="skip" data-segment-kind="short-fragment" title="Open settings" data-expect-title="skip" data-segment-kind-title="attr-short">here</span>
        </p>
        <img src="about:blank" alt="Cerrar ventana" data-expect-alt="translate" data-segment-kind-alt="attr-short">
        <input type="text" placeholder="Rechercher" data-expect-placeholder="translate" data-segment-kind-placeholder="attr-short">
      </article>
    `,
  },
  {
    id: 'p3-multilingual-feed-no-article-tune',
    dataset: 'phase3',
    split: 'tuning',
    category: 'multilingual-feed',
    provenance: 'phase3-tuning-synthetic',
    targetLanguage: 'fa',
    description: 'Containerless multilingual feed inside a single <div> mixing Persian, English, and Arabic posts without <article> boundaries.',
    html: `
      <div class="feed">
        <div>
          <span data-expect="skip" data-segment-kind="short-fragment">صبح بخیر</span>
          <span data-expect="skip" data-segment-kind="full-sentence">این پست فارسی درباره بررسی عملکرد ترجمه خودکار در صفحات خبری چندزبانه نوشته شده است.</span>
        </div>
        <div>
          <span data-expect="translate" data-segment-kind="short-fragment">See more</span>
          <span data-expect="translate" data-segment-kind="full-sentence">This second post in the same wrapper div is written in English and must be translated.</span>
        </div>
        <div>
          <span data-expect="translate" data-segment-kind="short-fragment">اقرأ الآن</span>
          <span data-expect="translate" data-segment-kind="full-sentence">هذا المنشور الثالث داخل نفس الحاوية مكتوب باللغة العربية ويجب إرساله للترجمة دائماً.</span>
        </div>
      </div>
    `,
  },
  {
    id: 'p3-shadow-open-short-target-fa',
    dataset: 'phase3',
    split: 'tuning',
    category: 'shadow-dom',
    provenance: 'phase3-tuning-shadow-dom',
    targetLanguage: 'fa',
    description: 'Open Shadow DOM containing the verbatim Persian tweet fragment split by an inline @blubank_com mention.',
    html: `<div data-shadow-host="true"></div>`,
    shadowHtml: `
      <article>
        <div dir="auto">
          <span data-expect="skip" data-segment-kind="short-fragment" data-reported-exact="true">${VERBATIM_REPORTED_FA_TWEET.leadingFragment}</span>
          <a href="https://example.com/blubank_com" data-expect="ignore" data-segment-kind="mention">${VERBATIM_REPORTED_FA_TWEET.mention}</a>
          <span data-expect="skip" data-segment-kind="full-sentence">${VERBATIM_REPORTED_FA_TWEET.continuation}</span>
        </div>
      </article>
    `,
  },
  {
    id: 'p3-ambiguous-shared-words-tune',
    dataset: 'phase3',
    split: 'tuning',
    category: 'ambiguous-fragments',
    provenance: 'phase3-tuning-synthetic',
    targetLanguage: 'fa',
    description: 'Shared Arabic/Persian word ("سلام") embedded inside a Persian post; scored separately as ambiguous.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">در این گفتگو کاربران پیام های روزانه خود را در کنار هم می نویسند و معمولا ابتدا می گویند</span>
        <span data-expect="ambiguous" data-segment-kind="ambiguous-shared-word">سلام</span>
        <span data-expect="skip" data-segment-kind="full-sentence">و سپس درباره تنظیمات مرورگر و کیفیت ترجمه متن های طولانی صحبت می کنند.</span>
      </p>
    `,
  },

  // --- Phase 3 Held-Out Validation Split (NOT used for policy tuning) ---
  {
    id: 'p3-val-short-ar-mention-in-fa',
    dataset: 'phase3',
    split: 'validation',
    category: 'short-foreign-same-script',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'fa',
    description: 'Short Arabic fragment (8 chars) immediately adjacent to @news_bot inside a dominant Persian post.',
    html: `
      <article>
        <div dir="auto">
          <span data-expect="skip" data-segment-kind="full-sentence">گزارش جدید نشان می دهد کاربران هنگام مرور صفحه های چندزبانه روی دکمه کنار نام حساب</span>
          <a href="https://example.com/news_bot" data-expect="ignore" data-segment-kind="mention">@news_bot</a>
          <span data-expect="translate" data-segment-kind="short-fragment">اقرأ هنا</span>
          <span data-expect="skip" data-segment-kind="full-sentence">کلیک می کنند تا متن کامل اطلاعیه را مشاهده نمایند.</span>
        </div>
      </article>
    `,
  },
  {
    id: 'p3-val-short-ur-in-fa-br',
    dataset: 'phase3',
    split: 'validation',
    category: 'short-foreign-same-script',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'fa',
    description: 'Short Urdu phrase separated by <br> inside a dominant Persian block.',
    html: `
      <article>
        <p>
          <span data-expect="skip" data-segment-kind="full-sentence">این راهنمای فنی مراحل بررسی دقت ترجمه و جلوگیری از رد کردن اشتباه جملات خارجی کوتاه را شرح می دهد.</span><br>
          <span data-expect="translate" data-segment-kind="short-fragment">مزید دیکھیں</span>
        </p>
      </article>
    `,
  },
  {
    id: 'p3-val-short-fa-in-ar-link',
    dataset: 'phase3',
    split: 'validation',
    category: 'short-foreign-same-script',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'ar',
    description: 'Short Persian link text inside a dominant Arabic paragraph.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">يوضح هذا المستند خطوات اختبار اكتشاف اللغة في الصفحات الطويلة داخل المتصفح مع الحفاظ على رابط</span>
        <a href="https://example.com/fa" data-expect="translate" data-segment-kind="short-fragment">اطلاعات بیشتر</a>
        <span data-expect="skip" data-segment-kind="full-sentence">قابلاً للترجمة دون تخطيه بالخطأ.</span>
      </p>
    `,
  },
  {
    id: 'p3-val-short-de-in-en-inline',
    dataset: 'phase3',
    split: 'validation',
    category: 'short-foreign-same-script',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'en',
    description: 'Short German phrase (9 chars) emphasized inside an English paragraph.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">Reviewers check every inline element across browsers to ensure the embedded German note</span>
        <em data-expect="translate" data-segment-kind="short-fragment">mehr dazu</em>
        <span data-expect="skip" data-segment-kind="full-sentence">is always sent to the translation provider rather than skipped.</span>
      </p>
    `,
  },
  {
    id: 'p3-val-short-es-in-en-button',
    dataset: 'phase3',
    split: 'validation',
    category: 'inline-controls-attributes',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'en',
    description: 'Short Spanish button label (7 chars) embedded inside a dominant English card.',
    html: `
      <article>
        <p data-expect="skip" data-segment-kind="full-sentence">This summary card describes our cross-browser evaluation workflow for short inline interface labels.</p>
        <button type="button" data-expect="translate" data-segment-kind="short-fragment">Ver más</button>
      </article>
    `,
  },
  {
    id: 'p3-val-short-pt-in-es-url',
    dataset: 'phase3',
    split: 'validation',
    category: 'short-foreign-same-script',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'es',
    description: 'Short Portuguese phrase (9 chars) next to a URL inside a Spanish post.',
    html: `
      <article>
        <p>
          <span data-expect="skip" data-segment-kind="full-sentence">Esta nota explica cómo validar fragmentos cortos junto a enlaces externos antes de publicar la actualización.</span>
          <a href="https://example.com/ref" data-expect="ignore" data-segment-kind="url">https://example.com/ref</a>
          <span data-expect="translate" data-segment-kind="short-fragment">Veja aqui</span>
        </p>
      </article>
    `,
  },
  {
    id: 'p3-val-short-uk-in-ru-hashtag',
    dataset: 'phase3',
    split: 'validation',
    category: 'short-foreign-same-script',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'ru',
    description: 'Short Ukrainian phrase (10 chars) next to a hashtag inside a Russian post.',
    html: `
      <article>
        <p>
          <span data-expect="skip" data-segment-kind="full-sentence">В этом сообщении описана проверка коротких вставок на других славянских языках рядом с тегом</span>
          <a href="https://example.com/tag" data-expect="ignore" data-segment-kind="hashtag">#новости</a>
          <span data-expect="translate" data-segment-kind="short-fragment">Читати тут</span>
        </p>
      </article>
    `,
  },
  {
    id: 'p3-val-short-foreign-attrs-in-fa',
    dataset: 'phase3',
    split: 'validation',
    category: 'inline-controls-attributes',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'fa',
    description: 'Dominant Persian block carrying short foreign title (Arabic), alt (English), and placeholder (French) attributes.',
    html: `
      <article>
        <p data-expect="skip" data-segment-kind="full-sentence" title="عرض المزيد" data-expect-title="translate" data-segment-kind-title="attr-short">این پاراگراف کاملا فارسی است ولی ویژگی های عنوان و متن جایگزین آن به زبان های دیگر نوشته شده اند.</p>
        <img src="about:blank" alt="Open menu" data-expect-alt="translate" data-segment-kind-alt="attr-short">
        <input type="text" placeholder="Rechercher" data-expect-placeholder="translate" data-segment-kind-placeholder="attr-short">
      </article>
    `,
  },
  {
    id: 'p3-val-inline-target-short-en',
    dataset: 'phase3',
    split: 'validation',
    category: 'token-interruptions',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'en',
    description: 'Short English inline fragments split by <b> and @team inside an English paragraph.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="short-fragment">Last week</span>
        <a href="https://example.com/team" data-expect="ignore" data-segment-kind="mention">@team</a>
        <b data-expect="skip" data-segment-kind="short-fragment">we saw</b>
        <span data-expect="skip" data-segment-kind="full-sentence">the exact same fragmentation behavior whenever mentions split a normal sentence into separate text nodes.</span>
      </p>
    `,
  },
  {
    id: 'p3-val-inline-target-short-fa',
    dataset: 'phase3',
    split: 'validation',
    category: 'token-interruptions',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'fa',
    description: 'Short Persian inline fragments split by @mention and <br> inside a Persian post.',
    html: `
      <article>
        <div dir="auto">
          <span data-expect="skip" data-segment-kind="short-fragment">امروز صبح</span>
          <a href="https://example.com/support" data-expect="ignore" data-segment-kind="mention">@support_ir</a>
          <span data-expect="skip" data-segment-kind="short-fragment">از طریق</span><br>
          <span data-expect="skip" data-segment-kind="full-sentence">نسخه جدید افزونه پیام داد و گفت مشکل تغییر جملات کوتاه فارسی همچنان در برخی پست ها دیده می شود.</span>
        </div>
      </article>
    `,
  },
  {
    id: 'p3-val-inline-target-short-ru',
    dataset: 'phase3',
    split: 'validation',
    category: 'token-interruptions',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'ru',
    description: 'Short Russian inline fragment split by #релиз hashtag inside a Russian post.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="short-fragment">Вчера мы</span>
        <a href="https://example.com/rel" data-expect="ignore" data-segment-kind="hashtag">#релиз</a>
        <span data-expect="skip" data-segment-kind="full-sentence">проверили обработку коротких фрагментов в многоязычных текстах и зафиксировали результаты для обоих браузеров.</span>
      </p>
    `,
  },
  {
    id: 'p3-val-multilingual-para-br-fa',
    dataset: 'phase3',
    split: 'validation',
    category: 'multilingual-paragraph',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'fa',
    description: 'Single <p> mixing Persian prose with short English and Arabic lines separated by <br>.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">این پاراگراف برای بررسی خط های کوتاه چندزبانه در کنار متن فارسی در یک بلوک واحد طراحی شده است.</span><br>
        <span data-expect="translate" data-segment-kind="short-fragment">click here</span><br>
        <span data-expect="translate" data-segment-kind="short-fragment">عرض الكل</span>
      </p>
    `,
  },
  {
    id: 'p3-val-multilingual-feed-no-article',
    dataset: 'phase3',
    split: 'validation',
    category: 'multilingual-feed',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'es',
    description: 'Containerless feed <div> mixing Spanish, short Portuguese, and short English posts without <article> boundaries.',
    html: `
      <div class="feed">
        <div>
          <span data-expect="skip" data-segment-kind="full-sentence">Esta publicación está escrita en español y explica cómo funcionan las pruebas en páginas de noticias mixtas.</span>
        </div>
        <div>
          <span data-expect="translate" data-segment-kind="short-fragment">Saiba mais</span>
          <span data-expect="translate" data-segment-kind="full-sentence">Esta segunda publicação está em português dentro da mesma lista sem contêiner semântico.</span>
        </div>
        <div>
          <span data-expect="translate" data-segment-kind="short-fragment">Read full post</span>
        </div>
      </div>
    `,
  },
  {
    id: 'p3-shadow-open-short-foreign-in-fa',
    dataset: 'phase3',
    split: 'validation',
    category: 'shadow-dom',
    provenance: 'phase3-validation-shadow-dom',
    targetLanguage: 'fa',
    description: 'Open Shadow DOM containing a dominant Persian paragraph with a short Arabic inline fragment.',
    html: `<div data-shadow-host="true"></div>`,
    shadowHtml: `
      <article>
        <p>
          <span data-expect="skip" data-segment-kind="full-sentence">این متن داخل یک ریشه سایه باز قرار دارد و باید مثل محتوای عادی صفحه بررسی و شمارش شود ولی عبارت</span>
          <em data-expect="translate" data-segment-kind="short-fragment">اقرأ المزيد</em>
          <span data-expect="skip" data-segment-kind="full-sentence">نباید به اشتباه رد شود.</span>
        </p>
      </article>
    `,
  },
  {
    id: 'p3-val-ambiguous-cognates',
    dataset: 'phase3',
    split: 'validation',
    category: 'ambiguous-fragments',
    provenance: 'phase3-validation-holdout',
    targetLanguage: 'en',
    description: 'Shared Latin cognates ("Radio", "Hotel") valid across en/de/fr; scored separately as ambiguous.',
    html: `
      <p>
        <span data-expect="skip" data-segment-kind="full-sentence">These standalone words are spelled identically across multiple European languages and remain genuinely ambiguous without context.</span>
        <span data-expect="ambiguous" data-segment-kind="ambiguous-cognate">Radio</span>
        <span data-expect="ambiguous" data-segment-kind="ambiguous-cognate">Hotel</span>
      </p>
    `,
  },
]);

/**
 * Dynamic DOM mutation scenarios executed against real PageTranslationBridge
 * with `autoTranslateOnDOMChanges: true` to verify rediscovery and fresh
 * per-item guard evaluation (no stale context inheritance).
 */
export const DYNAMIC_FIXTURES = Object.freeze([
  {
    id: 'p3-dyn-target-to-foreign-mutation',
    dataset: 'phase3',
    split: 'validation',
    category: 'dynamic-mutation',
    targetLanguage: 'fa',
    description: 'Short target-language fragment mutates via characterData to a short Arabic phrase inside an unchanged Persian block.',
    initialHtml: `
      <article>
        <p>
          <span id="dyn-target" data-expect="skip" data-segment-kind="short-fragment">امروز صبح</span>
          <span data-expect="skip" data-segment-kind="full-sentence">این توضیح کامل به زبان فارسی است و برای بررسی تغییر متن کوتاه در زمان اجرا طراحی شده است.</span>
        </p>
      </article>
    `,
    mutationType: 'characterData',
    targetSelector: '#dyn-target',
    mutatedText: 'عرض المزيد الآن',
    mutatedExpect: 'translate',
  },
  {
    id: 'p3-dyn-insert-short-foreign-into-target-block',
    dataset: 'phase3',
    split: 'validation',
    category: 'dynamic-mutation',
    targetLanguage: 'fa',
    description: 'Short English and Arabic nodes are dynamically appended into an already-discovered Persian block.',
    initialHtml: `
      <article>
        <p id="dyn-container">
          <span data-expect="skip" data-segment-kind="full-sentence">این پاراگراف اولیه کاملا به زبان فارسی است و پس از کشف اولیه، گره های کوتاه خارجی به آن اضافه می شوند.</span>
        </p>
      </article>
    `,
    mutationType: 'appendChildren',
    targetSelector: '#dyn-container',
    insertedNodes: [
      { tag: 'span', text: 'Read more', expect: 'translate', segmentKind: 'short-fragment' },
      { tag: 'span', text: 'اقرأ هنا', expect: 'translate', segmentKind: 'short-fragment' },
    ],
  },
  {
    id: 'p3-dyn-block-prose-mutates-to-foreign',
    dataset: 'phase3',
    split: 'validation',
    category: 'dynamic-mutation',
    targetLanguage: 'fa',
    description: 'Surrounding Persian sentence mutates to English while an adjacent short fragment stays unchanged.',
    initialHtml: `
      <article>
        <p>
          <span data-expect="skip" data-segment-kind="short-fragment">من قبلا</span>
          <span id="dyn-prose" data-expect="skip" data-segment-kind="full-sentence">این توضیح کامل فارسی را در صفحه اصلی دیده بودم و هنوز در حال بررسی رفتار آن هستم.</span>
        </p>
      </article>
    `,
    mutationType: 'characterData',
    targetSelector: '#dyn-prose',
    mutatedText: 'This surrounding sentence mutated to English and must never be falsely skipped.',
    mutatedExpect: 'translate',
    companionShortText: 'من قبلا',
  },
]);

/**
 * Compare two string arrays as multisets, preserving exact multiplicity.
 * Reports missing, unexpected, and duplicate-excess items.
 */
export function compareMultisets(expected, actual) {
  const expectedCounts = new Map();
  for (const item of expected) {
    expectedCounts.set(item, (expectedCounts.get(item) || 0) + 1);
  }
  const actualCounts = new Map();
  for (const item of actual) {
    actualCounts.set(item, (actualCounts.get(item) || 0) + 1);
  }
  const missing = [];
  const unexpected = [];
  for (const [item, count] of expectedCounts.entries()) {
    const got = actualCounts.get(item) || 0;
    if (got < count) missing.push({ text: item, expected: count, actual: got });
  }
  for (const [item, count] of actualCounts.entries()) {
    const exp = expectedCounts.get(item) || 0;
    if (count > exp) unexpected.push({ text: item, expected: exp, actual: count });
  }
  return {
    matches: missing.length === 0 && unexpected.length === 0,
    missing,
    unexpected,
  };
}

/**
 * Mount a fixture into `fixtureRoot`, attaching an open Shadow Root when
 * `fixture.shadowHtml` is provided.
 */
export function mountFixture(fixtureRoot, fixture) {
  fixtureRoot.innerHTML = fixture.html;
  if (fixture.shadowHtml) {
    const host = fixtureRoot.querySelector('[data-shadow-host="true"]');
    if (host) {
      const shadowRoot = host.shadowRoot || host.attachShadow({ mode: 'open' });
      shadowRoot.innerHTML = fixture.shadowHtml;
    }
  }
}

/**
 * Independent PR #553 regression cases for OperationSourceLanguageResolver.
 */
export const PR553_BATCH_CASES = Object.freeze([
  {
    id: 'pr553-sequential-en-then-fa',
    description: 'Batch 1 (English) followed by Batch 2 (Persian) targeting Persian with AUTO source must resolve independently.',
    targetLanguage: 'fa',
    requestedSourceLanguage: 'auto',
    batches: [
      {
        id: 'batch-1-en',
        items: [{ id: '1', text: 'This English paragraph should be resolved independently without locking subsequent batches.' }],
        expectedEffectiveSource: 'en',
        expectMixedRisk: false,
      },
      {
        id: 'batch-2-fa',
        items: [{ id: '2', text: 'این متن فارسی نباید زبان مبدا انگلیسی را از دسته قبلی به ارث ببرد و باید خودکار باقی بماند.' }],
        expectedEffectiveSource: 'auto',
        expectSameLanguageAuto: true,
      },
    ],
  },
  {
    id: 'pr553-sequential-ja-then-ru',
    description: 'Batch 1 (Japanese) followed by Batch 2 (Russian) targeting English with AUTO source.',
    targetLanguage: 'en',
    requestedSourceLanguage: 'auto',
    batches: [
      {
        id: 'batch-1-ja',
        items: [{ id: '1', text: 'この日本語の段落は独立して言語判定される必要があります。' }],
        expectedEffectiveSource: 'ja',
        expectMixedRisk: false,
      },
      {
        id: 'batch-2-ru',
        items: [{ id: '2', text: 'Этот русский абзац должен определяться независимо от предыдущего японского пакета.' }],
        expectedEffectiveSource: 'ru',
        expectMixedRisk: false,
      },
    ],
  },
  {
    id: 'pr553-mixed-batch-keeps-auto',
    description: 'Mixed-language batch (English + Persian) targeting Persian must keep AUTO source.',
    targetLanguage: 'fa',
    requestedSourceLanguage: 'auto',
    batches: [
      {
        id: 'batch-mixed',
        items: [
          { id: '1', text: 'This is a clear English sentence inside a mixed batch.' },
          { id: '2', text: 'این هم یک جمله فارسی واضح در همان دسته ترکیبی است.' },
        ],
        expectedEffectiveSource: 'auto',
        expectMixedRisk: true,
      },
    ],
  },
  {
    id: 'pr553-explicit-source-preserved',
    description: 'Explicit source language selection (fr → en) must be preserved without auto-detection override.',
    targetLanguage: 'en',
    requestedSourceLanguage: 'fr',
    batches: [
      {
        id: 'batch-explicit-fr',
        items: [{ id: '1', text: 'Bonjour tout le monde, ceci est un test explicite.' }],
        expectedEffectiveSource: 'fr',
        expectMixedRisk: false,
      },
    ],
  },
]);

/**
 * Count all non-empty primitive text nodes and translatable attribute nodes
 * (`title`, `alt`, `placeholder`) under `fixtureRoot`, traversing open Shadow Roots.
 * Used to verify discovery accounting against what PageTranslationBridge emits.
 */
export function countExpectedDomUnits(
  fixtureRoot,
  { translatableAttributeNames = TRANSLATABLE_ATTRIBUTES } = {},
) {
  const units = [];
  const doc = fixtureRoot.ownerDocument;
  const attrList = Array.from(translatableAttributeNames);

  const walkRoot = (root, insideShadow = false) => {
    const walker = doc.createTreeWalker(root, 5 /* NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT */);
    let node;
    while ((node = walker.nextNode()) !== null) {
      if (node.nodeType === 1 /* Node.ELEMENT_NODE */) {
        if (node.getAttribute?.('translate') === 'no' || node.classList?.contains?.('notranslate')) {
          continue;
        }
        for (const attrName of attrList) {
          const attr = node.getAttributeNode?.(attrName);
          if (!attr) continue;
          const trimmed = (attr.value || '').trim();
          if (!trimmed) continue;
          const annotation = resolveExpectedAnnotation(attr, fixtureRoot);
          units.push({ text: trimmed, nodeType: 2, attrName, ...annotation });
        }
        if (node.shadowRoot) {
          walkRoot(node.shadowRoot, true);
        }
        continue;
      }

      if (insideShadow && node.parentNode === root) continue;
      const trimmed = (node.nodeValue || '').trim();
      if (!trimmed) continue;
      const annotation = resolveExpectedAnnotation(node, fixtureRoot);
      units.push({ text: trimmed, nodeType: 3, ...annotation });
    }
  };

  walkRoot(fixtureRoot);
  return units;
}

/**
 * Resolve detector-independent expected label for a discovered DOM node
 * (Text node or Attribute node, including inside open Shadow Roots).
 */
export function resolveExpectedAnnotation(node, fixtureRoot) {
  const isAttr = node?.nodeType === 2;
  const attrName = isAttr ? String(node.name || '').toLowerCase() : null;
  if (isAttr && node.ownerElement) {
    const attrExpect = node.ownerElement.getAttribute?.(`data-expect-${attrName}`);
    if (attrExpect) {
      return {
        expect: attrExpect,
        segmentKind: node.ownerElement.getAttribute?.(`data-segment-kind-${attrName}`) || 'attr-short',
        reportedExact: false,
      };
    }
  }

  let current = node?.nodeType === 1 ? node : (node?.ownerElement || node?.parentElement || null);
  let expect = 'translate';
  let segmentKind = isAttr ? 'attr-short' : 'unlabeled';
  let reportedExact = false;

  while (current && current !== fixtureRoot) {
    if (current.getAttribute?.('translate') === 'no' || current.classList?.contains?.('notranslate')) {
      return { expect: 'ignore', segmentKind: 'notranslate', reportedExact: false };
    }
    if (expect === 'translate' && current.hasAttribute?.('data-expect')) {
      expect = current.getAttribute('data-expect');
      segmentKind = current.getAttribute('data-segment-kind') || segmentKind;
      reportedExact = current.getAttribute('data-reported-exact') === 'true';
      break;
    }
    current = current.parentElement || current.getRootNode?.()?.host || null;
  }

  return { expect, segmentKind, reportedExact };
}
