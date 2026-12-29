# Whole Page Translation System

> **Feature contract:** see [Feature Behavioral Contracts](contracts/FEATURE_CONTRACTS.md#10-whole-page-contract) for the authoritative whole-page outcome, progress-count, and revert contract.

## Overview

The **Whole Page Translation** system is responsible for the recursive translation of all text content within a web page. Utilizing the `domtranslator` library and a specialized layered architecture, it provides a smooth, optimized, and fault-tolerant translation experience.

**Performance:** Lazy Loading + Dual-Mode Filtering + Modular Management
**Reliability:** Circuit Breaker for Rate Limits

## Architecture

The system is divided into 10 distinct parts to adhere to the Single Responsibility Principle and ensure maintainability:


```

PageTranslationManager (Orchestrator)
↓
├─→ PageTranslationSettingsLoader (Settings Logic)
├─→ PageTranslationEventManager (Event & Bus Handling)
│
├─→ PageTranslationBridge (Library Wrapper)
│       └─→ domtranslator (External Lib)
│
├─→ PageTranslationScheduler (Batching Engine)
│       ├─→ PageTranslationQueueFilter (On-Stop Filtering)
│       ├─→ PageTranslationFluidFilter (Fluid/Score Filtering)
│       └─→ UnifiedMessaging → UnifiedModeCoordinator (Background Orchestration)
│                                       ↓
│                                  Translation Engine
│
├─→ PageTranslationScrollTracker (Motion Detection)
│
├─→ HoverPreviewManager (Shared Interaction Manager)
│       └─→ PageEventBus → PageTranslationTooltip (Vue UI)
│
├─→ PageTranslationHelper (Static Utilities)
└─→ PageTranslationConstants (Shared Values)

```

### 1. PageTranslationManager
The main coordinator of the page translation lifecycle. It orchestrates activation, deactivation, and high-level commands (Translate/Restore). It delegates specialized tasks to dedicated utilities to maintain a clean core.

### 2. PageTranslationSettingsLoader
A specialized utility for loading, formatting, and resolving translation settings.
- **Responsibilities**: Parallel fetching of settings from storage, formatting DOM margins (e.g., `rootMargin`), and resolving the effective provider based on global vs. mode-specific settings.

### 3. PageTranslationEventManager
Centralizes all external event listeners for the system.
- **Responsibilities**: Manages `PageEventBus` listeners (Translate, Stop, Cancel) and `storageManager` observers. It bridges external signals to internal manager actions.

### 4. PageTranslationScheduler
The core engine for queue management and batch request dispatching. It is deeply integrated with the **Optimization Levels** system.
- **Dynamic Chunk Scaling**: Automatically adjusts the number of text segments per request based on the provider's optimization level (e.g., larger batches for "Economy" mode to save AI tokens, smaller batches for "Turbo" mode for faster progressive updates).
- **Concurrency Control**: Fills a bounded set of independent AI batch workers from one flush. The existing parallel retry lane dispatches these batches; the shared provider `RateLimitManager` bounds physical AI requests, including recovery. For Page AUTO, providers without the explicit `supportsPagePerItemAutoDetection` manifest capability resolve source language per batch from a bounded distributed sample of that batch's items without session-level locking or serialization, preserving AUTO whenever detection is uncertain, mixed, unknown, or matches the target. Edge and DeepL opt into per-item AUTO and bypass local Page source resolution entirely, retaining AUTO and the requested target for each batch. DeepL Pro compatibility is assumed from the shared request/parser implementation, not live-verified. Neither path inspects every item in a large batch or unseen page content, so intra-batch mixed-language content outside the sample is not guaranteed to be identified.
- **Memory Safety**: Inherits from `ResourceTracker`; automatically clears the queue on cleanup.
- **Prioritization**: Forces immediate flush for high-priority items if capacity is reached.

### 5. PageTranslationFiltering Engines
Specialized engines for batch selection:
- **PageTranslationQueueFilter**: Used for "On-Stop" mode. Focuses on visibility and **memory-safe purging** (ejecting distant nodes during long scrolls).
- **PageTranslationFluidFilter**: Used for "Fluid" mode. Focuses on visibility + element importance (Score).

### 6. PageTranslationScrollTracker
Activity and motion detection utility. Detects scroll events and **dynamic DOM changes** to signal the Scheduler when the page has "stabilized" for translation.

### 7. PageTranslationBridge
The communication bridge between the extension and the `domtranslator` library. Owns the Sliced Discovery traversal that feeds the `Scheduler`, and intercepts nodes to provide visibility data. `domtranslator` retains per-node state management, the restore traversal, and re-translation of mutated nodes.

### 8. HoverPreviewManager
Handles user interactions (Original Text Preview) via `PageEventBus`. Shared with Select Element mode.

### 9. PageTranslationHelper & Constants
Static utilities for DOM calculations and shared system values.

## Technical Flow

1.  **Activation**: The `Manager` uses `SettingsLoader` to fetch configuration and initializes the `EventManager`.
2.  **Capture**: Sliced Discovery walks the tree in the `Bridge`, which enqueues discovered nodes into the `Scheduler`.
3.  **Scheduling**:
    - **Optimization Level Alignment**: The `Scheduler` queries the active provider's optimization level (1-5) and adjusts its internal `chunkSize` and `maxConcurrent` limits accordingly.
    - **Fluid Mode**: Automatic flushes using `FluidFilter`.
    - **On Stop Mode**: Deferred flushes triggered by `ScrollTracker` via `QueueFilter`.
4.  **Background Orchestration**:
    - **Unified Routing**: Requests are sent to `UnifiedModeCoordinator.processPageTranslation`.
    - **Standardized Processing**: Uses `_processGenericBatch` for consistent lifecycle management and character counting.
    - **Stability Guard**: Leverages the 5-minute background timeout to ensure resources are reclaimed if a provider hangs.
5.  **Application**: Directionality (RTL/LTR) is applied, and text is replaced in the DOM.

When enabled in Appearance, Page Translation resolves the existing `TRANSLATION_FONT_FAMILY` setting and best-effort applies only `font-family` inline to safe translated text parents after accepted text writes. Safe parents and eligible mixed-content parents use the same inline-font ownership and external-edit-aware restore path. A mixed parent must have exactly one meaningful direct text node; only that parent is styled, so descendants retain their own font declarations or inherit normally. Mixed targets containing editable descendants, custom elements, or open ShadowRoot hosts are skipped to avoid unsafe inheritance. Safe single-text parents inside an open ShadowRoot use the inline path; mixed targets inside a ShadowRoot are skipped. Closed ShadowRoots cannot be detected and may still inherit a font applied to a host ancestor. The option defaults to off, and font setting or resolution failures do not fail translation.

## Sliced Discovery (Production Default)

`PAGE_TRANSLATION_SLICED_DISCOVERY` in `PageTranslationConstants.js` is an internal flag, captured when a Bridge session is created. It adds no UI or persisted setting, and it is enabled by default: Sliced Discovery is the production discovery path for initial page translation. Complete discovery of the existing supported tree, including initial open-shadow-root observation, runs in cooperative time/step slices without viewport pruning. Filtering, lazy intersection scheduling, provider batching, and guarded DOM application remain feature-owned. `domtranslator` keeps the remaining responsibilities: per-node original-text storage, the restore traversal, re-translation of mutated nodes, and the internal Legacy Discovery fallback — its own whole-tree walk — used when this flag is set to `false` before a session starts.

Discovery-pending state prevents premature empty, complete, or idle settlement; it ends after enumeration and observer registration, without waiting for offscreen lazy targets or provider results. Stop, Restore, cleanup, and session invalidation cancel remaining discovery. Discovery failure stops the session while preserving accepted translations for Restore; it never restarts legacy enumeration within that session. Legacy discovery remains available for subsequent sessions with the flag disabled. Mutation-time coverage is stable-tree parity plus revalidated live admission, not an atomic DOM snapshot.

`PAGE_TRANSLATION_VIEWPORT_FIRST_DISCOVERY` is a separate internal, default-off option and has effect only when sliced discovery is enabled. It performs a single bounded reorder window on the initial canonical cursor: eligible primitives in the first 100 traversal steps (at most 100 candidates) are measured and stably admitted viewport-intersecting first, then traversal resumes at that same cursor. Enumeration, geometry checks, partition work, and admissions all consume the normal slice step/time budget; the configured eligible attribute names are visited incrementally instead of copying each element's full live attribute collection. This is a bounded-window fallback, not a viewport hit-test seed: it cannot prioritize visible content beyond the initial window, does not prune canonical traversal, and scrolling does not restart it. No speedup is guaranteed. Disable this flag to roll back to sliced-only discovery, or disable both flags to restore legacy traversal in the next session.

## Stability & Resiliency

### 1. Background Timeout
Page translation batches have an authoritative **5-minute execution deadline** in Background. The Content messaging watchdog adds a **30-second transport safety margin** for result delivery and handling. This margin is not an absolute guarantee against premature timeout: if Background remains unresponsive beyond the watchdog, Content times out and cancels only that batch's request ID.

### 2. Smart Abort
When the user clicks "Stop" or "Restore" in the page translation UI, a cancellation signal is sent to the background to immediately abort any pending batches, saving API costs and local resources.

### Manual SPA Continuity
An explicit Page Translation start can continue on trusted same-document route changes, independently of DOM watching. Before the provisional grant is persisted, the background binds it to the top document's isolated-world nonce; failure to probe the current top document prevents the manual start from creating continuity. After an authorized frame successfully starts, eligible new or reloaded child documents can join the same grant once their existing iframe runtime is ready. The child sends a document-local nonce; the background probes both the frame currently addressed by frame ID and the bound top document, admitting only if both identities, cursor, permission, exclusions and grant still match. Ticket delivery re-probes the top and child immediately before the targeted start. Admission does not rotate the grant or restart the tab: the background issues one document-bound start to that child, preserving the provider and target language. A same-URL top replacement cannot inherit a persisted grant. Removed-frame records are reconciled at the next existing discovery/liveness check; without one, obsolete records may remain until tab cleanup. Compatible accepted translations and their originals remain available to Restore between passes. Stop is available even when no pass is active.

The background keeps minimal grant state in `browser.storage.session` and verifies it against the top-level document and the affected frame before reuse. Receiving Stop closes admission in the current worker; only a confirmed storage commit makes the revocation survive a worker restart. If that commit cannot be confirmed, frame cancellation is best effort and the command reports failure or uncertainty. A worker interrupted before commit may see the last committed grant when it restarts. This adds command- and route-time authorization checks, not DOM observers, polling, or per-node storage I/O.

### 3. Fault-Tolerant Mapping
Final `NETWORK_ERROR` and `SERVER_ERROR` batch failures, after the Queue's retries are exhausted, use a bounded soft-failure policy: failed nodes remain original, and other batches continue. The third consecutive eligible failed batch stops the Page session without reverting accepted translations. The streak counts batches, not nodes or retry attempts, in completion order (including concurrent AI batches). A successfully processed batch resets it, even if individual items are skipped; node acceptance and progress counts remain separate. Other nonfatal error types neither increment nor reset it.

The streak belongs to the current session and is cleared on session replacement, stop, and reset. Cancelled, stale, and already-settled batches cannot change it. Configuration/authentication failures, circuit-open conditions, invalidated contexts, and infrastructure failures outside normal batch execution remain immediately fatal; they do not wait for the three-batch threshold. Queue retries, provider recovery, API-key failover, shared rate limits, and global Circuit Breaker configuration are unchanged.

Intermediate nonfatal failures retain the existing silent presentation. If a non-auto session finishes with no accepted translations, completion includes the latest nonfatal structured cause for the existing zero-result error presentation; partial success keeps accepted translations and normal progress counts.

Scheduler item IDs are returned by the background and matched before settlement, so out-of-order batches or results cannot cross-assign nodes. Missing IDs fail only their own items; unknown or duplicate IDs invalidate the response. Relevant setting changes and trusted SPA navigation stop obsolete sessions without reverting committed nodes. An automatic restart is bound to its intended navigation and cannot restart after a superseding Stop, Restore, or Cancel. Within one document a compatible automatic replacement can retain unchanged accepted nodes without resending translated shared navigation through AUTO language bootstrap. Their originals remain available to Restore even before the replacement discovers them. An incompatible replacement must not send owned translated text as source. Mutation updates use the discovery eligibility rules, including for previously translated nodes that become editable or excluded. Global provider changes stop only Page sessions that actually use the global fallback. Shared AI 429 cooldown also applies to siblings and API-key failover; cancellation keeps an occupied request slot until its transport task settles.

## Smart Features

### Optimization Level Integration
The system is "Optimization-Aware." It respects the user's preference for **Speed vs. Cost** by dynamically reconfiguring its scheduling strategy:
- **Level 1 (Economy/Stable)**: Uses larger chunks (up to 80 segments for AI) and lower concurrency. This is highly efficient for LLMs as it reduces the frequency of System Prompt repetition and stays within IP-based rate limits for traditional providers.
- **Level 5 (Turbo/Fast)**: Uses smaller chunks and higher concurrency. Current Custom page batches retain their existing maximum of 10 segments at level 5 and 25 at level 3 (the separate Custom provider category uses the traditional sizing curve). Other AI providers use 15 and 30 respectively. Character limits can further reduce a batch. Custom, DeepSeek, OpenAI, OpenRouter, Requesty, and TrustedRouter's shared request ceilings are 4 at level 5 and 3 at level 3. WebAI's ceiling is 4 at Level 3 and 6 at Level 5; Level 3 was selected by the [gemini-auto benchmark](benchmarks/webai-concurrency-gemini-auto.md), while Levels 4 and 5 are policy choices, not benchmark-validated. Edge's physical limits at Levels 1–5 are 2, 3, 6, 8, and 10; its Page worker caps are 1, 1, 3, 4, and 4 under the existing shared physical limiter. The [Edge benchmark](benchmarks/microsoft-edge-concurrency-2026-11-24.md) supports Level 3 C6 as a balance of first-visible time, completion time, and provider load. Yandex, Google Classic, and Google V2 each use physical limits 1, 2, 6, 7, and 8, yielding Page workers 1, 1, 3, 3, and 4. The [Yandex benchmark](benchmarks/yandex-translate-concurrency-2026-11-24.md) supports Level 3 C6; Google V2's Level 3 C6 is supported by its [benchmark](benchmarks/google-translate-v2-concurrency-2026-11-24.md). Google Classic uses the Google curve for consistency, not from direct benchmark evidence. Level 4 C7 is an unvalidated policy choice for Yandex and Google.

### Modular Event Management
By isolating event handling into `PageTranslationEventManager`, the system prevents "Listener Leaks" and ensures that global signals (like conflict resolution with Select Element mode) are handled consistently.

### Memory-Safe Scrolling (Smart Purge)
To prevent memory exhaustion during infinite scrolling, the `QueueFilter` implements a **Smart Purge** policy. Nodes that move significantly far from the viewport (e.g., > 3000px) are automatically ejected from the queue. These nodes remain eligible for translation if the user scrolls back to them, ensuring a balance between RAM usage and persistence.

### Activity-Aware Scheduling
The system treats both scrolling and significant DOM mutations as "activity." Translation is deferred until all activity ceases for the duration of the `SCROLL_STOP_DELAY`, preventing fragmented translation batches during heavy content loading.

### Dual-Mode Modular Filtering
The system provides optimized behavior for different scrolling patterns (Fluid vs. On-Stop), ensuring the most efficient use of API requests.

### Memory Management
The system is fully integrated with `ResourceTracker`. All queues, observers, and event listeners are automatically reclaimed when the page is restored or the extension is disabled.

## Configuration

| Setting | Default | Description |
| :--- | :--- | :--- |
| `chunkSize` | 250 | Number of segments per API request (Base value, scaled by Optimization Level) |
| `WHOLE_PAGE_SCROLL_STOP_DELAY` | 500ms | User-configurable debounce time after scrolling stops |
| `VIEWPORT_BUFFER_PX` | 100px | Safety margin for batch-filling |
| `rootMargin` | 150px | Recognition margin for node detection |
| `WHOLE_PAGE_USE_TRANSLATION_FONT` | false | Apply the resolved translation `font-family` to safe translated text parents |

---

## References
- [Optimization Levels System](./OPTIMIZATION_LEVELS.md)
- [Translation Provider System](./providers/PROVIDERS.md)
- [Messaging System](./MessagingSystem.md)
- [UI Host System](./UI_HOST_SYSTEM.md)
- [Manual live Page Translation benchmark](../../scripts/dev/page-translation/live-benchmark/README.md)
- [Inline Translation Quality Benchmark](../../scripts/dev/inline-translation-quality-benchmark/README.md)

---

**Last Updated**: November 2026
