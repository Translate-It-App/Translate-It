# Language Detection Benchmark

Build the manual benchmark extensions with:

```sh
pnpm benchmark:language-detection
```

Load one generated extension in the browser being measured:

- Chrome: `chrome://extensions` → Developer mode → **Load unpacked** → `dist/dev/language-detection-benchmark/chrome`.
- Firefox: `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → `dist/dev/language-detection-benchmark/firefox/manifest.json`.

Open the toolbar popup or **Open full tab**. **Run complete dataset** compares every fixed sample; custom text and an optional expected language are available separately. **Export JSON** downloads the last run; **Copy JSON** copies it where clipboard permission allows.

The benchmark bundles the current production `LanguageDetectionService` and also calls the browser's native `browser.i18n.detectLanguage` API directly on the same input. It records wall-clock latency for both calls, the service's raw/canonical language, confidence, reliability, percentage, provenance, mixed-language status, and trusted-source status. Native output includes its raw/canonical language, reliability, percentage, mixed-language status, and API errors. No provider requests or mocks are used. The service has no session-cache clearing API; each call is measured directly as implemented and the benchmark makes no cache-state claim.

Accuracy only uses records with an expected language, excluding `accuracyScope: "out-of-map"`. Ambiguous, mixed-language, and non-linguistic samples are not scored. Mixed-language status and trusted-source status are separately reported detector properties; neither means a Bilingual direction is correct. This benchmark measures language detection only.

The original dataset is preserved at **386 records**, with scored coverage for its original **72 language codes**: 359 strict-scored samples, 26 ambiguous/special samples, and one historical out-of-map Kurdish regression. The current production detector map now has 73 codes, so the export reports `ku` as a current dataset gap; the legacy Kurdish sample remains explicitly unscored rather than silently changing the original dataset. Seven detector-focused samples from the Bilingual investigation corpus are added separately: five labeled technical/mixed-script controls and two mixed-language holdouts excluded from accuracy. Their historical Bilingual direction outcomes are intentionally not used as detection labels. Total: **393 records**. The samples are a small evidence corpus, not proof of general language competence; independently review labels before drawing conclusions.

The source audit found that incidental foreign terms can suppress reversal, but the tested masking and segment-agreement policies also caused holdout regressions; provider source metadata was not sufficient evidence for a retry. Those findings argue against automatic reversal heuristics, but are not part of this benchmark's accuracy scores. The retained additions are language-detection inputs only.

The supported-language set is derived from `LANGUAGE_NAME_TO_CODE_MAP` and `getCanonicalCode`, not provider-specific coverage. Aliases collapse to canonical codes; `zh-cn`/`zh-tw` and `tl`/`fil` remain distinct, with either `tl` or `fil` accepted for overlapping samples. Gold labels are captured per sample, so the corpus can retain limited code-switch and ambiguity cases without treating detector output as ground truth.

JSON contains browser/extension metadata, effective detection preferences, dataset coverage, per-row detector outputs and timings, summaries, and source revision metadata. `source.revision` is the Git `HEAD` used to build the bundle; `source.sourceHash` fingerprints the listed production detector/config source files; and `source.dirtySourceFiles` lists those files if modified at build time (`productionSourceClean` is false). Retain the JSON with conclusions so the implementation revision and browser runtime can be reproduced.

Chrome and Firefox have separate manifests. Use the built extension rather than a local server so browser extension APIs are available. Native detector results can vary by browser and version; neither browser run substitutes for the other. The UI/API has not been verified on every supported browser version.

Focused test:

```sh
pnpm test:run scripts/dev/language-detection-benchmark.test.js
```
