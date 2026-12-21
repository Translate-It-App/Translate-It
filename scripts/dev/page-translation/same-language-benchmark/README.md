# Page Translation Same-Language Benchmark

Pre-implementation empirical benchmark for **Phase 2: Page Translation Same-Language Protection**.

Exercises the real production pipeline inside Chrome and Firefox extension pages:
- `PageTranslationBridge` DOM discovery + `domtranslator` `NodesTranslator` segmentation
- `PageTranslationHelper.shouldTranslate()` filtering
- `browser.i18n.detectLanguage()` (Chrome CLD3 / Firefox CLD2)
- `OperationSourceLanguageResolver` independent per-batch AUTO verification (PR #553)

No live translation provider calls are made. Live provider distortion measurements
(e.g., Google rewriting `"من قبلا"` → `"قبلا این کار را می کردم"`) are kept strictly
separate from deterministic benchmark results.

## Fixtures & Provenance

Ground-truth labels (`data-expect="skip|translate|ignore"`) are authored manually
and independently of detector predictions.

- `fa-tweet-reported-snippet` / `fa-tweet-multiline-variant`: contain the exact
  reported Persian fragment `"من قبلا"`. Because the full verbatim off-repo X post
  is not stored in git history or GitHub issues, the surrounding Persian clauses,
  inline `@mention`, `#hashtag`, and URL are reconstructed X-style DOM context.
- Short inline fragments across `en`, `fr`, `ja`, `ko`
- Multilingual feed & short foreign phrase embedded inside a target-language block
- Mixed-language same-script sentences (including Issue #485) & cross-script (Issue #486)
- Shared-script sibling languages (`ar`/`ur`/`ps`/`ckb` vs `fa`, `pt`/`ca` vs `es`,
  `uk`/`bg` vs `ru`, `ms` vs `id`)
- Regional variants (`zh-cn` vs `zh-tw`, `pt` vs `pt-br`)
- Block-exclusion guards (`translate="no"`, standalone mentions/hashtags/URLs)

## Policies Compared

1. `none` — Current `main` baseline (no same-language skip).
2. `item-trusted-only` — Item-only `isReliable` + script-compatible match.
3. `item-p4c` — Conservative item-only (`>=20 letters & >=3 words` / dense `>=8`, purity `>=95%`, BCP-47 subtag guard).
4. `item-p4c-split` — `item-p4c` + midpoint clause/whitespace half-split agreement.
5. `block-corroborated` — `item-p4c-split` + bounded block-context corroboration for short items (excludes `translate="no"`, `.notranslate`, `code`/`pre`, mentions, hashtags, URLs; fails open on reliable foreign short-item evidence or mixed/unreliable block).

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
