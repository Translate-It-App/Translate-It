// src/core/contextErrorHandler.js
// Specialized handler for context errors to prevent circular dependencies
import { getScopedLogger } from "@/shared/logging/logger.js";
import { LOG_COMPONENTS } from "@/shared/logging/logConstants.js";
import NotificationManager from "@/core/managers/core/NotificationManager.js";
import {
  contextState,
  isPermanentContextInvalidation,
  getActiveEnvironment,
  ENVIRONMENTS,
} from "./contextCore.js";

const logger = getScopedLogger(LOG_COMPONENTS.CORE, "ContextErrorHandler");
const notificationManager = new NotificationManager();

/**
 * Extracts a technical reason from a context-related error.
 * Used for detailed logging and debugging.
 * 
 * @param {Error|string} error - The error to analyze
 * @returns {string} Technical reason for the error
 * @private
 */
function getContextErrorReason(error) {
  const msg = String(error?.message || error || '').toLowerCase();
  if (msg.includes("extension context invalidated")) return "Extension reloaded";
  if (msg.includes("message channel closed")) return "Message channel closed";
  if (msg.includes("receiving end does not exist")) return "Background script unavailable";
  if (msg.includes("page moved to cache")) return "Page cached by browser";
  if (msg.includes("could not establish connection")) return "Connection failed";
  if (msg.includes("message port closed")) return "Message port closed";
  return "Unknown context issue";
}

/**
 * Centralized handler for context errors.
 * Logs the error with appropriate metadata and shows notifications based on the environment.
 * 
 * @param {Error|string} error - The context error to handle
 * @param {string} [context="unknown"] - Where the error occurred (e.g. "storage:init")
 * @param {Object} [options={}] - Handling configuration
 * @param {boolean} [options.silent=true] - Whether to suppress the error after handling
 * @param {boolean} [options.notifyUser=false] - Whether to notify the user about permanent invalidation
 * @param {Function} [options.fallbackAction=null] - Optional callback to execute
 * @param {string} [options.operationId=null] - ID of the cancelled operation
 * @returns {Object} Result indicating if the error was handled {handled: true, silent}
 */
export function handleContextError(error, context = "unknown", options = {}) {
  const {
    silent = true,
    fallbackAction = null,
    notifyUser = false,
  } = options;

  const isPermanentInvalidation = isPermanentContextInvalidation(error);

  // Transport failures are context-adjacent, but do not poison live contexts.
  if (isPermanentInvalidation) {
    contextState.isInvalidated = true;
    if (typeof window !== "undefined") {
      window.dispatchEvent(new window.Event("translate-it-context-invalidated"));
    }
  }

  const message = error?.message || error;
  const reason = getContextErrorReason(error);
  const env = getActiveEnvironment();

  logger.debug(`Extension context error in ${env}:${context}`, {
    env,
    context,
    reason,
    originalError: message,
  });

  // Reuse the stable notification ID so the notification host can deduplicate it.
  if (notifyUser && env === ENVIRONMENTS.CONTENT && isPermanentInvalidation) {
    notificationManager.show(
      "Extension updated or reloaded. Please refresh the page to continue.",
      "warning",
      5000,
      { id: "extension-update-warning", persistent: false, topFrame: true }
    );
  }

  // Execute optional fallback logic
  if (fallbackAction && typeof fallbackAction === "function") {
    try { 
      fallbackAction(); 
    } catch {
      // Ignore fallback errors
    }
  }

  return { handled: true, silent };
}
