# Inline Translation Quality Benchmark

An opt-in, development-only harness for comparing inline-formatting inputs against plain and production-extraction baselines. It is not imported by production code and makes no settings/storage changes. Output files default to `/tmp/opencode`.

## Reproduce

Deterministic offline tests:

```sh
pnpm test:run \
  scripts/dev/page-translation/inline-translation-quality-benchmark.fixtures.test.js \
  scripts/dev/page-translation/inline-translation-quality-benchmark.reconstruction.test.js \
  scripts/dev/page-translation/inline-translation-quality-benchmark.live.test.js
```

Opt-in live request/parser benchmark:

```sh
BENCH_LIVE=1 \
BENCH_PROVIDERS=googlev2,googleclassic,yandex \
BENCH_PAIRS=en:fa \
BENCH_FIXTURES=readme-zero-pressure \
BENCH_STRATEGIES=A,B,C,D,E,F \
BENCH_REPEATS=1 \
BENCH_OUTPUT=/tmp/opencode/inline-quality-en-fa.json \
pnpm test:run scripts/dev/page-translation/inline-translation-quality-benchmark.live.test.js
```

The live runner calls the actual provider classes and their production `_createChunks` plus `_translateChunk` methods, so it uses real request construction, provider response parsing, and provider validation. It is a **direct provider chunk path**, not a complete extension end-to-end run: it bypasses `providerCoordinator`, production queue/rate limiter, Page Translation Scheduler, extension messaging, and feature acceptance. Requests are sequential with a configurable pause (`BENCH_DELAY_MS`, default 700 ms). Do not remove the pause or fan out requests without first checking provider policy. The runner uses default provider endpoint getters and does not write browser storage.

Selection:

```sh
BENCH_PROVIDERS=googlev2,googleclassic,yandex
BENCH_PAIRS=en:fa
BENCH_FIXTURES=readme-zero-pressure,readme-providers
BENCH_STRATEGIES=A,B,C,D,E,F
BENCH_REPEATS=2
```

`BENCH_PAIRS` takes precedence over `BENCH_SOURCE`/`BENCH_TARGET`. Select `fa:en` with `BENCH_FIXTURES=persian-source-inline,persian-source-plain`; incompatible fixture/pair combinations fail before requests. Mixed-script fixtures have no single `sourceLanguage` and are only eligible with an `auto` pair; the provider receives the real AUTO code, never a synthetic `mixed` language code. A provider error, unsupported language, rate limit or invalid provider output remains in JSON and is not classified as a semantic-quality failure. `BENCH_OUTPUT` writes JSON and a sibling Markdown file. The report remains `incomplete` when any expected run is missing or errors; a completed provider response with malformed structure is separately counted as structural failure.

## Strategies and evidence boundary

- **A** one plain complete eligible paragraph unit (protected `code` and `translate="no"` subtrees are excluded).
- **B** actual Select Element V2 text-node extraction (`collectTextNodes`) with provider batching. The selected target element is the extraction root except in the explicitly labeled interference fixture, where unrelated navigation/sidebar/neighbor text is intentionally included.
- **C** production `collectTextNodes` segmentation with the target paragraph itself as extraction root. On ordinary isolated paragraphs B and C correctly match; on the interference fixture B exposes batch-composition effects and C excludes unrelated nodes. A remains one paragraph unit.
- **D** minimal tag markup, stripping all attributes and hrefs.
- **E** benchmark-only paired numbered markers.
- **F** benchmark-only paired placeholders (see strategy module).

All strategies derive from the same explicitly selected target paragraph and eligible source content. Fixtures declare `targetSelector`, `sourceLanguage` (null when multilingual), and `languageClass` (`monolingual` or `mixed`). Explicit single-language pairs reject mixed fixtures; AUTO uses the provider's real AUTO source code and can include either class. D/E/F keep protected subtree topology but replace each protected text node with an opaque boundary token; protected text is not sent. A/B/C exclude protected text.

This provider-path lane does **not** run PageTranslationBridge/Scheduler or Chrome/Firefox extension sessions; `jsdom` is reported as its browser environment. Google V2’s actual Chrome/Firefox client distinction is therefore not independently exercised here. These are explicit missing coverage, not inferred results. The provider test uses production classes but direct chunk methods to keep the harness isolated from account/profile state.

### Separate production Page Translation baseline

Use the existing [`e2e-benchmark`](../page-translation/e2e-benchmark/README.md) for an actual Page Translation Bridge → Scheduler → background/provider pipeline baseline:

```sh
BENCH_LANE=provider BENCH_PROVIDER=googlev2 BENCH_OPTIMIZATION_LEVEL=3 \
BENCH_SCENARIOS=scroll-through BENCH_SCROLL_SCHEDULING=fluid \
BENCH_SAMPLES=3 BENCH_WARMUPS=1 \
BENCH_OUTPUT=/tmp/opencode/inline-quality-page-production-baseline.json \
pnpm exec node scripts/dev/page-translation/e2e-benchmark/run.mjs
```

This is a separate production-path baseline with the existing fixed synthetic CDP provider responses and E2E fixture, not an A–F comparison, not a live-provider semantic test, and not the README/Persian fixture corpus. Do not combine its results with the direct-provider report. Adapting the strict E2E fixture/validators to arbitrary inline-quality fixtures remains unimplemented; the existing E2E path is retained unchanged.

## Production V3 correction

Select Element V3 groups eligible units and sends each unit as `{ t, i, b, r, group, part }` to the structured translation pipeline for AI providers (`DomTranslatorAdapter.js`, V3 payload preparation). AI prompt preparation serializes `group` and `part` metadata (`AIConversationHelper.js`). `BlockGroupReconstructor.injectMarkers()` is called **after** the translated unit results are collected, immediately before local application. Those reconstruction markers are not the provider request format. The reconstructor checks exact count, IDs and monotonic order and applies transactionally; it does not accept arbitrary reordered spans (`DomTranslatorAdapter.js`, `BlockGroupReconstructor.js`). The experimental E/F markers in this benchmark are different: they are deliberately part of the provider input and their behavior is measured separately.

## Reconstruction and evaluation

`reconstruction.mjs` is benchmark-only and is shared by live, offline, and replay validation. D checks output tag topology against the original element/text-slot tree. E/F report marker survival from independent opening/closing edge counts and separately validate marker nesting/association against the original topology. Reconstruction requires connected original DOM references and an unambiguous complete text-slot mapping; it writes only trusted existing text nodes, never parses provider HTML, and rejects unsupported mappings before mutation. Non-whitespace source slots may not become whitespace-only. Successful D/E/F runs are restored and checked against the exact original HTML. Invalid/stale/ambiguous cases remain fallback-eligible, but fallback is not counted as reconstruction success. A provider can alter an opaque token (observed with Google V2 D on `protected-brand`); that is a benchmark structural rejection, not a provider transport failure. Successful structural reconstruction is not semantic correctness.

Replay existing raw provider responses without requests:

```sh
BENCH_REPLAY_FILE=/tmp/opencode/inline-quality-final-en-fa.json \
BENCH_REPLAY_OUTPUT=/tmp/opencode/inline-quality-final-en-fa.replayed.json \
pnpm test:run scripts/dev/page-translation/inline-translation-quality-benchmark.live.test.js
```

Replay rows are excluded before validation if their regenerated strategy input differs. Marker survival is reported independently from structural validity; rejected reconstruction has `not-attempted` restoration and a separate unchanged-DOM result.

The offline negatives cover missing and duplicate markers, unknown/modified syntax, reordering, nesting, empty content, unexpected HTML, truncation, stale/detached targets, and cancellation before application. The test checks unchanged DOM after rejection. Event listeners are not cloned/rebound; retained element identity is the only positive proxy for listener preservation. Dynamic mutation fixture metadata exists, but a live mutation-during-request browser probe remains unimplemented.

Human review template (copy one row per blinded output; hide strategy/provider until scoring):

| Case ID | Fluency (1–5) | Meaning preservation (1–5) | Sentence continuity (1–5) | Terminology / anchors | Formatted phrase translated? | Semantic placement correct? | Untranslated content | Added / omitted meaning | Notes |
| --- | ---: | ---: | ---: | --- | --- | --- | --- | --- | --- |

Scores are human judgments, not model-generated or automatic semantic scores. Do not treat output similarity to A as a quality score.

## Existing infrastructure and limitations

This follows the repository’s dev-only benchmark and artifact conventions (`scripts/dev/page-translation/production-benchmark`, `same-language-benchmark`, and `e2e-benchmark`). No dependency, production bundle, runtime code, configuration, or persistent setting is changed.

Initial live reports establish provider response and payload observations only. They do not establish quality rankings, expected behavior across languages, cross-browser differences, whole-page outcomes, or safe production reconstruction. For Page Translation, first add a separate production Bridge/Scheduler capture path; for browser-specific provider behavior, run isolated Chrome and Firefox builds. Expand the corpus to all marked dynamic, mixed-language, limit-boundary, navigation and DOM-identity cases before rollout decisions.
