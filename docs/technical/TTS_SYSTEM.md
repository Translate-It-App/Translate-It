# TTS (Text-to-Speech) System Documentation

## Overview

The Text-to-Speech (TTS) system in Translate-It is a **multi-engine, context-aware** audio architecture. It provides high-quality neural voices through **Microsoft Edge TTS** and reliable fallback via **Google TTS**. The system is designed for maximum stability, zero-latency playback, and intelligent language detection across all extension contexts (Popup, Sidepanel, and WindowsManager).

**Modular Architecture**: The system follows a "Provider-less Dispatcher" pattern, where a central controller manages state, engine selection, and error recovery without leaking complexity to the UI. All engine-specific data is centralized to ensure a **Single Source of Truth**.

---

## Architecture & Message Flow

The system uses a layered approach to separate UI interaction, logic routing, and audio execution.

### System Flow Diagram

```
[ UI Components ] 
(TTSButton.vue - Standardized across all contexts)
       │
       ▼
[ useTTSSmart.js ] ──► (Independent instance-level state: idle, loading, playing, error)
       │
       ▼ (MessageActions.GOOGLE_TTS_SPEAK)
       │
[ TTSDispatcher.js ] ◄─┐ (The Brain: Proactive Detection & Engine Selection)
       │               │
       ▼               └─► [ TTSLanguageService.js ] (Checks engine support)
       │
[ TTSQueueManager.js ] ──► (The Conductor: Smart Chunking & Playback Queue)
       │
       ├─► [ handleEdgeTTS.js ] ──► [ EdgeTTSClient.js ] (Logic-only synthesize)
       │            │                      │
       │            └──────────────────────┼──► [ TTSCircuitBreaker.js ]
       │                                   │    (Failure monitoring)
       └─► [ handleGoogleTTS.js ] ──► [ Google TTS API ]
                    │
                    ▼
[ TTSStateManager.js ] ──► [ Offscreen Document (Chrome) / Direct Audio (Firefox) ]
(Lifecycle & Broadcast)       (Persistent environment, stop-only logic)
```

---

## Core Components

### 1. `ttsProviders.js` (The Data Vault)
The **Single Source of Truth** for the entire TTS module. It contains:
- **`PROVIDER_CONFIGS`**: Centralized object containing URLs, trusted tokens, supported languages, and technical parameters (User-Agents, App IDs, cleaning Regex).
- **Circuit Breaker Settings**: Defines failure thresholds and recovery windows for each engine.

### 2. `TTSDispatcher.js` (The Router)
The central intelligence of the system. It intercepts all speech requests and performs:
- **Proactive Detection**: Identifies the language before the first attempt if "Smart Detection" is enabled.
- **Engine Resolution**: Decides between Google or Edge based on user preference and native language support.
- **Smart Recovery**: Handles Edge failures (e.g., 0-byte audio) by triggering re-detection and falling back to the alternative engine.
- **Queue Handover**: Hands off the resolved request to the `TTSQueueManager` for playback orchestration.

### 3. `TTSQueueManager.js` (The Conductor)
Manages long-form text by breaking it into smaller, manageable pieces:
- **Smart Chunking**: Uses `Intl.Segmenter` to split text at logical sentence boundaries (max 200 chars).
- **Sequential Playback**: Maintains a playback queue, feeding chunks to handlers one by one.
- **Seamless Transitions**: Listens for internal completion signals to trigger the next chunk without resetting the UI state.
- **Queue Control**: Ensures that "Stop" commands immediately clear all pending chunks.

### 4. `TTSStateManager.js` (Unified State & Targeted Broadcast)
Manages the shared state across all handlers:
- **Targeted Broadcast**: Implements a `broadcastStatus` mechanism that notifies ONLY the initiating tab (all its frames/Shadow DOM) and internal extension contexts (Popup/Sidepanel). This improves performance by reducing unnecessary cross-tab traffic while ensuring UI synchronization in complex environments.
- **Offscreen Persistence**: Physical TTS audio stops immediately via `stopAudioOnly()` and the TTS lease releases at once; the shared Offscreen document itself becomes eligible for close after a 30-second idle grace. Final close is owned by `OffscreenRuntimeLeaseManager` (idle grace via alarms).
- **Status Mapping**: Translates internal engine events into unified statuses: `completed`, `error`, `stopped`, and `idle`.

### 5. `EdgeTTSClient.js` (Neural Worker)
A **logic-only** client for Microsoft Edge TTS:
- **Mobile Emulation**: Uses fixed Mobile App IDs and modern User-Agents to ensure authenticity.
- **Security**: Implements HMAC-SHA256 signatures and JWT token expiry management.
- **Resilience**: Integrated with the Circuit Breaker to prevent IP blocking on server failures.

### 6. `TTSLanguageService.js` (Capability Manager)
Acts as a validator for engine capabilities:
- **Logic Separation**: Decoupled from data; fetches support matrices from `ttsProviders.js`.
- **Async Resolution**: Coordinates with `TTSVoiceService` to find the best available neural voice name.

### 7. `TTSCircuitBreaker.js` (Protection Layer)
Prevents overwhelming failing services and protects user IP reputation:
- **State Persistence**: Stores "Open/Closed" states in `storage.local` to survive worker suspensions.
- **Thresholds**: Automatically blocks requests to an engine if it fails 5 times within a 10-minute window.
- **Cooldown**: Enforces a 15-minute reset period before allowing new attempts.

### 8. `TTSVoiceService.js` (Voice Management)
Handles the dynamic aspects of Microsoft Edge voices:
- **Dynamic Fetching**: Downloads the live voice list from Microsoft using a trusted client token.
- **Caching**: Keeps the last usable list in `storage.local` and treats it as fresh for 24 hours to avoid redundant network requests. `getVoices()` returns an expired list at once and refreshes it in the background. After a failed refresh it does not ask again for 5 minutes. That time is kept in memory, so a restarted background can ask earlier.
- **Refresh**: `refreshVoices()` requests a new list whatever the age of the cache. Non-background contexts delegate the refresh to the background service worker via `TTS_REFRESH_VOICES` so concurrent calls across extension contexts share a single request, which is given up after 15 seconds. The cache stays unchanged if the request fails, the response is empty or malformed, or a fresh list with the same or a later timestamp is already cached.
- **Dialect Prioritization**: Implements a "Preferred Region" logic (e.g., prioritizing `en-US` over `en-AU` for English) to ensure natural sounding defaults.

### 9. Owner-Aware Cleanup Logic
To prevent cross-context interruptions (e.g., closing the Popup stopping a Desktop FAB playback), the system implements an **Ownership Verification** mechanism:
- **`isCurrentOwner(sender)`**: The `TTSStateManager` identifies the initiator of the current audio using Tab IDs, Frame IDs, or internal URLs.
- **`stopOnlyIfOwner` Flag**: Automatic cleanup triggers (like window closure or visibility changes) pass this flag. The background script only executes the stop command if the sender is the verified owner.
- **Manual Overrides**: User-initiated actions (clicking a Stop button or starting new text) bypass this check to ensure the **Exclusive Playback** rule is maintained.

#### Handoff-Aware Owner-Scoped Stop
During a playback handoff a committed predecessor and a pending successor can coexist. `TTSStateManager.stopForOwner(sender, { ttsId, stopOnlyIfOwner })` is the single owner-aware stop decision point used by the Google and Edge stop handlers (which delegate instead of duplicating ownership logic):

- Specific `ttsId` (not 'all', not null/undefined) is **always fenced** by `ttsId`, regardless of `stopOnlyIfOwner`. The match is evaluated against BOTH generations before any decision, because `TTSQueueManager` reuses one request `ttsId` across every chunk of a multi-chunk session — a chunk transition can therefore legitimately produce a predecessor and a pending successor that share the SAME `ttsId` (and often the same owner).
  - matches BOTH pending and current (same-session handoff):
    - `stopOnlyIfOwner: false` or absent → existing global `stopPlayback()` (clears the queue and the whole session).
    - `stopOnlyIfOwner: true`:
      - owns both → `stopPlayback()` (exclusive-playback / queue clear).
      - owns only current → `_stopPredecessorOnly()` (the queue-managed chunk still in flight is abandoned with the predecessor; the foreign pending successor is left intact).
      - owns only pending → `_stopPendingOnly()`.
      - owns neither → skipped with `reason: 'not_owner'`.
  - matches ONLY pending → `_stopPendingOnly()`; ownership check applies only when `stopOnlyIfOwner: true`.
  - matches ONLY current → if a successor is pending, `_stopPredecessorOnly()`; otherwise full global stop. Ownership check applies only when `stopOnlyIfOwner: true`.
  - matches NEITHER → skipped; no playback is affected (this prevents a stale specific `ttsId` from triggering a global stop even when ownerless).
- No specific `ttsId` (or `ttsId: 'all'`):
  - `stopOnlyIfOwner: false` or absent → existing global `stopPlayback()` (manual/cleanup paths).
  - `stopOnlyIfOwner: true`:
    - same owner owns both generations → existing exclusive-playback stop (`stopPlayback()`).
    - owns only the predecessor, foreign successor pending → stops ONLY the predecessor.
    - owns only the successor, foreign predecessor committed → stops ONLY the successor.
    - owns neither → skipped with `reason: 'not_owner'`.

A predecessor-only stop (`_stopPredecessorOnly`) intentionally does **not** clear `currentTTSRequest` / `pendingRequestKey`: during a handoff those fields may still represent the in-flight successor request, and clearing them would corrupt the successor's deduplication and handoff fencing. The pending playback token/metadata are also preserved so the successor remains handoff-eligible until its own request settles.

Late successor commands that try to `commitPlaybackLease` a token that was already stopped by its owner are rejected, preserving the existing handoff fencing.

---

## Smart Language Detection & Voice Selection

### Provider-led Detection Inheritance (Highly Accurate)
To ensure 100% accurate pronunciation, the TTS system integrates with the translation provider's feedback loop:
1.  **Translation Feedback**: When a provider (e.g., Google or Gemini) translates text, it identifies the source language. This verified result is registered in `LanguageDetectionService`.
2.  **TTS Request**: When the user clicks the TTS button, the `TTSDispatcher` calls the detection service.
3.  **Cache Hit**: The system retrieves the **verified** provider detection from the session cache (Layer 0), bypassing probabilistic internal detection.
4.  **Perfect Pronunciation**: The TTS uses this verified code to select the exactly matching neural voice (e.g., distinguishing between Portuguese and Brazilian Portuguese if the provider specified it).

### Detection Inheritance (Optimization)
To minimize latency and prevent "Short Text Detection" warnings, the TTS system prioritizes inherited detection data:
1.  **Inheritance Bypass**: If the UI component (e.g., `TTSButton`) provides an explicit `sourceLanguage` (inherited from a previous translation), the `TTSDispatcher` **bypasses** all internal detection logic.
2.  **Reset-on-Change Safety**: The system implements a "Reset-on-Change" rule. If the source text is modified in the UI, the inherited language is reset to `auto`, forcing a fresh detection to prevent stale voice selection.

### Internal Multi-tiered Detection (Fallback)
If no inherited language is available, the system uses its tiered strategy (`_detectLanguage`):

### Dialect Matching Logic
When searching for a voice, the system follows this priority:
1.  **Strict Locale Match**: Matches the requested language + preferred dialect (e.g., `en-US`).
2.  **Neural Family Match**: Finds any available Neural voice in the same language group.
3.  **Static Fallback**: Uses the hardcoded mapping in `ttsProviders.js` as a last resort.

### Text Normalization for Speech
- TTS uses `SimpleMarkdown.getCleanTranslation(...)` for the final speakable text.
- Dictionary mode uses the `PRIMARY_ONLY` extraction strategy so pronunciation and metadata do not leak into speech.
- Pronunciation-guide cleanup belongs in `SimpleMarkdown`, not in the display rendering pipeline.

---

## Lifecycle & State Management

### Optimized UI Reactivity
- **Standardized Entry Points**: The system is integrated into the Popup, Sidepanel, and the **Selection Toolbar** (`TranslationIcon.vue`), ensuring consistent playback behavior across all surfaces.
- **Instance-Level Scoping**: Each call to `useTTSSmart.js` creates an independent state. This allows multiple TTS buttons on the same page (e.g., in a translation window and a selection toolbar) to operate without unwanted synchronization.
- **Cross-Instance Start Coordination**: Independent instances share a module-level latest-request coordinator: the most recent `speak` across all instances wins, superseded requests are invalidated after each async boundary (their already-dispatched start is stopped by the exact request `ttsId` with `stopOnlyIfOwner` fencing), and untagged terminal broadcasts cannot terminalize an arbitrary loading instance. Instance `stop`/unmount cleanup always carries the specific request `ttsId`; never issue an ID-less stop for ownership cleanup.
- **Broadcast Synchronization**: UI components listen for `GOOGLE_TTS_ENDED` broadcasts to stay in sync with the background state, even if they didn't initiate the request.
- **Lifecycle-Linked Cleanup**: The Selection Toolbar explicitly stops playback upon dismissal (outside click) or component destruction, preventing background audio "leaks" after the user has finished their interaction.
- **Instant Feedback**: The composable clears previous error states at the start of each call, ensuring the UI always reacts to retries.
- **Background Initialization**: `LifecycleManager.js` triggers a background voice list update on startup if the 24-hour cache has expired.
- **Voice Drawer**: With Edge selected, opening **Manage Voices & Accents** shows the cached voices and requests a new list only if none from the last 24 hours is cached. **Refresh Voices** requests one at any time. The voice list is not part of the staged Save/Cancel settings, and refreshing it never changes `TTS_PREFERRED_VOICES`.

### Reliable Messaging
- **Proactive Error Notification**: `TTSDispatcher` notifies the state manager immediately upon logical failures (Circuit Breaker, Unsupported Language) before network calls are made.
- **Response Validation**: Handlers verify the `success` field from the Offscreen document.
- **Failure Propagation**: Technical failures (like `synthesis-failed` or `Circuit Breaker OPEN`) are bubbled up to the UI button immediately via the broadcast channel.

---

## User Configuration

Users can control the system through the **TTS Tab** in Options:
- **TTS Engine**: Default preference (Google or Edge).
- **Speech Rate**: Global playback rate from 0.5x to 2.0x (default 1.0x), staged with the Options Save/Cancel flow. It affects playback speed, not provider synthesis parameters.
- **Engine Fallback**: Allows automatic switching between providers if one fails or lacks support.
- **Smart Language Detection**: Enables/disables automatic language correction.

---

## Browser Compatibility

| Feature | Chromium (Chrome/Edge) | Firefox |
| :--- | :--- | :--- |
| **Playback** | Offscreen Document | Direct Background Audio |
| **Speech rate** | HTML audio `playbackRate` (pitch preservation where supported); Web Speech recovery uses the same rate | HTML audio `playbackRate` (pitch preservation where supported) |
| **Edge TTS** | Full (Signature + Token) | Full |
| **Detection** | Multi-tiered Script Analysis | Multi-tiered Script Analysis |
| **Cleanup** | `stopAudioOnly()` + immediate lease release (the lease manager schedules close after 30 seconds of idle time) | `Audio.pause() + null` |

---

## Troubleshooting for Developers

### Audio plays but UI stays in "Loading"
- **Cause**: The Offscreen document encountered an error and didn't call `sendResponse`.
- **Fix**: Check `offscreen.js` for missing `sendResponse` calls in `catch` blocks or retry handlers.

### "Circuit Breaker OPEN" Error
- **Cause**: The engine has failed too many times recently.
- **Resolution**: Check internet connection or server status. Wait 15 minutes or manually clear `TTS_CIRCUIT_STATE` in `storage.local` for testing.

### English sounds like a different accent (e.g., Australian)
- **Resolution**: Verify `dialectPriorities` in `TTSVoiceService.js`. If the preferred dialect (e.g., `en-us`) is not in the live voice list, the system falls back to the first alphabetical match.

---
**Last Updated**: April 2026
