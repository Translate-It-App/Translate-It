/**
 * Sender checks for window messages between the frames of a page.
 *
 * They compare windows because supported iframes can have any origin, including
 * the opaque one of a sandboxed frame. They tell which frame a message came
 * from, not that the extension sent it: page scripts share the same windows.
 */

/** True when the sender is embedded directly in this window. */
export function isChildFrame(source) {
  return source !== window && source?.parent === window;
}

/** True when the sender is embedded in this window at any depth. */
export function isDescendantFrame(source) {
  let frame = source;
  while (frame && frame !== frame.parent) {
    frame = frame.parent;
    if (frame === window) return true;
  }
  return false;
}

/** True when the sender is the window that embeds this one. */
export function isParentFrame(source) {
  return source !== window && source === window.parent;
}
