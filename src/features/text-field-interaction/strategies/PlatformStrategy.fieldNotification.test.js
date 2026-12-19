import { describe, expect, it, vi } from 'vitest';
import PlatformStrategy from './PlatformStrategy.js';

describe('PlatformStrategy Field warning presentation', () => {
  it('routes the single safe warning through the owned notification and suppresses duplicate ErrorHandler toast', () => {
    const notificationContext = {
      documentToken: 'doc',
      operationId: 'op',
      notificationId: 'field-op',
      owner: { notificationRevision: 0 },
    };
    const notifier = {
      setFieldNotificationContext: vi.fn(),
      update: vi.fn(),
      show: vi.fn(),
    };
    const errorHandler = { handle: vi.fn() };
    const strategy = new PlatformStrategy(notifier, errorHandler);

    strategy.handleFieldError('FIELD_NOT_FOUND', 'Example', notificationContext);

    expect(notifier.update).toHaveBeenCalledWith(
      'field-op',
      'لطفا روی فیلد متن Example کلیک کنید',
      { type: 'warning', duration: 4000 },
    );
    expect(notifier.setFieldNotificationContext).toHaveBeenNthCalledWith(1, notificationContext);
    expect(notifier.setFieldNotificationContext).toHaveBeenNthCalledWith(2, null);
    expect(notifier.show).not.toHaveBeenCalled();
    expect(errorHandler.handle).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ showToast: false }));
  });
});
