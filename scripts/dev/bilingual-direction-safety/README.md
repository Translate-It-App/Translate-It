# Dominant-language safety corpus 1.0.0

This is the frozen Phase 2A safety dataset used by the Phase 2B browser benchmark.
The versioned effective dataset fingerprint is checked by `freeze.mjs`; changing
any effective row without updating the approved fingerprint causes the build and
focused tests to fail. Do not edit its texts, labels, or splits as part of
benchmark analysis.

## Policies and execution

The extension-context runner evaluates exactly:

- Production direction baseline.
- `target-script-0.75` (replacement candidate).
- `recovery-no-foreign-spans` (incremental candidate preserving baseline
  reversals).

The runner passes only text and decision-relevant settings to the browser;
scenario IDs, labels, dominant-language judgments, categories, and rationale
are joined to the captured decisions offline. It uses production detection and
direction services with the browser's native `browser.i18n.detectLanguage`.
Detection evidence is shared where appropriate, while the replacement and
incremental policy semantics remain distinct. No translation-provider request
is made.

From the extension root, run the focused checks and build:

```sh
pnpm test:run scripts/dev/bilingual-direction-safety.test.js scripts/dev/bilingual-direction-safety-analysis.test.js
node scripts/dev/bilingual-direction-safety/build.mjs
```

Launch each browser against its corresponding build in an isolated development
profile. `web-ext run` creates a temporary profile; use separate ports and do
not run the two captures concurrently:

```sh
pnpm exec web-ext run --target chromium \
  --chromium-binary /opt/google/chrome/chrome \
  --source-dir dist/dev/bilingual-direction-safety/chrome \
  --no-reload --no-input \
  --start-url=chrome-extension://ablemkoafbhbfcfjaapnopahkknaodog/harness.html \
  --args=--remote-debugging-port=9234
node scripts/dev/bilingual-direction-safety/capture.mjs chrome 9234

MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1 pnpm exec web-ext run --target firefox-desktop \
  --firefox-binary /usr/bin/firefox \
  --source-dir dist/dev/bilingual-direction-safety/firefox \
  --no-reload --no-input \
  --args=--headless --args=--remote-debugging-port=9236 \
  --args=--remote-allow-hosts=localhost
MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1 node scripts/dev/bilingual-direction-safety/capture.mjs firefox 9236

node scripts/dev/bilingual-direction-safety/report.mjs
```

The build prints the Git revision and fingerprints for the effective dataset,
candidate configuration and implementation, runner, and relevant production
detection/direction sources. The reporting step validates each capture's
fingerprints, policy set, row order and input projection, browser identity, and
extension/native-detection context before scoring it.

## Outputs

Builds are written to `dist/dev/bilingual-direction-safety/{chrome,firefox}/`.
Captures and offline reports are written to
`dist/dev/bilingual-direction-safety/reports/`:

- `chrome.json`, `firefox.json`: raw extension-context evidence, decisions and
  timings.
- `chrome-analysis.{md,json}`, `firefox-analysis.{md,json}`: per-browser scores,
  split and scenario breakdowns, eligibility funnels, error cases, provenance
  and performance.
- `cross-phase.json`: separate Phase 1 and Phase 2B results; their datasets and
  denominators are not pooled.

## Dataset interpretation

The corpus has 284 rows: 163 development, 113 held-out, and eight supplied
regression controls. The controls are reported separately and are not fresh
validation. Ambiguous labels are excluded from definitive accuracy, precision
and recall. Read complete inputs and judge the dominant language from their
grammatical and narrative structure and relative contribution. A meaningful
foreign word, quotation or complete sentence does not by itself determine or
block reversal; script compatibility is not language identity.

The five fixture modules contain authored complete strings. Tuples hold a
stable slug, requested target, assessed dominant language (`?` if unresolved),
explicit F/A/R judgment, language combination, category, text and rationale.
The optional final tuple field supplies a second target and judgment for the
same text. Topic families are isolated by split; `relatedGroup` binds
directional variants. All rows use interactive AUTO with Bilingual enabled.

## Limitations

These are synthetic judgments, not representative traffic or a
fluent-speaker-certified corpus; the held-out split does not guarantee
independent prior exposure. Native browser detection and its timing can vary by
browser version and environment. The harness exercises detection and direction
policy in an extension page but does not send text to a provider or measure
translation quality. Structural share and eligibility funnels describe this
corpus only. A zero-error subset is not proof of safety, and benchmark results
do not authorize production changes or threshold tuning.
