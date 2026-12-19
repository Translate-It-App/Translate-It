function contexts() {
  window.__translateItFieldNotificationContexts ||= new Map();
  return window.__translateItFieldNotificationContexts;
}

export function setFieldNotificationOwner(toastId, context) {
  if (toastId && context?.owner && context.owner.notificationOperationId) {
    contexts().set(toastId, { ...context, notificationId: toastId });
  }
}

export function clearFieldNotificationOwner(toastId, owner) {
  const current = window.__translateItFieldNotificationContexts?.get(toastId);
  if (current && (!owner || current.owner === owner)) {
    window.__translateItFieldNotificationContexts.delete(toastId);
  }
}

export function getFieldNotificationContextForToast(toastId) {
  const context = window.__translateItFieldNotificationContexts?.get(toastId);
  if (!context || context.owner?.replaced || context.owner?.toastId !== toastId) return null;
  return context;
}
