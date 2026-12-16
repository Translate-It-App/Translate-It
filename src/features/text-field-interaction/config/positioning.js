/**
 * Text Field Icon Advanced Configuration
 * Configuration for smart positioning and appearance of text field translation icons
 */

export const textFieldIconConfig = {
  positioning: {
    // Positioning mode: 'fixed' (relative to viewport) or 'absolute' (relative to document)
    // Note: 'absolute' doesn't work well in Shadow DOM, keeping 'fixed' for now
    defaultPositioningMode: 'fixed',

    // Distance from target element (pixels)
    elementMargin: 4,

    // Collision detection settings
    collision: {
      enabled: true,
      overlapThreshold: 0.3, // 30% overlap triggers collision
    }
  },
  
  // Icon appearance settings
  appearance: {
    defaultSize: 'medium', // small, medium, large
    sizes: {
      small: { width: 24, height: 24, iconSize: 14 },
      medium: { width: 28, height: 28, iconSize: 16 },
      large: { width: 32, height: 32, iconSize: 18 }
    }
  },
  
  // Animation settings
  animation: {
    enabled: true,
    duration: 200,
    easing: 'ease-in-out',
    positionTransition: {
      duration: 200,
      easing: 'ease-out'
    }
  },
  
  // Responsive behavior
  responsive: {
    mobile: {
      sizeMultiplier: 1.2 // 20% larger on mobile
    },
    
    // Breakpoints
    mobileBreakpoint: 768
  },
  
  // Attachment system settings
  attachment: {
    // Observer settings
    resizeObserver: {
      enabled: true
    },
    intersectionObserver: {
      enabled: true
    }
  },
  
  // Performance settings
  performance: {
    maxActiveIcons: 5, // Limit concurrent icons
    cleanupDelay: 100, // Delay before cleanup (ms)
    debounceUpdates: true
  },
  
  // Element detection settings
  detection: {
    // WYSIWYG editor selectors
    wysiwyg: {
      selectors: [
        '.ql-editor',           // Quill
        '.tox-edit-area',       // TinyMCE
        '.cke_contents',        // CKEditor
        '.fr-element',          // Froala
        '.DraftEditor-root',    // Draft.js
        '.ProseMirror'          // ProseMirror
      ]
    },
    
    // Authentication field keywords to exclude
    authKeywords: [
      'email', 'mail', 'username', 'user', 'login', 'signin',
      'password', 'pass', 'pwd', 'auth', 'credential',
      'account', 'register', 'signup'
    ]
  }
};

export default textFieldIconConfig;
