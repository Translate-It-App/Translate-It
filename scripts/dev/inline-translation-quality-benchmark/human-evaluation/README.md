# Blinded Human Evaluation Tool

A standalone, zero-dependency, offline browser tool for blinded pairwise human evaluation of inline-formatted translation outputs (`Baseline` vs. `Candidate`). It lives under the inline translation quality benchmark as an independent development utility with no production runtime integration.

## Purpose and Methodology

Automated structural validators verify marker survival and DOM reconstruction safety, not semantic quality. This tool supports structured human judgment across four independent criteria:

1. **Semantic accuracy** (`دقت انتقال مفهوم`)
2. **Fluency and naturalness** (`روان بودن و طبیعی بودن ترجمه`)
3. **Formatting association** (`صحت محل تأکیدها و قالب‌بندی متن`)
4. **Overall preference** (`ترجمه بهتر در مجموع`)

For every criterion, reviewers choose among five options with no preselection:

- `A بهتر است` (A is better)
- `B بهتر است` (B is better)
- `تفاوت محسوسی ندارند` (No noticeable difference / tie)
- `هر دو نامناسب هستند` (Both unacceptable)
- `قادر به ارزیابی نیستم` (Unable to evaluate)

Optional issue tags (`incorrect_meaning`, `missing_content`, `untranslated_words`, `incorrect_word_order`, `incorrect_formatting_association`, `added_content`, `awkward_phrasing`) can be assigned independently to A, B, or both, alongside optional free-text notes.

The tool intentionally avoids combined weighted scores, automatic GO/NO-GO verdicts, and statistical significance claims.

## Directory Layout

```text
scripts/dev/inline-translation-quality-benchmark/human-evaluation/
  prepare-dataset.mjs           CLI to validate & split a matchedPairs JSON dataset
  serve.mjs                     Zero-dependency 127.0.0.1 HTTP server with strict CSP
  verify-browser.mjs            Portable headless Chrome E2E verification script
  examples/
    synthetic-dataset.json      Deterministic synthetic example dataset (non-production)
  public/
    index.html                  Persian RTL interface shell (no inline script/style)
    styles.css                  Responsive light/dark theme with neutral A/B styling
    app.js                      UI controller and safe text-node/AST renderer
    schema.js                   Shared parser, canonical hashing, and schema validation
    stats.js                    Separate counts, explicit denominators, JSON/CSV exports
```

## Quick Start (Fresh Checkout)

Launch immediately using the built-in synthetic example dataset (prepared in memory, no prior artifacts required):

```bash
node scripts/dev/inline-translation-quality-benchmark/human-evaluation/serve.mjs
```

Open `http://127.0.0.1:4173/`.

Optional flags:

- `--port <port>` (or `PORT=<port>`): listen on another localhost port (`0` selects an ephemeral port).
- `--data-dir <dir>` (or `EVAL_DATA_DIR=<dir>`): serve prepared files from a specific directory.
- `--synthetic`: force the built-in synthetic example dataset even when a prepared dataset exists under `dist/dev/`.

Running via `serve.mjs` is recommended over opening `index.html` with `file://` so `fetch` and `localStorage` persistence behave consistently across browsers.

## Input Dataset Schema

Datasets are JSON objects containing a non-empty `matchedPairs` array:

```json
{
  "schemaVersion": 1,
  "datasetId": "optional-stable-id",
  "datasetLabel": "Optional display label",
  "evidenceStatus": "unseen",
  "evidenceNote": "Optional methodological note",
  "matchedPairs": [
    {
      "fixture": "unique-fixture-id",
      "pair": "en-fa",
      "category": "optional-category",
      "browser": "optional-browser-name",
      "effectiveLanguagePair": {
        "baseline": "en->fa",
        "candidate": "en->fa"
      },
      "sourcePlainText": "Keep the first phrase readable.",
      "sourceHtml": "<p>Keep <strong>the first</strong> phrase readable.</p>",
      "baselineNodeValues": ["...", "...", "..."],
      "candidateNodeValues": ["...", "...", "..."]
    }
  ],
  "unmatchedOrFailed": []
}
```

Requirements:

- `fixture` must be unique and non-empty.
- `sourceHtml` may contain only allowlisted tags: `div`, `p`, `span`, `strong`, `b`, `em`, `i`, `a`. Comments and void tags are rejected.
- `baselineNodeValues` and `candidateNodeValues` must match the exact number of text nodes parsed from `sourceHtml`.
- If `sourcePlainText`, `baselineTranslatedText`, or `candidateTranslatedText` are provided, they must equal the exact joined node arrays.
- Original text, whitespace, punctuation, entities, and Unicode directional marks are preserved verbatim without normalization.
- `evidenceStatus` supports `previously-observed`, `unseen`, `synthetic-example`, and `custom-imported`.

## Preparing and Importing Datasets

### Option A: CLI preparation

```bash
node scripts/dev/inline-translation-quality-benchmark/human-evaluation/prepare-dataset.mjs \
  --input /path/to/matched-pairs.json \
  --output-dir dist/dev/inline-translation-quality-benchmark/human-evaluation
```

Additional CLI options: `--dataset-id`, `--dataset-label`, `--evidence-status`, `--evidence-note`, `--unmatched-file`, `--allow-marker-leak`.

The default output directory (`dist/dev/inline-translation-quality-benchmark/human-evaluation/`) is ignored by Git. When present, `serve.mjs` loads it automatically.

### Option B: Import directly in the browser

On the setup screen, click **«بارگذاری مجموعه داده جدید (JSON)»**. The file is validated and split immediately in memory into:

- A blinded dataset (`localStorage` key `ti_eval_dataset:<datasetId>`) containing only opaque `caseId` and `v1`/`v2` variant slots.
- A separate answer key (`localStorage` key `ti_eval_key:<datasetId>`) that is not read until explicit reveal confirmation.

## Blinding Methodology and Limitations

- **Separate answer key:** When served via `serve.mjs`, `data/answer-key.json` is not requested during setup, evaluation, or modal display. It is fetched only after explicit user confirmation to reveal results.
- **Canonical dataset identity:** `datasetHash`, opaque `caseId`, and deterministic opaque `v1`/`v2` assignments derive from canonical source data, formatting AST, and both exact translation arrays (independent of input array order). Any edit to source text, formatting tags/nesting, or either translation produces a new hash and prevents accidental session mixing.
- **Per-session randomization:** Each new evaluation session uses `crypto.getRandomValues` to shuffle evaluation order and assign `v1`/`v2` to displayed slots `A`/`B`.
- **Safe rendering:** Source and translated text are rendered exclusively via `document.createTextNode()` into allowlisted elements. Links (`<a>`) render inertly without `href`. No `innerHTML` or external network calls are used.
- **Identical styling:** Cards for Translation A and Translation B share identical CSS classes, colors, typography, and layout.
- **Known limitations:**
  - Invisible Unicode directional marks (e.g., `U+200F`, `U+200E`) present in captured provider outputs are preserved verbatim rather than stripped, so raw outputs can still differ in directional-mark presence.
  - Small sample sizes do not establish statistical significance or general provider quality.
  - Only matched successful pairs enter comparative scoring; unmatched, failed, or deferred cases are recorded separately.
  - Blinding is designed to prevent inadvertent reviewer bias, not to resist deliberate inspection of local files by the operator holding the dataset.

## Saving, Resuming, and Transferring Progress

- Progress saves automatically to `localStorage` under `ti_eval_session:<datasetId>` on every vote, issue toggle, note change, and navigation step.
- Exported progress files (`ti-inline-eval-progress`, JSON) contain only opaque `v1`/`v2` mappings (`abMap`), case order, votes, issues, and notes — never strategy names outside free-text notes.
- To transfer progress to another browser profile, import the **same** dataset JSON in the second profile and then import the exported progress JSON. Canonical identity ensures identical `datasetId`, `datasetHash`, `caseId`s, displayed A/B translations, and final scoring.
- Importing a progress file marked `completed: true` never fetches `answer-key.json` or reveals strategy identities automatically; an explicit confirmation modal lets the reviewer cancel, save in blind mode, or confirm reveal.
- Malformed, incompatible, or corrupted progress entries are rejected or ignored safely without overwriting an active valid session or breaking reload recovery.

## Understanding Results and Denominators

After explicit confirmation, the results screen reports counts separately for `Candidate` wins, `Baseline` wins, ties, both unacceptable, unable to evaluate, and skipped/unanswered cases, broken down by criterion, language pair, fixture category, and issue type. Every rate lists its explicit denominator:

- **Decisive rate:** `wins / (candidateWins + baselineWins)`
- **Evaluable rate:** `wins / (candidateWins + baselineWins + ties + bothUnacceptable)`
- **All-cases rate:** `count / totalSessionCases`

Results can be exported as structured **JSON** or UTF-8 BOM **CSV** (RFC 4180 quoted, with leading-character formula-injection neutralization).

## Generated Artifacts and Privacy

Do **not** commit:

- Captured live translation evidence or raw provider responses
- Generated `blind-cases.json`, `answer-key.json`, `unmatched-and-failed.json`, or `dataset-validation.json`
- Reviewer progress files, completed JSON/CSV reports, browser profiles, or screenshots

Store generated files under the Git-ignored `dist/dev/inline-translation-quality-benchmark/human-evaluation/` directory or another private location outside the repository.

## Running Verification

### Unit and schema tests (Vitest)

```bash
pnpm test:run scripts/dev/page-translation/inline-translation-quality-benchmark.human-evaluation.test.js
```

### Real-browser verification (headless Chrome)

```bash
node scripts/dev/inline-translation-quality-benchmark/human-evaluation/verify-browser.mjs
```

Pass `--chrome-bin <path>` or set `CHROME_BIN` if Chrome/Chromium is not on `PATH` or in the standard Puppeteer cache. The script runs offline against the synthetic example dataset using disposable profiles and exits cleanly with zero persistent artifacts.
