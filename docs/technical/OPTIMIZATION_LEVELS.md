# Unified Optimization Levels & Rate Limiting

## Overview

The **Optimization Levels** system is a centralized governance layer that balances **Speed (UX)** and **Cost/Stability (Resources)** across all translation providers. It introduces a 5-level scale that dynamically adjusts rate limits, concurrency, and batching strategies based on user preference.

**Architecture Status**: Production Ready (2026)
**Core Goal**: Maximize token efficiency for AI and IP stability for traditional providers.

---

## The Philosophy: Speed vs. Cost

The system operates on an **Inverted Scaling** principle:

1.  **Level 1 (Economy / Stability)**:
    *   **Goal**: Lowest cost and highest stability.
    *   **Strategy**: "Few requests, huge payloads."
    *   **Benefit**: Minimizes AI System Prompt overhead and reduces network request frequency for traditional APIs.
2.  **Level 3 (Balanced)**:
    *   **Goal**: The standard reliable experience (Default).
3.  **Level 5 (Turbo)**:
    *   **Goal**: Highest configured aggressiveness and fastest possible UI response.
    *   **Strategy**: "Many requests, tiny payloads, high concurrency."
    *   **Benefit**: Can enable streaming-like UI updates where text appears in chunks faster, subject to provider/backend capacity.

### Optimization Level Semantics

Optimization Levels are ordered aggressiveness preferences mapped onto each
provider's safe, discrete runtime capabilities. They are not five guaranteed
unique execution states.

- Providers may map adjacent levels to the same effective runtime state.
- Such collisions are valid and are not configuration errors.
- Higher levels must remain monotonic: they must never be less aggressive than lower levels.
- Level 3 is the Balanced/default provider baseline.
- Level 5 represents the highest configured aggressiveness; provider-specific performance is not necessarily benchmark-validated.

#### Base-2 Provider Collision

Base-2 AI providers use this concurrency curve:

| Provider family | L1 | L2 | L3 | L4 | L5 |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Base-2 AI providers | 1 | 2 | 2 | 3 | 4 |
| WebAI | 1 | 2 | 4 | 5 | 6 |
| OpenAI | 1 | 2 | 3 | 3 | 4 |
| OpenRouter | 1 | 2 | 3 | 3 | 4 |
| Requesty | 1 | 2 | 3 | 3 | 4 |
| AI API (aiapi.network) | 1 | 2 | 3 | 3 | 4 |
| Custom | 1 | 2 | 3 | 3 | 4 |
| DeepSeek | 1 | 2 | 3 | 3 | 4 |
| Gemini | 1 | 2 | 3 | 5 | 6 |

Other base-2 AI providers intentionally share concurrency `2` at Levels 2
and 3. OpenAI, Custom, and DeepSeek use benchmark-selected curves. OpenRouter,
Requesty, and AI API use the same curve for consistency, not as a benchmark-validated
performance optimization; no direct live benchmark is available for these
providers. Custom's isolated Page Translation
medians were 12.60s, 9.07s, and 8.34s at concurrency 2, 3, and 4 respectively;
Level 3 therefore uses 3 as the measured balance between completion time and
provider load. DeepSeek's 600-target Level 3 comparison is documented with the
manual benchmark fixture; its result is directional, not a latency guarantee.

WebAI's Level 3 concurrency of 4 is benchmark-selected. On the 120-target
`gemini-auto` comparison, C4's median completion was 16.11s versus 26.41s at
C2 and 23.65s at C3 (about 39% and 32% faster respectively). See the
[benchmark record](benchmarks/webai-concurrency-gemini-auto.md) for conditions,
first-visible medians, HAR verification, and limitations. WebAI Levels 4 and
5 use concurrency 5 and 6 as policy choices; they were not tested and are not
benchmark-validated.

#### Microsoft Edge

Microsoft Edge uses the concurrency curve `[2, 3, 6, 8, 10]` at Levels 1–5.
At Level 3, Page uses three workers under the existing provider-shared physical
capacity; Page and Subtitle requests share the same six-request limiter. The
600-designated-target benchmark selected C6 as the balance: median first
visible was 0.465s and completion was 3.028s, 27.7% faster to completion than
C5. C8 completed sooner (2.660s) but had slower first-visible time (0.671s)
and one additional worker. See the [Edge benchmark record](benchmarks/microsoft-edge-concurrency-2026-11-24.md)
for workload details, HAR evidence, and sample-size limitations.

#### Yandex Translate

Yandex uses the shared `[1, 2, 6, 7, 8]` concurrency curve. At Level 3, its
Page worker cap is three and Page and Subtitle share the same provider-global
six-request physical limiter. The Yandex benchmark selected C6: median
completion improved 42.9% over C4, while C8's 2.451s median completion was
effectively unchanged from C6's 2.452s. See the
[Yandex benchmark record](benchmarks/yandex-translate-concurrency-2026-11-24.md)
for conditions, HAR verification, the mislabeled C4 export, backend variability,
and sample-size limitations. Level 4 C7 remains an unvalidated policy choice.

#### Google Translate

Google Classic (`GoogleTranslate`) and Google Translate V2
(`GoogleTranslateV2`) share the concurrency curve `[1, 2, 6, 7, 8]`. At Level
3, the Page worker cap is three under each provider's own shared physical
limiter. The C6 Level 3 choice is benchmark-selected for Google V2: the
600-target comparison reduced median completion time by 19.1% versus C4. See
the [Google V2 benchmark record](benchmarks/google-translate-v2-concurrency-2026-11-24.md)
for conditions and HAR verification. Google Classic uses the same curve for
consistency; this benchmark is not evidence of its performance. Level 4 C7
remains an unvalidated policy choice.

OpenAI's Level 3 curve is informed by the reported `gpt-4o-2024-11-20`
concurrency comparison; see the [benchmark record](benchmarks/openai-concurrency-gpt-4o-2024-11-20.md)
for the verified endpoint, Level 3 and batch-size conditions, trial/request
counts, medians, limitations, and separately recorded credit-exhaustion
failure.

#### AI Select Element

AI Select Element keeps physical batching stable across levels:

```text
optimalSize = 25
characterLimit = 3500
```

Optimization Level therefore primarily changes available provider concurrency,
not by manufacturing smaller physical batches. For identical Select Element
input, level changes do not necessarily change API request count. Concurrency
changes timing and simultaneous provider pressure; higher concurrency does not
inherently reduce API cost, and actual latency depends on provider/backend
capacity.

Traditional providers may additionally differ across levels through their
batching and character-limit policies.

> Future UI copy may clarify: actual effect depends on provider capabilities;
> adjacent levels may share the same effective runtime limit.

---

## Architecture

The system is integrated vertically from the UI settings down to the raw network execution.

```
┌─────────────────────────────────────────────────────────────┐
│                   OPTIMIZATION ARCHITECTURE                 │
├─────────────────────────────────────────────────────────────┤
│   UI Layer: Options Page (Speed vs. Cost Slider)            │
└──────────────┬──────────────────────────────────────────────┘
               │ (Level 1-5)
┌──────────────▼──────────────┐      ┌─────────────────────────┐
│  PageTranslationScheduler   │      │  ProviderConfigurations │
│  (Frontend Chunking)        │      │  (Backend Scaling)      │
└──────────────┬──────────────┘      └────────────┬────────────┘
               │                                  │
┌──────────────▼──────────────────────────────────▼───────────┐
│                    EXECUTION LAYER                          │
│  - RateLimitManager: Enforces Concurrency & Delays          │
│  - BaseAIProvider: Scales JSON Batch sizes                  │
│  - BaseTranslateProvider: Scales Character limits           │
└─────────────────────────────────────────────────────────────┘
```

### Runtime Ownership Contract

Rate limiting is provider-global. `RateLimitManager` maintains one state per
provider name, so Select Element, Popup, Field, Whole Page, Sidepanel, and
other modes share one provider concurrency budget and one provider-level
`delayBetweenRequests` policy. Translation mode is not part of the limiter
state key.

Batching may be mode-specific. `getProviderBatching(provider, mode, level)`
merges `batching.modeOverrides` before batching consumers use the result.

`rateLimit.modeOverrides` are currently declarative only. They are not merged
into `RateLimitManager` state and must not be interpreted as independent
per-mode concurrency caps. Activating them requires an outer provider-global
safety budget so combined mode traffic cannot exceed provider limits.

---

## Technical Multipliers

The levels are applied using dynamic multipliers defined in `ProviderConfigurations.js`:

### 1. Rate Limiting (All Providers)
Concurrency and delays are scaled to protect API quotas and user IP reputation.

| Level | Concurrency Multiplier | Delay Multiplier | Description |
| :--- | :--- | :--- | :--- |
| **1** | 0.4x (Min 1) | 2.5x | Strictly sequential, high safety |
| **3** | 1.0x | 1.0x | Standard base settings |
| **5** | 2.0x (Max 12) | 0.4x | Aggressive parallel processing |

### 2. Batch Sizes (The Inversion Logic)
Unlike delays, batch sizes scale differently for AI vs. Traditional providers.

#### AI Providers (Token-Sensitive)
*Measured in segments per JSON request.*

| Level | AI Multiplier | Typical Chunks | Impact |
| :--- | :--- | :--- | :--- |
| **1** | 2.5x | ~80 Segments | **Economy**: Saves 60%+ tokens on System Prompts |
| **3** | 1.0x | ~30 Segments | Standard balance |
| **5** | 0.3x | ~15 Segments | **Turbo**: Fast streaming UI updates |

#### Traditional Providers (IP-Sensitive)
*Measured in character limits per request.*

| Level | Traditional Multiplier | Typical Chunks | Impact |
| :--- | :--- | :--- | :--- |
| **1** | 1.5x | ~7,500 Chars | **Stability**: Fewer requests to avoid IP bans |
| **3** | 1.0x | ~5,000 Chars | Standard balance |
| **5** | 0.6x | ~3,000 Chars | **Speed**: Faster progressive page rendering |

---

## Core Components

### 1. ProviderConfigurations.js (`src/features/translation/core/`)
The **Single Source of Truth** for technical limits. 
- Implements `applyOptimizationLevel(baseConfig, level)`: A pure function that deep-clones and modifies configurations before they reach the execution engine.
- Ensures guardrails (e.g., Level 5 Bing still respects a low concurrency limit).

### 2. PageTranslationScheduler.js (`src/features/page-translation/`)
Handles the **Frontend Chunking**.
- It uses the same level logic to decide how many nodes to collect from the DOM before "flushing" them to the background.
- This prevents "Double Fragmentation" (where the scheduler sends a tiny batch and the provider splits it even further).

### 3. RateLimitManager.js (`src/features/translation/core/`)
The **Enforcement Engine**.
- Uses provider-global active-request accounting and priority queues.
- It dynamically fetches the current user's optimization level and applies the scaled provider-level `maxConcurrent` and `delayBetweenRequests`.
- It does not apply `rateLimit.modeOverrides`.

### Runtime-Effective Configuration Matrix

| Configuration | Status | Current consumer/scope |
| :--- | :--- | :--- |
| `batching.optimalSize` | Active | Select Element and other batching paths |
| `batching.characterLimit` | Active | Select Element and traditional batching |
| `rateLimit.maxConcurrent` | Active | Provider-global `RateLimitManager` state |
| `rateLimit.delayBetweenRequests` | Active | Provider-global `RateLimitManager` queue |
| QueueManager retry policy | Active | Queue retry count and retry delay |
| Runtime backoff/circuit breaker | Active | `RateLimitManager` runtime state |
| `maxComplexity` | Active elsewhere | `AITextProcessor`; not current Select Element batcher |
| `maxBatchSizeChars` | Conditional | `AITextProcessor` when configured |
| `balancedBatching` | Conditional | Character batching path when configured |
| Traditional batching fields | Active elsewhere | Traditional provider chunkers |
| `rateLimit.modeOverrides` | Declarative/unused | Not applied by `RateLimitManager` |

#### Dead Configuration Inventory

- **Removed legacy rate-limit fields:** `initialDelay`, `subsequentDelay`, `burstLimit`, and `burstWindow` were removed after provider-global limiter ownership was formalized.
- **Removed legacy batching field:** `singleBatchThreshold` was removed after confirming current batching logic has no runtime consumer.
- **Removed legacy provider retry config:** `errorHandling.retryStrategies` was removed; QueueManager owns retry policy.
- **Future design candidates:** `rateLimit.modeOverrides`, if implemented behind a provider-global safety budget.
- **Active elsewhere:** `maxComplexity`, `maxBatchSizeChars`, `balancedBatching`, traditional batching fields.

Do not activate or remove these fields without updating their owning runtime
contract and tests.

---

## User Interface & Settings Logic

The system is exposed to the user via the **Languages Tab** in the Options page, featuring a high-precision range slider (1-5).

### 1. Settings Storage
The system uses a hierarchical storage strategy:
- **`PROVIDER_OPTIMIZATION_LEVELS`**: An object storing specific levels for each provider (e.g., `{ 'gemini': 1, 'googlev2': 5 }`).
- **`OPTIMIZATION_LEVEL`**: A global fallback level (Default: 3) used if no provider-specific setting exists.

### 2. Dynamic Labeling (Context-Aware UX)
The UI dynamically rebrands the levels based on the active provider's type (`isAIProvider`) to make the impact clear to the user:

| Provider Type | Level 1 Label | Level 5 Label | Metric of Concern |
| :--- | :--- | :--- | :--- |
| **AI (LLM)** | **Economy** | **Turbo** | Token Cost / Context |
| **Traditional** | **Stable** | **Fast** | IP Reputation / Latency |

### 3. Real-time Synchronization
When the user moves the slider, the change is saved via `updateSettingLocally`. The changes take effect after the user clicks the "Save" button in the Options page. The `RateLimitManager` refreshes its configuration lazily on subsequent calls, so the new multipliers take effect across the extension without any explicit flush.

---

## Implementation Details

### Multi-Key Failover
If a provider has multiple API keys, the system maintains the optimization level across key rotations. If a 429 (Rate Limit) occurs, the `RateLimitManager` can trigger an adaptive backoff that temporarily overrides the optimization level for that specific session.

### AI JSON Mode
For levels 1-5, AI providers (OpenAI, Gemini, DeepSeek) are forced into `json_object` mode for batch requests. This ensures that even the "Huge Batches" of Level 1 (80+ segments) are parsed with 100% accuracy.

---

## Benefits Summary

1.  **Cost Reduction**: Level 1 reduces AI token consumption by up to 70% by packing more text into a single System Prompt context.
2.  **UX Responsiveness**: Level 5 provides a "Progressive Loading" feel where the page translates in small, rapid bursts.
3.  **Stability**: Sequential processing in Level 1 protects users from being blocked by providers like Google or Bing.
4.  **Extensibility**: New providers automatically inherit these behaviors by extending `BaseProvider`.

---

**Last Updated**: April 2026
