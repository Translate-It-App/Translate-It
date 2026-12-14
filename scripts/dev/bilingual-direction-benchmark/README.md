# Bilingual Direction Benchmark (experimental)

Development-only benchmark; it does not alter production behavior. It measures the production `LanguageDetectionService`, `LanguageSwappingService`, and structured source resolver in real Chrome and Firefox extension contexts and compares isolated recovery policies. It never executes a translation provider request.

Dataset `4.1.0` is frozen as a versioned corpus; this does not mean its synthetic labels or linguistic naturalness received fluent-speaker review. It replaces v4's fixed incidental-note suffix and fragment insertion with complete sentence literals in `authored-scenarios.mjs`; the builder derives metadata from those texts and does not insert terms, wrap phrases, or pad sentences. Deliberately related positive/negative comparisons stay together in one split; held-out topic families are separate from development families. It covers dedicated mixed-script and same-script multilingual direction cases separately from the monolingual baseline-preservation suite. REVERSE means incidental foreign content with a clear target-language main text; FORWARD means meaningful non-target content makes reversal unsafe; AMBIGUOUS means direction cannot reasonably be established. Labels are synthetic hypotheses, not observed detector/candidate outcomes, and both label validity and fluency need fluent-speaker review. Synthetic authored sentences cannot represent natural language prevalence or variation, and metadata/labels may still contain author error. Historical detector regressions, the exact Persian reproduction, API examples, and synthetic CPU controls remain regression controls, never held-out samples. The original seven detector regression samples retain their text and detector expectation, including null expectations. The 102 held-out rows (51 pairs) are absent from available saved reports for current v4.0 and historical v2.0/v3.0 Chrome and Firefox under exact or NFKC/case/punctuation-normalized text comparison; IDs overlap older reports, but content does not. This only records absence from those saved reports, not independently proven freshness: benchmark source files have no Git history, external or unretained exposure cannot be excluded, and the conversation record shows no candidate evaluation or report generation against this draft before this request.

The report's primary comparison is incremental: it first records the production decision, preserves any production reversal, and considers recovery only for eligible interactive AUTO requests that remained FORWARD with mixed-language evidence. A strict reliable-primary policy is compared with an unreliable-primary policy requiring corroborating evidence. Per-policy secondary/segment detector costs are estimated attributions from shared, actually measured browser evidence; the report separately records the runner's actual detector calls and timings.

Build both extension bundles:

```sh
pnpm benchmark:bilingual-direction
```

The simplest manual path is to load the generated unpacked extension from `dist/dev/bilingual-direction-benchmark/chrome` in Chrome or load `dist/dev/bilingual-direction-benchmark/firefox/manifest.json` as a temporary add-on in Firefox. Open its popup or `harness.html` extension tab, select **Run benchmark**, then **Download JSON report**.

For a reproducible local run with automatic report capture, keep each `web-ext run` process open in one terminal and execute its capture command in another. Use isolated temporary browser profiles; Firefox's system-access flag is needed so its local WebDriver BiDi session can inspect the temporary add-on URL.

```sh
# Chrome (change the binary path if needed; --no-sandbox is only for sandboxed/root environments)
pnpm exec web-ext run --target chromium --chromium-binary /opt/google/chrome/chrome \
  --source-dir dist/dev/bilingual-direction-benchmark/chrome --no-reload --no-input \
  --start-url=chrome-extension://ablemkoafbhbfcfjaapnopahkknaodog/harness.html \
  --args=--no-sandbox --args=--remote-debugging-port=9234
node scripts/dev/bilingual-direction-benchmark/capture-report.mjs chrome 9234

# Firefox
MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1 pnpm exec web-ext run --target firefox-desktop \
  --firefox-binary /usr/bin/firefox --source-dir dist/dev/bilingual-direction-benchmark/firefox \
  --no-reload --no-input --args=--headless --args=--remote-debugging-port=9235 \
  --args=--remote-allow-hosts=localhost
node scripts/dev/bilingual-direction-benchmark/capture-firefox-report.mjs 9235
```

Each browser must run the exact same frozen versioned corpus and candidate configuration independently; do not combine browser results. Capture writes `chrome.json` or `firefox.json` under `dist/dev/bilingual-direction-benchmark/reports/`. The available current v4.0 Chrome/Firefox reports must be archived before new capture paths overwrite them; keep older versioned reports separately, and never treat a previously inspected held-out split as fresh validation.

The report separates `development`, new `heldout`, `baseline-preservation`, `regression-control`, and `policy-control` rows. Held-out data must not guide candidate tuning. Ambiguous expectations do not enter definitive accuracy; ambiguous reversals and every recovery gate are counted separately, including total incorrect reversals and the subset newly introduced relative to production. Candidate decisions are experimental proposals only. An observed zero-regression result is not proof of safety.

The exact issue #483 Persian reproduction and synthetic CPU examples are regression controls, not unseen held-out samples. The original 75-case corpus/results were not located in the repository or `/tmp/opencode`; retained detector-focused examples remain separate controls and are not substitutes for that corpus. Scenarios authored for this benchmark are synthetic and independently direction-labeled; language quality and direction intent require fluent-speaker review before treating scores as population estimates.

Each report includes deterministic SHA-256 fingerprints computed at build time: `dataset` hashes canonical JSON of `datasetVersion`, `datasetMetadata`, all effective `dataset` rows (including labels, splits, settings, and controls), and both authored fixture definitions; `candidateConfiguration` hashes canonical JSON of all regular and incremental candidate configs; `candidateImplementation` hashes canonical JSON containing the UTF-8 contents of `candidates.mjs` and `page.js`. Canonical JSON sorts object keys recursively and preserves array order. Fingerprints identify the build inputs, not the benchmark result or held-out freshness; the report itself is not hashed.

Raw browser output includes user-agent/platform/version, automation protocol, Git revision and source fingerprint, effective preferences, native detection distributions and per-sample decisions/timings. Candidate latency/call totals project only the evidence that each policy would consume; the harness shares captured secondary/segment measurements across candidates, so those totals are not the benchmark runner's aggregate work. Reports contain sample text so do not add private/user content. Keep generated bundles and JSON reports under `dist/dev/bilingual-direction-benchmark/`; do not include them in production packages.

Focused tests:

```sh
pnpm test:run scripts/dev/bilingual-direction-benchmark
```

These runs use the installed browsers and their native extension APIs; Node simulation is not browser evidence. Keep raw report files unedited and do not enable Firefox Remote Agent system access in a shared or untrusted browser profile.
