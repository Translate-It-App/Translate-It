import { afterEach, describe, expect, it } from 'vitest';
import {
  clearFieldNotificationOwner,
  getFieldNotificationContextForToast,
  setFieldNotificationOwner,
} from './fieldNotificationOwnership.js';

describe('Field notification ownership lookup', () => {
  afterEach(() => {
    delete window.__translateItFieldNotificationContexts;
  });

  it('returns only the live matching toast owner and does not clear a replacement', () => {
    const oldOwner = { toastId: 'field-1', replaced: false, notificationOperationId: 'op-1' };
    const oldContext = { documentToken: 'doc', operationId: 'op-1', owner: oldOwner };
    setFieldNotificationOwner('field-1', oldContext);
    expect(getFieldNotificationContextForToast('field-1')).toMatchObject({
      documentToken: 'doc', operationId: 'op-1', notificationId: 'field-1',
    });

    oldOwner.replaced = true;
    expect(getFieldNotificationContextForToast('field-1')).toBeNull();
    const newOwner = { toastId: 'field-1', replaced: false, notificationOperationId: 'op-1' };
    const newContext = { documentToken: 'doc', operationId: 'op-1', owner: newOwner };
    setFieldNotificationOwner('field-1', newContext);
    clearFieldNotificationOwner('field-1', oldOwner);
    expect(getFieldNotificationContextForToast('field-1')?.owner).toBe(newOwner);
  });
});
