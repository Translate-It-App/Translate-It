# UI Host System Architecture

## Overview

The shared top-frame UI Host runs the `ContentApp` Vue application for in-page UI such as notifications, toolbars, and top-frame icons. Eligible iframe text-field icons use a separate, lazy, frame-local icon-only Vue app. Each host runs in an open Shadow DOM to limit style leakage; this does not provide complete JavaScript isolation or protection from page-level layout and stacking contexts.

The shared host is appended to the current document's `documentElement` (with distinct top-frame and iframe IDs). If root CSS establishes a fixed-position containing block—through layout/paint/strict/content containment, transforms, perspective, individual transforms, or matching `will-change`—supported browsers promote the host as a manual popover so fixed descendants remain viewport-positioned. The promoted host resets page-authored popover-state effects on its transform, opacity, containment, filters, and clipping; its backdrop is hidden, transparent, and pointer-inert. Unsupported or failing popover APIs fall back to the regular host; this cannot defeat root styles that establish a containing block there. Normal pages do not enter the top layer. The host remains pointer-transparent, and its shadow root stops extension-originated `focusin` propagation.

Eligible iframe text-field icons use this document-local host for a minimal icon-only app, mounted on demand only after its icon listeners are ready. The normal `ContentApp` and its unrelated global UI remain top-frame-only; the iframe mount does not emit `vue-loaded`.

The root is checked when the host is created. If it does not initially need promotion, a bounded monitor watches root `style`/`class` changes; stylesheet insertion, removal, text edits, and `href`/`rel`/`media`/`disabled` attribute changes in the current head; stylesheet-link load events; and viewport resize (including width-driven media-query changes). A later qualifying change promotes the existing host once; it does not remount the Vue app, and the host is not demoted if the root style later changes. Monitoring ends on promotion, load failure, or cleanup. A missing Popover API is not monitored; a failed promotion can retry on a later watched change. CSSOM-only rule edits, adopted or imported stylesheet changes after insertion, preference-only media changes, and replacement of the observed `head` without a watched stylesheet event are not detected.

### Native modal dialogs

A dialog opened with `showModal()` makes everything outside its subtree inert, so stacking or top-layer tweaks alone cannot make a root-level host usable. While a Vue app is mounted, `lazy-vue-app.js` watches capture-phase `pointerdown`, `keydown`, and `focusin` on the document. When the composed path contains a `<dialog>` matching `:modal` (including dialogs inside open Shadow DOM), the host is appended to that dialog and shown as a manual popover so fixed positioning stays viewport-relative; root-promotion monitoring stops meanwhile. A later interaction re-appends the host if the page removed it from the dialog. On the dialog's `close` event—or on the next interaction once the dialog is no longer modal or connected—the host is returned to `documentElement` and the normal root-promotion check runs again. Pages without modal dialogs are unaffected.

Because the host may then live in another shadow tree, code must look it up with `getUiHostElement()` from `src/utils/ui/uiHost.js` rather than `document.getElementById`, and classify events with `isEventInsideUiHost()`, which checks `composedPath()` because document-level targets are retargeted to the page's shadow host. When the window manager's Escape dismissal handles an Escape while the host is inside a modal dialog, it also calls `preventDefault()` so that Escape dismisses only the extension UI and the dialog stays open; the next Escape closes the dialog natively.

## Architecture

### Components

1. **ContentApp.vue** - The root Vue component for the shared top-frame in-page UI.
2. **Selection Coordinator** - Pub/Sub system that broadcasts text selection events to all UI modules.
3. **PageEventBus.js** - Lightweight event bus for communication between vanilla JS and Vue components.
4. **NotificationManager.js** - Clean API wrapper for showing notifications via the event bus.

### Key Features

- **Shadow DOM styling boundary**: UI component styles are scoped within an open Shadow DOM, limiting CSS leakage without claiming complete CSS or JavaScript isolation.
- **Selection Coordinator Integration**: Decoupled selection awareness for FAB, Windows, and TTS.
- **Event-Based Communication**: Uses a custom event bus for seamless communication between vanilla JS and Vue.
- **Top-frame management**: Shared page-level UI (including notifications and toolbars) is managed by `ContentApp`; eligible iframe text-field icons use their own lazy, frame-local icon-only app.
- **Performance Optimized**: Minimizes DOM manipulation and leverages Vue's reactivity system.

## Communication Pattern

### Selection Coordination (Pub/Sub)

```javascript
// In Detectors (SelectionManager / TextFieldHandler)
import { pageEventBus } from '@/core/PageEventBus.js';
import { SELECTION_EVENTS } from '@/features/text-selection/events/SelectionEvents.js';

pageEventBus.emit(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, {
  text: 'selected text',
  position: { x, y },
  mode: 'immediate'
});

// In Subscribers (useFabSelection.js / WindowsManager.js)
pageEventBus.on(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, (detail) => {
  // React independently to selection
});
```

### Vanilla JS → Vue (Event Emission via Managers)

```javascript
// Recommended approach: Use NotificationManager (Standard Project Policy)
import NotificationManager from '@/core/managers/core/NotificationManager.js';

const notifier = new NotificationManager();

// Show a notification
notifier.show('Translation completed', 'success', 4000);
```

### Direct Event Emission (Low-level)

```javascript
// Only use if a manager is not available or for specialized events
import { pageEventBus } from '@/core/PageEventBus.js';

// Activate select mode
pageEventBus.emit('select-mode-activated');

// Add a text field icon
pageEventBus.emit('add-field-icon', {
  id: 'unique-id',
  position: { top: 100, left: 200 }
});
```

### Vue → Vanilla JS (Event Listening)

```javascript
// In ContentApp.vue
pageEventBus.on('text-field-icon-clicked', (detail) => {
  console.log('Icon clicked:', detail.id);
  // Handle the click event
});
```

## Notification System

The notification system uses `vue-sonner` for rich, customizable toast notifications:

### Notification Types
- `success` - Green success notifications
- `error` - Red error notifications  
- `warning` - Orange warning notifications
- `info` - Blue informational notifications
- `status` - Loading/status notifications
- `revert` - Special revert operations

### Usage via NotificationManager

```javascript
import NotificationManager from '@/managers/core/NotificationManager.js';

const notifier = new NotificationManager();

// Show notification
const toastId = notifier.show('Translation completed', 'success');

// Dismiss specific notification
notifier.dismiss(toastId);

// Dismiss all notifications
notifier.dismissAll();
```

## UI Components

### SelectModeToolbar.vue
Renders the toolbar/overlay when Select Element mode is active. Controlled by the `isSelectModeActive` reactive property.

### TextFieldIcon.vue  
Renders translation icons on text fields. Managed through the `activeIcons` reactive array with absolute positioning.

### DesktopFabMenu.vue
A persistent, vertically draggable floating action button that provides quick access to "Select Element" and "Page Translation" features. It features smart-fading and dynamic menu items based on page state. See [Desktop FAB System](DESKTOP_FAB_SYSTEM.md) for full details.

### MobileSheet.vue
The central UI container for mobile browsers. It provides a touch-friendly "Bottom Sheet" experience with gesture support and dynamic view switching. See [Mobile Support System](MOBILE_SUPPORT.md) for full details.

## Benefits

1. **Style boundary**: Shadow DOM limits CSS conflicts; page-level rules can still affect the host element.
2. **Maintainability**: Centralized UI management simplifies debugging and updates
3. **Consistency**: Uniform notification and UI patterns across the extension
4. **Performance**: Reduced DOM manipulation and optimized rendering
5. **Scalability**: Easy to add new UI components and features
6. **CSS Architecture**: Modern principled CSS with CSS Grid, containment, and safe variable functions
7. **Future-Proof**: SCSS mixins and functions prevent variable interpolation issues

## Integration Points

The system integrates with:
- **Selection Coordinator**: Centralized selection signal management.
- **WindowsManager.js**: For translation windows and icons (now a Subscriber).
- **Desktop FAB System**: For the persistent floating action menu (via `useFabSelection`).
- **Mobile Support System**: For the touch-friendly mobile interface.
- **ErrorHandler.js**: For error notifications and state-aware UI recovery.

## File Structure

```
src/
├── apps/content/
│   ├── ContentApp.vue          # Root UI Host component
│   └── components/             # Sub-components (FAB, Windows, Icons)
├── core/
│   ├── PageEventBus.js         # Event communication system
│   └── managers/core/
│       └── NotificationManager.js # Notification API wrapper
├── features/
│   └── text-selection/
│       └── events/
│           └── SelectionEvents.js # Global coordinator constants
└── apps/content/composables/
    └── useFabSelection.js      # Decoupled UI logic handler
```

## Best Practices

1. Always use `NotificationManager` for notifications instead of direct event emission
2. Use descriptive event names with consistent naming conventions
3. Include all necessary data in event payloads for proper handling
4. Clean up event listeners when components are unmounted
5. Test UI components in various webpage environments
