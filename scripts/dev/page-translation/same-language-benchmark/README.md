# Page Translation Same-Language Benchmark

Empirical benchmark for **Page Translation Same-Language Protection** (Phase 2 baseline & Phase 3 short-fragment evaluation).

Exercises the real production pipeline inside Chrome and Firefox extension pages:
- `PageTranslationBridge` DOM discovery + `domtranslator` `NodesTranslator` segmentation (including `title`/`alt`/`placeholder` attributes and open Shadow DOM)
- `PageTranslationHelper.shouldTranslate()` filtering
- `PageTranslationScheduler._executeBatchRequest()` dispatch verification against the production `item-p4c-split` guard
- `browser.i18n.detectLanguage()` (Chrome CLD3 / Firefox CLD2)
- `OperationSourceLanguageResolver` independent per-batch AUTO verification (PR #553)
- Dynamic DOM mutation scenarios (`characterData` and child insertion)

No live translation provider calls are made. Live provider distortion measurements
(e.g., Google rewriting `"من قبلا"` → `"قبلا این کار را می کردم"`) are kept strictly
separate from deterministic benchmark results.

## Fixtures & Provenance

Ground-truth labels (`data-expect="skip|translate|ambiguous|ignore"`) are authored manually
and independently of detector predictions, partitioned into `tuning` (30 fixtures) and
held-out `validation` (33 fixtures) across two datasets (`phase2`: 39 fixtures, `phase3`:
24 fixtures) plus 3 dynamic DOM mutation scenarios:

- `fa-tweet-reported-snippet` / `fa-tweet-multiline-variant`: reconstructed X-style DOM around
  the exact reported Persian fragment `"من قبلا"`.
- `p3-fa-tweet-verbatim-standard` / `p3-fa-tweet-verbatim-x-wrapper` /
  `p3-shadow-open-short-target-fa`: exact verbatim reported Persian tweet text with standard
  inline `<a>`, reconstructed X-style `display:inline` `<div><span><a>` wrappers, and open
  Shadow DOM.
- Short inline fragments across `fa`, `en`, `fr`, `de`, `es`, `ru`, `ja`, `ko`, plus token
  interruptions (`@mention`, `#hashtag`, URL, `<br>`), inline controls (`<a>`, `<button>`),
  and translatable attributes (`title`, `alt`, `placeholder`).
- Short same-script foreign fragments embedded inside target-language prose (`ar`/`ur` in `fa`,
  `fa` in `ar`, `fr`/`de`/`es` in `en`, `pt` in `es`, `uk` in `ru`).
- Multilingual feeds (with and without `<article>` wrappers), mixed-language same-script
  sentences (Issue #485), cross-script sentences (Issue #486), shared-script sibling languages,
  regional variants (`zh-cn` vs `zh-tw`, `pt` vs `pt-br`), ambiguous cognates/shared words
  scored separately, and block-exclusion guards.

## Policies Compared (Committed Benchmark)

1. `none` — No same-language skip baseline.
2. `item-trusted-only` — Item-only `isReliable` + script-compatible match.
3. `item-p4c` — Conservative item-only (`>=20 letters & >=3 words` / dense `>=8`, purity `>=95%`, BCP-47 subtag guard).
4. `item-p4c-split` — **Production Phase 2 guard** (`PageTranslationSameLanguageGuard.js`): `item-p4c` + zero non-target percentage check + midpoint clause/whitespace half-split agreement.
5. `block-corroborated` — Benchmark comparison only (rejected): `item-p4c-split` + bounded block-context corroboration for short items.

## Phase 3 Short-Fragment Protection Experiment — NO-GO Decision

**Decision:** **NO-GO for Phase 3 detector/context-based short-fragment protection. Retain `item-p4c-split` (Phase 2) in production.**

### Objective & Methodology

We evaluated whether bounded, structurally related **inline-run context** (instead of enclosing
block inheritance) could safely protect short same-language fragments below Phase 2's length gate
with zero observed false skips across Chrome and Firefox.

- Candidates were designed and tuned on the 30 `tuning` fixtures only and frozen before
  evaluating the 33 held-out `validation` fixtures.
- Full-length items (`meetsLengthGate === true`) delegated directly to `item-p4c-split` (zero
  full-item regressions).
- Structural inline-run extraction rejected non-`Text` nodes (`title`/`alt`/`placeholder`
  attributes), interactive controls (`<a>` prose links, `<button>`, `<input>`, interactive ARIA
  roles), excluded regions (`translate="no"`, `.notranslate`, `code`/`pre`), conflicting `lang`
  attributes, paragraph breaks (`\n\n`, `<br><br>`), and sentence-terminal punctuation, while
  transparently bridging `@mention`, `#hashtag`, and URL tokens (including `display:inline`
  wrappers, measured via `layoutQueries` = `getComputedStyle` call count).
- No language-specific, provider-specific, or website-specific rules were used.

### Evaluated Benchmark-Only Candidates

1. **`inline-run-strict`**: Same-sentence inline run (`<br>` stops walk); rejects reliable item
   conflict; requires both `contextOnly` and `combinedRun` to pass `item-p4c-split`.
2. **`inline-run-window-split`**: Same-sentence inline run (single `<br>` allowed); builds a tight
   balanced local window (`~35 chars`) around the short fragment so neighbor prose is bounded, and
   requires both the balanced window and `combinedRun` to pass `item-p4c-split`.
3. **`inline-run-no-item-conflict`**: Same-sentence inline run (single `<br>` allowed); rejects
   any non-target language prediction on the short item (even when `isReliable === false`);
   requires `contextOnly` and `combinedRun` to pass `item-p4c-split`.
4. **`inline-run-positive-item`**: Same-sentence inline run (single `<br>` allowed); requires a
   positive, unmixed target-language prediction on the short item itself (`>= 90%`, zero
   non-target languages, allowing `isReliable === false`) corroborated by `contextOnly` and
   `combinedRun` passing `item-p4c-split`.

### Frozen Benchmark Results

Captured on 2026-12-21 in real **Chrome 159 (`159.0.8154.112`, CLD3)** and **Firefox 162
(`162.0.1`, CLD2)**. Both runs passed strict capture validation (**VALID**: `184/184` bridge
units discovered, `162` eligible evaluated, scheduler dispatch **PASS**, PR #553 **4/4**, dynamic
scenarios **3/3**, `0` detector API errors).

#### Combined Summary (Phase 2 + Phase 3 — 63 fixtures)

| Browser | Policy | False Skips | Correct Short Skips | Correct Total (Short / Full*) | Ambiguous Skipped | Char Reduction | Detector Calls | Layout Queries | Eval Time (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome 159 | `item-p4c-split` (Phase 2) | **0/62 (0.0%)** | 0/25 | 59/93 (0 / 59) | 0/7 | 62.2% | 213 | 0 | 172.9 |
| Chrome 159 | `block-corroborated` | 18/62 (29.0%) | 21/25 | 81/93 (21 / 60) | 5/7 | 66.8% | 396 | 0 | 308.3 |
| Chrome 159 | `inline-run-strict` | 12/62 (19.4%) | 14/25 | 74/93 (14 / 60) | 1/7 | 65.4% | 435 | 16 | 325.7 |
| Chrome 159 | `inline-run-window-split` | 2/62 (3.2%) | 10/25 | 70/93 (10 / 60) | 0/7 | 63.4% | 373 | 16 | 255.8 |
| Chrome 159 | `inline-run-no-item-conflict` | **0/62 (0.0%)** | 10/25 | 70/93 (10 / 60) | 0/7 | 63.3% | 326 | 16 | 243.6 |
| Chrome 159 | `inline-run-positive-item` | **0/62 (0.0%)** | 10/25 | 70/93 (10 / 60) | 0/7 | 63.3% | 326 | 16 | 234.6 |
| Firefox 162 | `item-p4c-split` (Phase 2) | **0/62 (0.0%)** | 0/25 | 63/93 (0 / 63) | 0/7 | 66.7% | 220 | 0 | 105.0 |
| Firefox 162 | `block-corroborated` | 10/62 (16.1%) | 25/25 | 89/93 (25 / 64) | 5/7 | 70.4% | 377 | 0 | 211.0 |
| Firefox 162 | `inline-run-strict` | 5/62 (8.1%) | 17/25 | 81/93 (17 / 64) | 1/7 | 69.0% | 412 | 16 | 220.0 |
| Firefox 162 | `inline-run-window-split` | 4/62 (6.5%) | 18/25 | 82/93 (18 / 64) | 1/7 | 68.8% | 420 | 16 | 196.0 |
| Firefox 162 | `inline-run-no-item-conflict` | 5/62 (8.1%) | 22/25 | 86/93 (22 / 64) | 1/7 | 69.4% | 444 | 16 | 250.0 |
| Firefox 162 | `inline-run-positive-item` | **0/62 (0.0%)** | 5/25 | 69/93 (5 / 64) | 0/7 | 67.3% | 301 | 16 | 148.0 |

_\*One validation item tagged `full-sentence` (`"نباید به اشتباه رد شود."`, 18 letters) is below Phase 2's 20-letter length gate (`below-length-gate`), explaining the `+1` in the `Full` column; all items meeting `meetsLengthGate` matched `item-p4c-split` identically._

#### Held-Out Validation Split Only (33 fixtures: 18 Phase 2 + 15 Phase 3)

| Browser | Policy | False Skips | Correct Skips (Short / Full*) | Char Reduction | Detector Calls | Layout Queries | Eval Time (ms) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chrome 159 | `item-p4c-split` | **0/31 (0.0%)** | 37/52 (0 / 37) | 71.6% | 127 | 0 | 95.8 |
| Chrome 159 | `inline-run-strict` | 11/31 (35.5%) | 43/52 (5 / 38) | 76.0% | 262 | 5 | 183.3 |
| Chrome 159 | `inline-run-window-split` | 1/31 (3.2%) | 40/52 (2 / 38) | 72.6% | 209 | 5 | 121.6 |
| Chrome 159 | `inline-run-no-item-conflict` | **0/31 (0.0%)** | 42/52 (4 / 38) | 72.9% | 188 | 5 | 102.7 |
| Chrome 159 | `inline-run-positive-item` | **0/31 (0.0%)** | 42/52 (4 / 38) | 72.9% | 188 | 5 | 117.8 |
| Firefox 162 | `item-p4c-split` | **0/31 (0.0%)** | 39/52 (0 / 39) | 77.3% | 129 | 0 | 52.0 |
| Firefox 162 | `inline-run-strict` | 4/31 (12.9%) | 47/52 (7 / 40) | 79.8% | 233 | 5 | 85.0 |
| Firefox 162 | `inline-run-window-split` | 3/31 (9.7%) | 47/52 (7 / 40) | 79.5% | 232 | 5 | 89.0 |
| Firefox 162 | `inline-run-no-item-conflict` | 4/31 (12.9%) | 49/52 (9 / 40) | 80.2% | 246 | 5 | 101.0 |
| Firefox 162 | `inline-run-positive-item` | **0/31 (0.0%)** | 42/52 (2 / 40) | 78.1% | 176 | 5 | 72.0 |

#### Reported Persian Fragment (`"من قبلا"`) Across All 5 Fixtures

| Policy | Chrome 159 (CLD3: `ar 100%`, unreliable) | Firefox 162 (CLD2: `[]`) |
| --- | --- | --- |
| `item-p4c-split` | 0/5 (`below-length-gate`) | 0/5 (`below-length-gate`) |
| `inline-run-strict` | 4/5 (skips all except `<br>` variant) | 4/5 (skips all except `<br>` variant) |
| `inline-run-window-split` | 4/5 (`<br>` variant rejected: `split-disagree:ar`) | 5/5 |
| `inline-run-no-item-conflict` | 0/5 (`inline-item-conflict:ar`) | 5/5 |
| `inline-run-positive-item` | 0/5 (`inline-item-mismatch:ar`) | 0/5 (`inline-item-no-signal`) |

### Rejection Reasons

1. **`inline-run-strict` — Rejected (false skips & dynamic false skip):** Even after blocking
   attributes, prose links, buttons, `<br>`, and cross-sentence text, same-sentence inline
   context overwhelmed short same-script foreign `<span>` elements (`12/62` false skips in Chrome,
   `5/62` in Firefox, including `"اضغط هنا"`, `"اقرأ هنا"`, `"mehr dazu"`, `"voir la suite"`,
   `"اقرأ المزيد"`).
2. **`inline-run-window-split` — Rejected (false skips prove context overwhelms short signal):**
   Even a tight `~35`-char balanced local window + midpoint half-split failed to isolate 8–11 char
   same-script foreign phrases (`2/62` false skips in Chrome: `"اضغط هنا"`, `"اقرأ هنا"`; `4/62`
   in Firefox: `"اضغط هنا"`, `"اقرأ هنا"`, `"mehr dazu"`, `"اقرأ المزيد"`). Local context does
   not provide genuinely discriminating statistical evidence for short fragments in CLD2/CLD3.
3. **`inline-run-no-item-conflict` — Rejected (browser asymmetry & Firefox false skips):**
   Firefox CLD2 returns `[]` (no languages) on short foreign phrases, collapsing "no conflict"
   into unsafe context inheritance (`5/62` false skips in Firefox), while Chrome still rejected
   `"من قبلا"` (`0/5`).
4. **`inline-run-positive-item` — Rejected (insufficient validation value, noisy unreliable signal
   in Chrome, cost & dynamic complexity):**
   - Did not solve the motivating `"من قبلا"` regression in either browser (`0/5` in Chrome and
     Firefox).
   - Minimal independent validation improvement: only `+2` short-fragment skips in Firefox
     (`+0.8%` validation char reduction) and `+4` in Chrome (`+1.3%` validation char reduction).
   - Every Chrome gain depended on `isReliable: false` CLD3 guesses, which empirically misclassify
     short fragments into sibling/unrelated languages (`fa→ar`, `en→fy/sv/la`, `fr→st`, `uk→sr`),
     creating an unquantified real-world false-skip risk whenever an unreliable guess lands on
     `targetLanguage`.
   - Added `+37%` to `+53%` detector calls, `+36%` to `+41%` eval time, and live `getComputedStyle`
     layout queries (`16` across the benchmark suite).

### Dynamic Context Mutation Risks

Evaluated separately in live `PageTranslationBridge` + `PageTranslationScheduler` mutation
scenarios:
- **`p3-dyn-target-to-foreign-mutation`** (`"امروز صبح"` mutates via `characterData` to Arabic
  `"عرض المزيد الآن"` inside an unchanged Persian `<p>`): `inline-run-strict` produced a **FALSE
  SKIP** in Chrome (`inline-strict-match:p4c-split-match`).
- **`p3-dyn-block-prose-mutates-to-foreign`** (surrounding Persian prose mutates to English while
  `"من قبلا"` stays unchanged): context-dependent candidates (`inline-run-strict`,
  `inline-run-window-split`, and Firefox `inline-run-no-item-conflict`) flipped `"من قبلا"` from
  `skip` → `translate` when re-evaluated live. Because `PageTranslationBridge` tracks skipped
  nodes per node text (`skippedTextNodes`), an unchanged short node skipped due to a sibling's
  earlier text would remain stale-skipped after sibling mutation unless reverse
  sibling-dependency invalidation were also built and maintained.

### Future Investigation (Separate from Language Detection)

Protecting short inline fragments such as `"من قبلا"` split by `@blubank_com` cannot be solved
reliably by native browser language detection (`CLD2`/`CLD3`) with block or inline context.
Addressing it in the future belongs to a **separate DOM segmentation and inline translation
investigation** (e.g., translating inline prose as a single unit with placeholder-preserved
non-translatable inline tokens while preserving DOM node ownership, formatting, and restoration).

## Run

```bash
node scripts/dev/page-translation/same-language-benchmark/build.mjs
node scripts/dev/page-translation/same-language-benchmark/run-chrome.mjs chrome-run /tmp/opencode/pt-same-language-benchmark
node scripts/dev/page-translation/same-language-benchmark/run-firefox.mjs firefox-run /tmp/opencode/pt-same-language-benchmark
```

Unit tests:

```bash
pnpm test:run scripts/dev/page-translation/page-translation-same-language-benchmark.test.js
```
