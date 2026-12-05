# User Guide

This document provides detailed instructions on how to use **Translate It!** and its various features.

---

## How to Use

### 1. Basic Setup
After installation, pin the extension to your browser toolbar for quick and easy access.

To translate text from a page, select it and then click the extension icon. The popup opens with the selected text as its source and translates it with the popup's current languages and provider. Without a selection, on browser pages, or on sites where the extension is disabled, the popup opens as usual.

### 2. Select Element Mode
To translate any specific part of a web page, you first need to activate `Element Selection` mode. You can do this using one of the following methods:

- Click on the extension icon and select the **Select Element** option.
- Right-click anywhere on the page and choose the option from the **context menu**.
- Use the **keyboard shortcut** (see below).

Once the mode is active, hover over any part of the page to highlight it. Click the highlighted area to instantly translate its content.

### 3. Whole Page Translation from the Context Menu

Right-click anywhere on a web page and choose **Translate This Page**. This uses the Whole Page provider, target language, lazy-loading settings, and token-usage confirmation configured in Options, and includes supported frames in the clicked tab.

While page translation is running or translated content remains, the menu shows **Restore Original Page** instead. Choose it to stop page translation and restore the original content; the menu then returns to **Translate This Page**. The command follows the state of the current tab, including translation or restore triggered from the popup or page controls. Restore remains available for translated tabs after disabling Whole Page Translation or switching to a provider without bulk support.

This menu is enabled by default and shows only one of the two commands at a time. To hide it, turn off **Show in context menu** under **Options → Activation → Whole Page Translation**. The translation command is also hidden when Whole Page Translation is disabled or the Whole Page provider does not support bulk translation. Disabling the extension hides both commands.

### 4. Desktop FAB Menu (Quick Access)
On desktop browsers, a floating action button (FAB) appears on the right side of the page. 
- **Quick Actions:** Hover or click the FAB to access "Select Element", "Page Translation", or "Settings".
- **Dynamic State:** It shows real-time translation progress when a page is being translated.
- **Draggable:** You can drag the FAB vertically to reposition it.
- **Smart Fading:** It fades out when not in use to stay unobtrusive.

### 5. Mobile & Touchscreen Support
The extension is fully compatible with **touchscreen devices** and mobile browsers (like Kiwi, Lemur, and Firefox Android).
- **Bottom Sheet:** Instead of windows/sidepanels, mobile users get a thumb-friendly "Bottom Sheet" at the bottom of the screen.
- **Gestures:** Swipe up to expand the view, or swipe down to dismiss/peek.
- **Touch-Optimized:** All buttons and interaction areas are sized for easy touch access.

### 6. Revert Translations
To undo completed Select Element translations and restore the original text:
- Press `ESC` twice quickly.
- Click the **Revert** button in the extension popup or side panel.

A single `ESC` exits Select Element mode while selecting an element.

---

## ⌨️ Keyboard Shortcuts

We recommend setting shortcuts manually to avoid conflicts with browser or system shortcuts.

### Customize Shortcuts:

- **Chrome:** Go to [`chrome://extensions/shortcuts`](chrome://extensions/shortcuts)
- **Firefox:**
  1. Right-click the extension icon and choose **Manage Extension**.
  2. Click the **gear icon** and select **Manage Extension Shortcuts**.

---

## ⚠️ Known Issues & Limitations

### Bing Translator
**Bing Translate** is generally slow. Additionally, it may encounter issues with complex texts when used in **Select Element** mode.
For Microsoft-based translation, we highly recommend using **Microsoft Translator**, which is significantly faster and offers superior quality.

### Optimization Trade-offs
To minimize API costs and maximize speed, the extension optimizes text before sending it for translation. This may occasionally result in reduced accuracy for complex web pages.
- **Recommendation:** For critical content, we recommend using alternative modes like **Select Text**, or translation via the **Popup** or **Sidepanel** instead of **Select Element**, as these methods preserve more context.

### Regional Restrictions
If you are in a region with restricted internet access (e.g., Iran or China), you will need a VPN to register for and use most AI-based translation services.
