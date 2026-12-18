# Text Field Interaction Feature

## 📋 Overview

The Text Field Interaction feature handles user interactions with text input fields, providing two main functionalities:

1. **Text Field Icon**: Shows a translation icon when users focus on editable text fields
2. **Shortcut**: A configurable shortcut, `Ctrl+Shift+?` by default and disabled by default

## 🏗️ Architecture

### Components
- `TextFieldIcon.vue` - Visual icon component displayed near focused text fields

### Managers  
- `TextFieldIconManager.js` - Manages icon lifecycle, positioning, and events
- `FieldShortcutManager.js` - Handles the configured text-field shortcut

### Composables
- `useTextFieldIcon.js` - Vue composable for icon state management
- `useFieldShortcuts.js` - Vue composable for shortcut handling

### Store
- `textFieldInteraction.js` - Pinia store for feature state management

### Handlers
- `TextFieldHandler.js` - Owns focus, blur, and input listeners for text-field icons
- `TextFieldDoubleClickHandler.js` - Handles text-field double-click interactions

### Strategies
- `strategies/` - `PlatformStrategy.js`, `DefaultStrategy.js`, and site-specific strategies for supported editors

### Utils
- `TextFieldDetector.js` - Classifies text fields
- `PositionCalculator.js` - Calculates icon placement; `ElementAttachment.js` tracks placement and visibility as the field changes

## 🎯 Features

### Text Field Icon
- **Trigger**: Focus on an eligible field schedules icon processing; stale focus work is discarded.
- **Position**: Placed inside the usable visible field area. Multiline fields prefer the bottom inline-end; single-line or short fields prefer a vertically centered inline-end, with direction-aware alternatives. The icon hides if clipping or collisions leave no safe placement, while its attachment remains available for later repositioning.
- **Behavior**: 
  - Input changes reposition the icon after a short debounce.
  - Blur cleanup runs after focus has moved; the icon is retained when focus stays on the field or moves to Translate-It UI.
  - Clickable to trigger translation
  - The icon button supports Enter and Space. Enter in the focused editor does not itself remove the icon; it remains through clearing and subsequent typing while the field remains focused and eligible.

### Text-field shortcut
- **Trigger**: The configured `TEXT_FIELD_SHORTCUT` (default `Ctrl+Shift+?`) in a focused, eligible field, when `ENABLE_SHORTCUT_FOR_TEXT_FIELDS` is enabled.
- **Behavior**:
  - Uses the active selection when present; otherwise uses the full field.
  - Rejects empty or sensitive source and respects feature/exclusion policy.
  - Shares the field translation pipeline with icon activation.

## 🧹 Memory Management

Resources are released by the component or manager that owns them:

### ResourceTracker Integration
- **TextFieldIconManager**: Extends `ResourceTracker`; its cleanup cancels pending icon work and removes icon attachments.
- **TextFieldHandler**: Removes its owned DOM and open-shadow-root listeners and pending timers on deactivation.
- **Icon and shortcut composables/components**: Use `ResourceTracker` for owned event listeners and component timeouts.

### Automatic Cleanup
- **Handler deactivation**: Removes the handler's listeners and pending timers and cancels pending icon operations.
- **Manager cleanup**: Cancels pending operations, detaches icon attachments, and removes active icons. Disabling the text-field setting invokes this cleanup.
- **Component teardown**: Tracked component resources are released when the component unmounts. This is not a blanket guarantee for resources owned by other subsystems.

## 🔧 Configuration

The feature respects these configuration flags:
- `EXTENSION_ENABLED` - Overall extension enable/disable
- `TRANSLATE_ON_TEXT_FIELDS` - Text Field Icon feature toggle
- `ENABLE_SHORTCUT_FOR_TEXT_FIELDS` - Shortcut enablement (disabled by default)
- `TEXT_FIELD_SHORTCUT` - Configured shortcut (default `Ctrl+Shift+?`)

## 🚀 Integration

This feature integrates with:
- **Selection Coordinator**: Broadcasts `GLOBAL_SELECTION_CHANGE` on double-click to sync with FAB and TTS.
- **Translation System**: Sends text for translation processing
- **Windows Manager**: Displays translation results
- **Error Management**: Handles and reports errors
- **Settings Storage**: Respects user preferences
- **UI Host System**: Renders components in shadow DOM


## 📱 Platform Support

- **Chrome MV3** - Full support including icon positioning
- **Firefox MV3** - Full support with compatibility layer
- **Cross-platform** - Handles different operating systems (Ctrl vs Cmd keys)

## 🎨 Styling

- Uses extension's theme system
- Respects user's accessibility preferences
- High contrast mode support
- Reduced motion support for animations
- Responsive design for different screen sizes

## 🧪 Testing

Testing considerations:
- Focus/blur event handling
- Keyboard shortcut detection
- Icon positioning calculations
- Cross-browser compatibility
- Error handling scenarios
- Performance with many text fields
