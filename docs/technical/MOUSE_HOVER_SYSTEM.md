# Mouse on Hover Translation System Documentation

## Overview

The **Mouse on Hover** system provides a highly responsive, "zero-click" translation experience. Users can translate words, sentences, or entire containers simply by hovering their mouse over text. The system supports various triggers (including primary, Control, Alt, and Shift modifiers), intelligent text detection, and a high-performance "Rectangle Cache" to minimize CPU overhead. The UI is rendered within a isolated Shadow DOM tooltip for a seamless look and feel.

## Architecture

The system follows the **Autonomous Feature Pattern**, isolating logic from the core while integrating deeply with the extension's translation and messaging layers. It uses an **Event-Driven & Streaming** model for high responsiveness.

```
Mouse Move / Modifier Key Press + Release → HoverTranslationManager (Orchestrator)
     ↓
     ├─→ Rectangle Cache (Hit-test optimization)
     ├─→ Request Cancellation (Prevent race conditions)
     ├─→ HoverTextDetector (Text extraction)
     │       ↓
     ├─→ ContentScriptIntegration (Action: TRANSLATE + Stream Registration)
     │       ↓ (Background)
     │   Translation Engine → Provider System (Streaming)
     │       ↓
     ├─→ PageEventBus (Event: MOUSE_HOVER_TRANSLATION_READY)
     │       ↓ (Progressive Updates)
     └─→ MouseHoverTooltip.vue (Shadow DOM UI)
             └─→ Flicker-free Progressive Rendering
```

## Core Components

### 1. HoverTranslationManager.js
The **Central Coordinator** managing the feature lifecycle and interaction logic.

**Responsibilities:**
- Event Orchestration: Listens to global mouse, keyboard, pointer, wheel, focus, and visibility events.
- Trigger Validation: Requires a standalone configured modifier press and release; conflicting interaction invalidates the gesture.
- **Request Management**: Automatically cancels previous translation requests when a new hover is triggered to prevent race conditions.
- **Streaming Coordination**: Registers handlers for streaming updates via `ContentScriptIntegration`.
- Optimization: Implements a "Rectangle Cache" to skip expensive DOM lookups when the mouse stays within the same text block.
- **On Mouse Leave**: Coordinates source and tooltip pointer interaction with a short, cancellable exit delay; dismissal and request cancellation occur only after the pointer leaves both areas.

**Key Methods:**
| Method | Description |
|--------|-------------|
| `activate()` / `deactivate()` | Lifecycle control via `FeatureManager` |
| `handleMouseMove(event)` | Main entry point for detection with debouncing |
| `handleKeyDown(event)` / `handleKeyUp(event)` | Recognizes standalone modifier gestures and triggers after release |
| `_processHover(event)` | Orchestrates detection, cancellation, streaming registration, and translation |
| `_removeBorder()` | Safely restores the original style of highlighted containers |

### 2. HoverTextDetector.js
The **Intelligence Engine** for text extraction. It uses precise browser APIs to identify exactly what is under the cursor.

**Detection Scopes:**
- **Word**: Extracts the single word under the cursor using whitespace/punctuation boundaries.
- **Sentence**: Extracts the full sentence within the same text node.
- **Container**: Identifies the nearest block-level container (`p`, `div`, `li`, etc.) and extracts its full content.

**Key Technical Features:**
- **Range-at-Point**: Uses `document.caretRangeFromPoint` for legacy Light DOM hits and `document.caretPositionFromPoint(x, y, { shadowRoots })` for hits in accessible open ShadowRoots. Roots are collected outer-to-inner from the current hit-test path.
- **Strict Hit-Test**: The normal caret path validates the current hit branch and the detected bounds (5px tolerance). Container lookup remains local to the text node's tree.
- **Element carets and transparent stretched links**: If the caret resolves to the exact ordinary hit element, delayed Light DOM detection may search only that element's bounded text subtree. It requires one non-whitespace grapheme whose individual range rectangle contains the point, with no tolerance; editable/UI elements and unsafe or painted pseudo-elements are excluded. Generic-element recovery validates the owner-to-root ancestor chain and rejects overlapping opaque or replaced descendants outside the source text lineage. For stretched links, the point must be inside the link box for the anchor-text path, or outside it for the underlying-text path. Neither link pseudo-element may paint, and exactly one must be an empty, absolutely positioned pointer proxy. The inside-box path first searches bounded direct or nested anchor text in the immediate hit branch; only an empty stretched-link owner may fall back to nested text under the immediate second `elementsFromPoint()` entry. Nested underlying text is limited to that same immediate entry within the link's containing block; its intermediate ancestors must be unstacked, visible, unclipped at the point, and free of unsafe effects. The outside-box sibling fallback retains its shared-parent check. No fallback skips hit-stack entries, searches a broader container, or crosses into Shadow DOM. Word, Sentence, and Container use the existing scope extractors and source exclusions. Each attempt shares the eight-node and 64-grapheme probe budgets across its bounded search; text nodes are limited to 256 code units and each grapheme to four rectangles. When a text node exceeds remaining probe capacity, bounded coarse ranges (at most 128 per attempt and 32 rectangles each) eliminate chunks only when their block-axis geometry excludes the pointer; inline-axis exclusion is additionally used only when both letter and word spacing are known nonnegative or normal. All plausible chunks receive exact grapheme probes. Invalid or excessive coarse geometry, traversal overrun, ambiguity, or exhausted exact probes rejects the result. Ancestor checks inspect at most 20 non-root ancestors plus the document root. It does not run on mousemove or the rectangle-cache path.
- **Occlusion limit**: The browser hit stack can omit painted `pointer-events: none` overlays. The fallback can therefore select text covered by such a layer; a matching range rectangle does not prove paint visibility. A hit-testable blocker, painted proxy, or ambiguous local geometry does not qualify.
- **Shadow DOM compatibility**: Open roots use the `shadowRoots` caret option and validate the returned caret against the hit branch. Unsupported or ignored options, closed roots, missing root hit-testing, and unrelated branches are skipped. The stretched-link fallback does not cross into shadow roots. Slotted Light DOM continues through its composed slot relationship.
- **Container highlight**: A temporary style rule is added to the source shadow root because document-level injected CSS cannot cross the boundary; it is removed when ownership changes or hover state is cleaned up. Light DOM continues to use the document stylesheet.

### 3. MouseHoverTooltip.vue
The **UI Component** rendered inside the extension's Shadow DOM host.

**Features:**
- **Flicker-free Updates**: Implements logic to update existing tooltips during streaming without closing/reopening, ensuring a smooth visual experience.
- **Streaming Support**: Reactive handling of `isStreaming` state to manage auto-close timers only after full completion.
- **Component Reuse**: Wraps `TranslationDisplay.vue` to leverage standardized Markdown rendering, RTL/LTR detection, and user-configured font styles.
- **Intelligent Positioning**: Automatically calculates space; shows the tooltip above the cursor by default and "flips" to the bottom if there isn't enough space at the top of the viewport.
- **Interactive Scrolling**: Uses `pointer-events: auto` and `max-height` constraints to allow users to scroll through long translations (especially in 'Container' mode) without covering the whole screen.
- **Pointer Interaction**: Reports entry and exit on the tooltip itself so selection, copying, and scrolling do not dismiss it. In `After Time` mode, pointer movement does not restart the completion timer.

### 4. Rectangle Cache (Optimization Layer)
To maintain 60fps performance on complex pages:
1. When text is detected, its bounding box (`rect`) is cached in `HoverTranslationManager`.
2. On subsequent `mousemove` events outside the tooltip, the manager checks whether the cursor is still within this `rect`.
3. If it is, all expensive detection logic and timers are skipped (CPU cost: near zero).
4. In `On Mouse Leave` mode, leaving the source starts a short exit decision. Entering either the source or its tooltip cancels it; otherwise dismissal invalidates the cache, cancels an active request, and removes the highlight. Closing the tooltip also invalidates the cache.

For direct iframes, the source-frame manager sends hover events through the extension runtime to the top-frame tooltip. The background verifies the originating frame, and tooltip pointer feedback is delivered only to that frame. A page-visible message supplies an iframe positioning hint without translation text or dismissal authority. Nested-iframe positioning remains outside this path.

## Modifier Trigger Semantics

For `primary`, `control`, `alt`, and `shift` trigger modes, translation activates only after a standalone modifier press is released. `primary` resolves to Control on Windows/Linux and Meta/Command on macOS. `control` always resolves to physical/logical Control, including explicit Control on macOS. Normal keyboard shortcuts invalidate the gesture, so `Ctrl+A`, `Command+A`, `Ctrl+C`, `Ctrl+F`, `Shift+A`, and modifier combinations do not translate. Pointer interaction, wheel input, window blur, and hidden-document state also invalidate pending gestures.

Mouse movement updates the latest cursor event but does not independently schedule translation in modifier modes. Editable targets never create or complete modifier gestures.

## Configuration & Settings

Behavior is fully customizable via the **Activation Tab** in the Options Page:

| Setting Key | Default | Description |
|-------------|---------|-------------|
| `MOUSE_HOVER_SCOPE` | `container` | Detection depth: `word`, `sentence`, or `container`. |
| `MOUSE_HOVER_TRIGGER` | `primary` | Trigger mode: `hover`, `primary`, `control`, `alt`, or `shift`. `primary` is Control on Windows/Linux and Command on macOS; `control` remains explicit Control on macOS. |
| `MOUSE_HOVER_DELAY` | `500ms` | Wait time before starting translation in normal `hover` trigger mode. Modifier-release activation does not use this setting. |
| `MOUSE_HOVER_AUTO_CLOSE` | `mouseleave` | Close behavior: `mouseleave` or `timer`. |
| `MOUSE_HOVER_TIMER_DURATION`| `3000ms` | Visibility duration if `timer` mode is selected. |
| `MOUSE_HOVER_SHOW_CONTAINER_BORDER` | `true` | Visual outline for the 'container' scope. |

Legacy `MOUSE_HOVER_TRIGGER=ctrl` settings migrate to `primary`.

## Feature Lifecycle

1. **Detection**: User hovers or completes a standalone modifier gesture. `HoverTextDetector` finds text.
2. **Registration**: `HoverTranslationManager` cancels old requests and registers a new streaming handler via `ContentScriptIntegration`.
3. **Request**: Sends a `TRANSLATE` request to the background.
4. **Streaming Response**: Background returns progressive text chunks.
5. **Progressive Display**: `MouseHoverTooltip` receives events and updates the UI in real-time without flickering.
6. **Completion**: Once the stream ends, the result is finalized and auto-close timers (if enabled) are started.
7. **Cleanup**: `ResourceTracker` ensures all listeners are removed when the feature is toggled off.

## Integration Points

### FeatureManager
Registered as a **LAZY_UI** feature. It is only loaded and activated if the user has enabled it in settings, reducing the extension's initial footprint.

### SettingsManager
Settings are synchronized in real-time. If a user changes the trigger key in the Options page, the `HoverTranslationManager` immediately updates its logic without requiring a page refresh.

### TranslationDisplay
The tooltip is visually identical to the Popup and Sidepanel because it shares the same rendering core, ensuring consistent typography and layout.

## Debugging

To see real-time detection logs, filter the console by the `ON_HOVER` component:
`[OnHover.HoverTranslationManager] Hover translation triggered for: "..."`

---

**Last Updated**: May 2026
