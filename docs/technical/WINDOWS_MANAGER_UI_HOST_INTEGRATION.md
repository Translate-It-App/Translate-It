# WindowsManager UI Host Integration Guide

## Overview

The **WindowsManager** system is built upon a centralized Vue.js UI Host architecture. It manages the lifecycle of translation windows and icons through event-based messaging with the UI Host, which resides within a secure Shadow DOM. This ensures complete CSS/JS isolation and a clear separation between business logic and UI rendering.

## Architecture

The system follows a strict **Decoupled Architecture**:
- **WindowsManager**: Acts as the business logic orchestrator, managing state and coordinating events.
- **Vue UI Host**: Handles all UI rendering and user interaction within the Shadow DOM.
- **Event-Based Communication**: All interaction between the logic and UI layers occurs via `PageEventBus`.
- **Shadow DOM Isolation**: Prevents host webpage styles from leaking into the extension UI and vice-versa.

## Architecture & Modularization

To manage growing complexity (previously over 2000 lines), the `WindowsManager` has been refactored into a **Facade Pattern**. The main class now delegates specialized responsibilities to dedicated sub-managers.

### 1. Internal Modular Structure
- **`WindowsManager` (Facade)**: The primary entry point and singleton. It coordinates high-level operations and maintains the public API.
- **`DisplayManager`**: Handles all UI presentation logic, including showing translation windows, icons, and mobile sheets. It manages the two-phase loading process.
- **`DismissalManager`**: Manages the complex logic for dismissing UI elements, handling outside clicks, and coordinating text selection preservation.
- **`EventCoordinator`**: Orchestrates event listeners for the `PageEventBus` and handles cross-frame messaging logic.

### 2. Benefits of Modularization
- **Single Responsibility**: Each sub-manager focuses on a specific domain (Display, Dismissal, or Events).
- **Reduced Cognitive Load**: Files are now smaller and focused (~200-500 lines instead of 2000+).
- **Testability**: Independent managers can be unit-tested more effectively.
- **Safe Development**: Changes to dismissal logic are isolated from presentation logic, reducing the risk of regressions.

## Selection Coordinator Integration (2026)

The WindowsManager has been further decoupled from text selection detection. It no longer acts as a gateway for other UI modules (like FAB). Instead, it operates as a subscriber to global selection events.

### Global Selection Flow
1.  **Selection Detection**: `SelectionManager` or `TextFieldDoubleClickHandler` detects text.
2.  **Broadcasting**: A `GLOBAL_SELECTION_CHANGE` event is emitted via `PageEventBus`.
3.  **Reaction**: `WindowsManager` receives the event and independently decides whether to show its UI based on:
    - User settings (onClick vs Immediate).
    - Keyboard modifiers (Ctrl key requirement).
    - **Existing Window State**: If a window is already **Pinned** or **Docked**, it performs an **In-place Update** (bypassing icon display), reusing that window's state and history.
    - URL exclusions.

## Pin & Dock System

The translation window now supports persistent states through Pinning and Docking.

### 1. Pinned State
- **Mechanism**: Prevents automatic dismissal when clicking outside the window or when the global selection is cleared.
- **Implementation**: `ClickManager` and `WindowsManager` check `state.isPinned` before executing dismissal logic.
- **Persistence**: Saved via `WINDOW_IS_PINNED` setting.

### 2. Docking & Edge Snapping
- **Dock Modes**: `none`, `left`, `right`.
- **Edge Snapping**: Implemented in `usePositioning.js`. When dragging, if the **mouse pointer** reaches within 30px of the viewport edge, the window automatically docks.
- **Breakaway Logic**: To undock, the user must drag the pointer 100px away from the edge.
- **Viewport Accuracy**: Uses `document.documentElement.clientWidth` instead of `window.innerWidth` to account for browser scrollbars, ensuring the window is never hidden underneath them.
- **Resizable Sidebar**: Docked windows take 100vh height and support width resizing via an interactive handle on the inner edge.

### 3. Smart In-place Updates
To improve performance and eliminate UI flicker, the system now updates existing windows instead of re-creating them:
- **Trigger**: When a new selection occurs while a window is already visible and Pinned/Docked.
- **Atomic Update**: Emits an `updateWindow` event with new `selectedText` and `isLoading: true`.
- **Cancellation**: Automatically cancels any ongoing translation requests from the previous selection to prevent race conditions.

## Selection Window Source and History

- **Editable source**: The window's original-source field accepts edits without changing page content. Enter confirms a changed, nonblank source; Translate in the language-pair popover submits the current nonblank draft with the requested language pair and commits it as the window source in one request, without requiring Enter. Blank drafts do not submit or fall back to the prior source. Shift+Enter adds a newline; Escape rolls back the draft. Enter during IME composition does not submit. Failed translations remain retryable with the committed source and requested pair.
- **Bilingual direction**: Initial selections, submitted language pairs, edited source text, Retry, and provider changes use the shared interactive Bilingual policy. A manual source/target choice does not suppress reversal; when detection or a compatible preference does not authorize reversal, the requested target remains effective. Requested, detected, and effective languages remain distinct.
- **Provider language validity**: A provider change retains the requested pair, including aliases and unavailable variants. The selector distinguishes confirmed unsupported choices from unverified DeepL capabilities. Web content scripts retrieve the identity-bound DeepL catalog through the background, not a cross-origin fetch from the page. Translate stays blocked until the selected pair is valid under current capabilities. No choice is silently rewritten and no global preference is changed.
- **Language list loading**: Closing and reopening the language popover during initial loading joins the pending request. The reopened selector receives the same options when loading finishes.
- **Original visibility**: Whether the Original section starts expanded is a persisted preference (`WINDOW_SHOW_ORIGINAL`, default collapsed via the canonical settings schema). Toggling it persists through the settings store, restores on new windows and browser restarts, and syncs to other open instances via the storage listener. The preference is window-owned: local writes (toggles, explicit updates, Reset's default, and the import restore) serialize through one dedicated queue, unrelated full saves never carry this key, and delayed storage notifications are confirmed against durable storage before applying, so later toggles can never be overwritten by overlapping saves, resets, or stale events. A user choice made while settings initialize wins over the stored value; the window body stays hidden until settings load to avoid a visible flash.
- **Separate source TTS**: The header TTS button always speaks the translated result in the target-language context. A compact source TTS button next to the editable Original (shown only while expanded) speaks the current unconfirmed draft in the source-language context; it is disabled for blank drafts and follows Escape-reverted text. Each control owns its own `useTTSSmart` instance and shared coordinator serializes starts so a newer request cancels the older one.
- **Successful snapshots**: Results are kept in window-local memory with source, translated text, provider, languages, and mode. The history sub-header's previous/next navigation restores a snapshot without calling the translation API or changing global provider preferences. Repeating the current snapshot is deduplicated; a successful translation after navigating backward creates a branch and drops the forward history. Failures do not add snapshots.
- **Window lifetime**: A confirmed source change, newer request, or history navigation invalidates older work; cancellation or closing the window prevents stale results from updating it. Pinned and docked windows reuse their current state and history. History is not persisted.

## Event-Based Communication

### Event Types

#### Window Management Events
- `show-window` - Request to show a translation window
- `dismiss-window` - Request to dismiss a window
- `translation-loading` - Show loading state in window
- `translation-result` - Display translation result
- `translation-error` - Display error message
- `translation-window-change-provider` - User requested to change translation provider

#### Icon Management Events
- `show-icon` - Request to show a translation icon
- `dismiss-icon` - Request to dismiss an icon
- `icon-clicked` - Notify when icon is clicked

### Event Payload Structure

#### Window Events
```javascript
{
  id: 'unique-window-id',
  selectedText: 'text to translate',
  position: { x: 100, y: 200 },
  mode: 'window', // or 'icon'
  provider: 'google_v2', // Optional: Current provider ID
  targetLanguage: 'fa' // Optional: Target language code
}
```

#### Icon Events
```javascript
{
  id: 'unique-icon-id',
  text: 'text to translate',
  position: { top: 100, left: 200 }
}
```

## Integration Points

### 1. WindowsManager Class
- Modified `show()` method to emit events instead of DOM manipulation
- Updated `dismiss()` method to emit dismissal events
- Added event-based cross-frame communication
- Maintained backward compatibility for existing callers

### 2. Vue UI Host Components
- **TranslationWindow.vue** - Handles window rendering and management
- **TranslationIcon.vue** - Handles selection toolbar rendering and multi-action interactions (Translate, TTS)
- Pointer-triggered Translate uses the toolbar's measured, rendered viewport bounds—not its original mouse-release anchor. The window is centered below the toolbar with an 8px gap, or above it when that fits better, then clamped to the viewport. When neither side fits, the side with more space is preferred; some overlap may be unavoidable. These viewport coordinates are not adjusted again for scrolling or iframe offsets.
- Keyboard activation and unavailable or invalid toolbar bounds retain the semantic `selectionPosition`, with the original icon position as fallback only when `selectionPosition` is omitted. An explicit `null` means selection geometry is unavailable: verified fragment geometry positions the icon only and is never reused as a window anchor. Pointer activation still uses the rendered toolbar bounds. The toolbar anchor survives the loading-to-result resize, but dragging, docking changes, or explicit repositioning releases it. Immediate translation and pinned/docked in-place updates keep their existing positioning for requests with selection geometry.
- **DesktopFabMenu.vue** - Persistent floating menu for global actions (See [Desktop FAB System](DESKTOP_FAB_SYSTEM.md))
- **MobileSheet.vue** - Centralized bottom sheet for mobile browsers (See [Mobile Support System](MOBILE_SUPPORT.md))
- **ContentApp.vue** - Root component that manages all UI elements

### 3. Event Bus System
- Extended `PageEventBus.js` with WindowsManager-specific events
- Added `WindowsManagerEvents` utility for consistent event emission
- Maintained existing event patterns for consistency

## Key Benefits

### 1. Performance Improvement
- Reduced DOM manipulation overhead
- Centralized UI rendering in Vue's optimized virtual DOM
- Better memory management with Vue's reactivity system

### 2. Maintainability
- **Facade Architecture**: Logic is split into specialized sub-managers (`DisplayManager`, `DismissalManager`, `EventCoordinator`).
- **Clear separation** between business logic and UI rendering.
- **Consistent UI patterns** across the extension.
- **Easier debugging** with centralized UI management and modular logic.

### 3. Isolation & Security
- Complete CSS isolation through Shadow DOM
- JavaScript isolation from host webpage
- Prevention of style conflicts with websites

### 4. Cross-Browser Compatibility
- Consistent behavior across Chrome and Firefox
- Better handling of iframe scenarios
- Improved cross-frame communication

## Error Management Integration

The WindowsManager system is fully integrated with the centralized **Error Management System**:

1.  **Unified Classification**: All errors are matched to types via `ErrorMatcher` to determine if they are fatal, silent, or require settings.
2.  **Consistent UI Messages**: Instead of manual error string building, `ErrorHandler.getErrorForUI()` is used to provide localized, user-friendly messages.
3.  **Context-Aware Actions**: The system automatically determines if a "Retry" or "Settings" button should be displayed in the translation window based on the error type (e.g., Network Error vs. Invalid API Key).
4.  **Context Invalidation**: Passive and automatic context failures stay silent. Explicit user actions and interrupted user-requested translations may opt into the shared refresh warning through `ExtensionContextManager`; transient messaging failures and user cancellation remain silent. See the [shared context invalidation policy](ERROR_MANAGEMENT_SYSTEM.md#3-extensioncontextmanager).

### Example: Error Event
```javascript
// Show error with retry/settings support
const errorInfo = await errorHandler.getErrorForUI(error, 'windows-translation');

WindowsManagerEvents.updateWindow(windowId, {
  isError: true,
  canRetry: errorInfo.canRetry,
  needsSettings: errorInfo.needsSettings,
  initialTranslatedText: errorInfo.message
});
```

### Basic Window Creation
```javascript
// In WindowsManager
WindowsManagerEvents.showWindow({
  id: 'window-123',
  selectedText: 'Hello world',
  position: { x: 100, y: 200 },
  mode: 'window'
});
```

### Icon Management
```javascript
// In WindowsManager
WindowsManagerEvents.showIcon({
  id: 'icon-456',
  text: 'Selected text',
  position: { top: 150, left: 300 }
});
```

### Translation Process
```javascript
// Show loading state
WindowsManagerEvents.translationLoading('window-123');

// Show result
WindowsManagerEvents.translationResult('window-123', {
  translatedText: 'سلام دنیا',
  originalText: 'Hello world',
  provider: 'google_v2',
  targetLanguage: 'fa'
});

// Show error
WindowsManagerEvents.translationError('window-123', {
  message: 'Translation failed',
  error: errorObject,
  provider: 'google_v2'
});
```

## Provider Selection Integration

The WindowsManager now supports per-window provider selection:

1.  **UI Interaction**: The `TranslationWindow.vue` component includes a `ProviderSelector`.
2.  **Event Flow**: When a user changes the provider in the window, it emits a `translation-window-change-provider` event.
3.  **State Management**: `WindowsManager` listens for this event, updates its internal state (`WindowsState.provider`), and triggers a re-translation.
4.  **Smart Resolution**: `TranslationHandler` uses a prioritized resolution logic to determine the best provider (Manual Override > Mode-Specific Setting > Global Default).

### Example: Provider Change Event
```javascript
// Emitted from Vue UI Host
pageEventBus.emit('translation-window-change-provider', {
  id: 'window-123',
  provider: 'bing'
});
```

## Testing

The system supports:
- Unit tests for event emission
- Integration tests with Vue components
- Cross-browser compatibility tests
- Performance benchmarking

## Conclusion

The WindowsManager integration with the Vue UI Host represents a significant architectural improvement that enhances performance, maintainability, and user experience while maintaining a secure and isolated environment for the extension UI.
