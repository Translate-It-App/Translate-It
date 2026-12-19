const listeners = new Set();
const queue = new Map();

export function publishFieldNotification(data, sourceFrameId) {
  const now = Date.now();
  for (const [queuedKey, queued] of queue) {
    if (queued.expiresAt + 10_000 <= now) queue.delete(queuedKey);
  }
  if (!Number.isFinite(data.expiresAt) || data.expiresAt <= now) return { success: true, stale: true };
  const key = `${sourceFrameId}:${data.documentToken}:${data.operationId}`;
  const current = queue.get(key);
  if (current && data.revision < current.data.revision) return { success: true, stale: true };
  if (current && data.revision === current.data.revision) {
    if (JSON.stringify(data) !== JSON.stringify(current.data)) return { success: false };
    listeners.forEach(listener => listener(current));
    return { success: true, stale: true, queued: listeners.size === 0 };
  }
  if (!current || data.revision > current.data.revision) {
    queue.set(key, { data, expiresAt: data.expiresAt });
    if (queue.size > 500) queue.delete(queue.keys().next().value);
  }
  const item = queue.get(key);
  listeners.forEach(listener => listener(item));
  return { success: true, queued: listeners.size === 0 };
}

export function subscribeFieldNotifications(listener) {
  listeners.add(listener);
  // Only cleanup can be replayed without Background rechecking the source document.
  for (const item of queue.values()) {
    if (item.data.kind === 'dismiss') listener(item);
  }
  return () => listeners.delete(listener);
}

export function clearFieldNotificationQueue() {
  queue.clear();
}
