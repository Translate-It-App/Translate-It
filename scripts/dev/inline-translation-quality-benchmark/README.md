# Inline Translation Quality Benchmark

An opt-in, development-only harness for observing how inline formatting affects translation inputs and for replaying captured provider outputs against benchmark-only DOM reconstruction policies. It is not imported by production code and makes no settings or browser-storage changes. The harness does not establish production guarantees or a quality ranking.

## Purpose and evidence boundaries

The live test invokes real provider classes and their production `_createChunks` and `_translateChunk` methods. This exercises request construction, provider response parsing, and provider validation, but it is a **direct provider chunk path**, not a complete extension end-to-end run. It bypasses `providerCoordinator`, the production queue/rate limiter, Page Translation Scheduler, extension messaging, and feature acceptance. It runs under jsdom; the Google V2 Chrome/Firefox client distinction is not independently exercised. It does not measure semantic quality unless separate human review is recorded.

### A–F input strategies

All strategies use the selected target paragraph and eligible source content. Protected `code` and `translate="no"` subtrees are excluded from ordinary translation content.

| ID | Input |
| --- | --- |
| **A** | One plain, complete eligible paragraph string. |
| **B** | Production Select Element V2 `collectTextNodes` extraction and provider batching. Normally the target paragraph is the extraction root; the labeled interference fixture intentionally includes surrounding navigation/sidebar/neighbor text. |
| **C** | Production `collectTextNodes` segmentation with the target paragraph itself as extraction root. B and C match on ordinary isolated paragraphs; the interference case isolates their batch-composition difference. |
| **D** | Minimal tag markup: preserves tag topology, strips attributes and hrefs, and replaces each protected text slot with an opaque boundary token. |
| **E** | Benchmark-only paired numbered open/close markers around inline elements; protected text slots are opaque tokens. |
| **F** | Benchmark-only paired placeholder markers around inline elements; protected text slots are opaque tokens. |

The experimental E/F markers are sent to the provider as part of benchmark input. They are not the production Select Element V3 request format. V3 sends units as `{ t, i, b, r, group, part }`; production reconstruction markers are injected locally after translated results arrive.

## Strict and flexible reconstruction

**R0** is the strict baseline implemented by `reconstruction.mjs`. For D/E/F it requires strict output validation against the original tag/text-slot structure (including marker validity and association), then reconstructs by writing only trusted existing text nodes. It does not parse provider HTML into the live DOM. It rejects ambiguous, stale, detached, unsupported, or unsafe mappings before mutation; eligible failures can fall back, but fallback is not counted as reconstruction success.

**R1** and **R2** are experimental replay-only policies in `flexible-reconstruction.mjs`; they do not change R0 classification:

- **R1 existing-text-node reconstruction** tolerates certain text-slot differences when inline element identity/order and marker association remain safe. It reuses existing text nodes only; insertion of additional nodes is forbidden.
- **R2 controlled text-node insertion** applies the same safety constraints while allowing additional marker-positioned text nodes in approved contexts. It rejects unsafe contexts (including protected boundaries and unsupported elements) and rolls back failed writes/insertions.

The replay checks retained element identity/attributes, protected content, and exact restoration after applying each candidate. R1/R2 outcomes are structural recovery evidence only, not proof that translated meaning or placement is correct.

### Structural versus semantic correctness

Structural correctness means the output can be mapped safely to the original formatting topology and applied/restored without changing protected content or element identity. Semantic correctness—fluency, meaning preservation, sentence continuity, terminology, and correct placement—is a separate human judgment. The benchmark's structural validators are not semantic evaluators; output similarity to A is not a quality score. Human review can use the scoring template at the end of this document.

### Failure classification

`failure-classification.mjs` separates provider/transport failures from output-structure observations and records rate-limit skips separately from attempted failures. Skipped rows remain in configured coverage, but are excluded from attempted-provider and failure denominators. Its categories include missing, modified, duplicate, or unknown markers; invalid nesting; reordered inline elements; missing leading/intermediate/trailing text slots; newly required slots; whitespace-only differences; punctuation relocation; protected-token corruption; ambiguous formatting associations; unsupported topology/parsing; provider/transport failure; and rate-limited skip. A structurally valid result is reported separately. Provider errors, unsupported language, rate limiting, and invalid provider responses are not semantic-quality failures.

## Protected content and safety

`code` and `translate="no"` text is not sent as translatable content. D/E/F preserve protected subtree topology while substituting opaque tokens for protected text slots; A/B/C exclude protected text. Reconstruction only restores an exact protected token to its original trusted text node. Token corruption, changed protected content, stale targets, or unsafe mappings are rejected without treating fallback as success. No provider output is inserted as HTML.

## Running

### Focused test files

Run the complete focused benchmark test set:

```sh
pnpm test:run \
  scripts/dev/page-translation/inline-translation-quality-benchmark.fixtures.test.js \
  scripts/dev/page-translation/inline-translation-quality-benchmark.reconstruction.test.js \
  scripts/dev/page-translation/inline-translation-quality-benchmark.live.test.js \
  scripts/dev/page-translation/inline-translation-quality-benchmark.flexible-reconstruction.test.js \
  scripts/dev/page-translation/inline-translation-quality-benchmark.flexible-replay.test.js \
  scripts/dev/page-translation/inline-translation-quality-benchmark.failure-classification.test.js \
  scripts/dev/page-translation/inline-translation-quality-benchmark.safety.test.js
```

The six original focused files cover fixtures, strict reconstruction, live/replay, flexible reconstruction, flexible replay, and failure classification. The added safety regression file covers replay-lane isolation and rate-limit reporting. The live request test is skipped unless `BENCH_LIVE=1`; each raw/saved-corpus replay is skipped unless its own opt-in variables are configured.

### Generate compatible raw input from a fresh checkout

No committed dataset or personal `/tmp` file is required. From a fresh checkout, first choose a destination you control outside the repository, then run the live benchmark with explicit fixture selection. This makes a raw report compatible with offline replay using the fixture corpus in that checkout:

```sh
mkdir -p "$HOME/inline-quality-artifacts"
BENCH_LIVE=1 \
BENCH_PROVIDERS=googlev2,googleclassic,yandex \
BENCH_PAIRS=en:fa \
BENCH_FIXTURES=readme-zero-pressure,readme-providers \
BENCH_STRATEGIES=A,B,C,D,E,F \
BENCH_REPEATS=1 \
BENCH_OUTPUT="$HOME/inline-quality-artifacts/raw.json" \
pnpm test:run scripts/dev/page-translation/inline-translation-quality-benchmark.live.test.js
```

The JSON raw report is written to `BENCH_OUTPUT`; a Markdown summary is written beside it with the `.md` suffix. `BENCH_OUTPUT` must end in `.json` (case-insensitive); extensionless paths are rejected before any provider request so the JSON and Markdown destinations cannot collide. An uppercase `.JSON` suffix is accepted and the Markdown sibling uses lowercase `.md`. To capture more fixtures/language pairs, select compatible fixtures and pairs explicitly. `BENCH_PAIRS` takes precedence over `BENCH_SOURCE`/`BENCH_TARGET`. Mixed-script fixtures require an `auto` source pair; the provider receives its actual AUTO code, not a synthetic `mixed` code.

### Offline strict R0 replay

This makes no provider requests. It regenerates each selected D/E/F input from the current fixture and excludes rows whose input no longer matches:

```sh
BENCH_REPLAY_FILE="$HOME/inline-quality-artifacts/raw.json" \
BENCH_REPLAY_OUTPUT="$HOME/inline-quality-artifacts/strict-replay.json" \
pnpm test:run scripts/dev/page-translation/inline-translation-quality-benchmark.live.test.js
```

### Flexible R1/R2 replay

The flexible replay test consumes a JSON artifact with a `runs` array (or the supported comparison wrapper), regenerates strategy inputs, excludes redundant and unsupported/mismatching records, and writes a compact report plus per-record rows:

```sh
INLINE_BENCHMARK_REPLAY_INPUT="$HOME/inline-quality-artifacts/raw.json" \
INLINE_BENCHMARK_REPLAY_OUTPUT="$HOME/inline-quality-artifacts/flexible-replay.json" \
pnpm test:run scripts/dev/page-translation/inline-translation-quality-benchmark.flexible-replay.test.js
```

For consolidated input, set `INLINE_BENCHMARK_REPLAY_COMPARISON` to its comparison JSON when needed. Flexible replay skips when no lane variables are set and errors with guidance when the required input/output pair is incomplete.

### Failure-classification replay

Failure classification is a separate offline lane and uses its own opt-in paths:

```sh
BENCH_CLASSIFICATION_REPLAY_FILE="$HOME/inline-quality-artifacts/raw.json" \
BENCH_CLASSIFICATION_REPLAY_COMPARISON="$HOME/inline-quality-artifacts/comparison.json" \
BENCH_CLASSIFICATION_REPLAY_OUTPUT="$HOME/inline-quality-artifacts/classified.json" \
pnpm test:run scripts/dev/page-translation/inline-translation-quality-benchmark.failure-classification.test.js
```

The input is the live raw report and the optional comparison file supplies redundant-run exclusions. When omitted, a comparison is inferred only for the supported `consolidated-runs.json` input name. The result is a JSON summary with category counts, examples, and classified records. This lane does not run when its variables are absent; partial configuration is an error. Replay lanes reject an output path that resolves to either source artifact, including an inferred comparison file.

### Environment variables

Live selection and output:

- `BENCH_LIVE=1` enables live requests.
- `BENCH_PROVIDERS` is a comma-separated list: `googlev2`, `googleclassic`, `yandex`.
- `BENCH_PAIRS` is a comma-separated list such as `en:fa`; takes precedence over `BENCH_SOURCE` and `BENCH_TARGET` (defaults `en` and `fa`).
- `BENCH_FIXTURES` is a comma-separated list of fixture IDs (default `readme-zero-pressure,readme-providers`).
- `BENCH_STRATEGIES` is a comma-separated subset of `A,B,C,D,E,F` (default all).
- `BENCH_REPEATS` is a positive integer (default `1`).
- `BENCH_DELAY_MS` is the pause between sequential requests (default `700` ms).
- `BENCH_TIMEOUT_MS` is the live test timeout (default `900000` ms).
- `BENCH_OUTPUT` is the raw JSON destination; default `/tmp/opencode/inline-translation-quality-benchmark.json`.

Offline and flexible replay:

- `BENCH_REPLAY_FILE` selects a raw report for strict offline replay; `BENCH_REPLAY_OUTPUT` selects its output (default is a `.replayed.json` sibling).
- `INLINE_BENCHMARK_REPLAY_INPUT` and `INLINE_BENCHMARK_REPLAY_OUTPUT` opt into flexible replay.
- `INLINE_BENCHMARK_REPLAY_COMPARISON` optionally selects a comparison artifact for flexible replay.
- `BENCH_CLASSIFICATION_REPLAY_FILE`, `BENCH_CLASSIFICATION_REPLAY_COMPARISON`, and `BENCH_CLASSIFICATION_REPLAY_OUTPUT` configure saved failure-classification replay independently from strict replay.

For each replay lane, unset variables mean that lane is skipped. Supplying only part of a lane's required configuration produces an actionable error. Output paths must be distinct from that lane's input and comparison evidence; choose separate output filenames when running lanes concurrently.

## Artifact formats

- **Live raw JSON:** report metadata (`schemaVersion`, versions, source commit/branch, environment, validity, summaries) plus `runs`. Each run records provider/language/strategy/fixture identity, exact input, output as an array of strings when captured, transport/provider/validation/reconstruction statuses, errors, and request/timing metrics. Provider request bodies may contain sent translation text; keep artifacts private and do not commit raw responses.
- **Live Markdown:** human-readable summary generated beside the raw JSON; not a replay input.
- **Strict replay JSON:** the raw report plus `replaySummary` and per-run `replayEvaluation` fields. The original live measurement summaries are not rewritten.
- **Flexible replay JSON:** `{ "report": ..., "rows": [...] }`; the report includes input/eligible counts, exclusions, aggregations, lost R0 successes, and recovered en:fa cases. Rows hold per-record R0/R1/R2 outcomes and output text.
- **Failure classification JSON:** configured `total`, `attempted` and `skipped` counts, category counts/examples, normalization metadata, and a `records` array; generated only when the classification test is explicitly given replay input.

## Rate limits and operational behavior

The live loop is sequential and pauses `BENCH_DELAY_MS` after each attempted run, including error paths; default is 700 ms. This direct provider path does not use the production queue/rate limiter. On a confirmed HTTP 429, it stops further requests to that provider and records the remaining selected matrix entries as `skipped-rate-limited`; other selected providers continue. Skipped entries are not provider attempts or translation/reconstruction failures, but they remain in expected-matrix accounting and make the report incomplete. The benchmark does not automatically retry or bypass a provider restriction. Do not remove the pause or parallelize without checking provider policy. Large selections can take substantial time; outputs can contain provider request bodies and translations.

## Historical benchmark findings (saved replay evidence)

The original saved flexible replay artifact `/tmp/opencode/inline-quality-extended/flexible-replay.json` recorded **946 raw records**, excluded **15 redundant records**, and had **511 eligible D/E/F responses**. Its historical structural reconstruction counts were **R0: 359**, **R1: 421**, and **R2: 428**. These measurements predate the ambiguity correction below and must not be treated as corrected R0 results.

### Corrected replay of the saved corpus

The same saved input was replayed offline after the benchmark fixes, writing new `pr564-corrected-*.json` artifacts beside the original. The original `consolidated-runs.json` and `consolidated-comparison.json` evidence files were preserved. Corrected flexible replay retains **946 raw records**, **15 redundant exclusions**, and **511 eligible responses**; reconstruction counts are **R0: 352**, **R1: 421**, and **R2: 428**. The seven-case R0 decrease is exactly the previously credited repeated-tag-ambiguous D cases (four `readme-zero-pressure`, one `repeated-ambiguous-phrase`, and two `multiple-links`). R1/R2 counts are unchanged and continue rejecting those ambiguous associations.

Corrected strict R0 replay has **558 configured D/E/F rows**, **514 eligible**, and **44 excluded**. It classifies **358 structurally valid** and **156 invalid** (previously 371/143); strict reconstruction succeeds with exact restoration in **355/358 attempts** (previously 362/371). The 13 newly invalidated rows are D responses carrying repeated-tag association ambiguity; seven had previously received R0 success credit, while six were already reconstruction rejections.

Corrected failure classification reports **358 structurally valid**, **94 ambiguous-formatting-association**, and **13 unsupported-parsing** rows. The prior saved classification reported 371, 81, and 26 respectively. Nested global identity mapping removes 13 false unsupported-parsing classifications; the ambiguity correction accounts for the corresponding 13 additional ambiguity classifications. Local slot diagnostics now report **7 missing-trailing** and **9 newly-required** slots (previously 6 and 8).

Marker survival now uses canonical marker statuses. Across the saved raw corpus, **181/221** evaluated marker responses survived. Grouped by provider and strategy across the captured language pairs: Google V2 E **64/64**, F **55/63**; Google Classic E **19/19**, F **17/19**; Yandex E **16/28**, F **10/28**. Not-applicable and not-evaluated rows are excluded from these denominators.

These are corrected structural replay measurements, not production guarantees or generalized rates. Semantic quality was **not comprehensively evaluated**.

## Known limitations

- The corpus is finite and selected; findings may not generalize across languages, providers, scripts, markup, or real pages.
- Direct provider calls bypass the full production Page Translation lifecycle, queue/rate limiter, feature acceptance, and browser-specific execution paths.
- Strict and flexible replay assess structural mapping, safety, and restoration, not comprehensive semantic quality. Human scoring is required.
- R1/R2 are experimental benchmark policies, not production behavior or recommendations. Structural recovery does not verify meaning or semantic placement.
- Dynamic-mutation fixture metadata exists, but a live browser mutation-during-request probe is not implemented.
- The D strategy cannot always disambiguate repeated identical tag structures; ambiguity is rejected rather than guessed.
- Event listeners are not cloned/rebound; retained element identity is the only positive listener-preservation proxy in these checks.
- Provider behavior, rate limits, endpoint changes, and captured response availability can affect live runs. Keep raw artifacts local and avoid committing provider responses or generated reports.

Human review template (blind strategy/provider during scoring):

| Case ID | Fluency (1–5) | Meaning preservation (1–5) | Sentence continuity (1–5) | Terminology / anchors | Formatted phrase translated? | Semantic placement correct? | Untranslated content | Added / omitted meaning | Notes |
| --- | ---: | ---: | ---: | --- | --- | --- | --- | --- | --- |

Scores are human judgments, not model-generated or automatic semantic scores. Do not treat output similarity to A as a quality score.

## Blinded Human Evaluation Tool

For structured, offline, blinded pairwise review of matched `Baseline` and `Candidate` outputs (with independent criteria, explicit denominators, canonical dataset identity, portable progress export/import, and JSON/CSV reports), see [human-evaluation/README.md](human-evaluation/README.md).
