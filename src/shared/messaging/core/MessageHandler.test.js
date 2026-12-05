// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MessageHandler } from './MessageHandler.js';
import browser from 'webextension-polyfill';

// Mock browser
vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn()
      }
    }
  }
}));

describe('MessageHandler', () => {
  let handler;

  beforeEach(() => {
    vi.clearAllMocks();
    handler = new MessageHandler();
  });

  describe('Registration', () => {
    it('should register and retrieve handlers', () => {
      const mockHandler = vi.fn();
      handler.registerHandler('TEST_ACTION', mockHandler);
      
      expect(handler.getHandlerForMessage('TEST_ACTION')).toBe(mockHandler);
    });

    it('should unregister handlers', () => {
      const mockHandler = vi.fn();
      handler.registerHandler('TEST_ACTION', mockHandler);
      handler.unregisterHandler('TEST_ACTION');
      
      expect(handler.getHandlerForMessage('TEST_ACTION')).toBeNull();
    });
  });

  describe('Message Routing', () => {
    it('should route message to correct synchronous handler', () => {
      const mockHandler = vi.fn().mockReturnValue({ success: true });
      const sendResponse = vi.fn();
      handler.registerHandler('SYNC_ACTION', mockHandler);
      
      const result = handler._handleMessage(
        { action: 'SYNC_ACTION', messageId: '123' },
        { id: 'sender' },
        sendResponse
      );

      expect(mockHandler).toHaveBeenCalled();
      expect(sendResponse).toHaveBeenCalledWith({ success: true });
      expect(result).toBe(false); // Synchronous
    });

    it('should handle promise-based async handlers', async () => {
      const mockHandler = vi.fn().mockResolvedValue({ success: true, data: 'async' });
      const sendResponse = vi.fn();
      handler.registerHandler('ASYNC_ACTION', mockHandler);
      
      const result = handler._handleMessage(
        { action: 'ASYNC_ACTION', messageId: 'msg-async' },
        { id: 'sender' },
        sendResponse
      );

      expect(result instanceof Promise).toBe(true); // Indicates async response via Promise
      
      // Wait for the promise in handler to resolve
      const response = await result;
      
      expect(response).toEqual({ success: true, data: 'async' });
    });

    it('returns additive canonical error details when an async handler rejects', async () => {
      const error = Object.assign(new Error('Provider unavailable'), {
        type: 'API_ERROR',
        statusCode: 503,
        code: 'UPSTREAM_FAILURE',
        cause: new Error('private cause'),
        arbitrary: { ignored: true },
      });
      const mockHandler = vi.fn().mockRejectedValue(error);
      handler.registerHandler('ASYNC_FAILURE', mockHandler);

      const response = await handler._handleMessage(
        { action: 'ASYNC_FAILURE', messageId: 'msg-error' },
        { id: 'sender' },
        vi.fn()
      );

      expect(response).toMatchObject({
        success: false,
        messageId: 'msg-error',
        error: {
          message: 'Provider unavailable',
          type: 'API_ERROR',
          statusCode: 503,
          code: 'UPSTREAM_FAILURE',
        },
        errorDetails: {
          message: 'Provider unavailable',
          type: 'API_ERROR',
          statusCode: 503,
          code: 'UPSTREAM_FAILURE',
        },
      });
      expect(response.error).not.toHaveProperty('cause');
      expect(response.error).not.toHaveProperty('arbitrary');
      expect(response.errorDetails).not.toHaveProperty('cause');
      expect(response.errorDetails).not.toHaveProperty('arbitrary');
    });

    it('should handle handlers that return true for manual async response', () => {
      const mockHandler = vi.fn().mockReturnValue(true);
      handler.registerHandler('MANUAL_ASYNC', mockHandler);
      const result = handler._handleMessage(
        { action: 'MANUAL_ASYNC', messageId: '123' },
        {},
        vi.fn()
      );

      expect(result).toBe(true);
    });

    it('should return false if no handler is registered', () => {
      const result = handler._handleMessage({ action: 'UNKNOWN' }, {}, vi.fn());
      expect(result).toBe(false);
    });
  });

  describe('Lifecycle', () => {
    it('should add listener on listen()', () => {
      handler.listen();
      expect(browser.runtime.onMessage.addListener).toHaveBeenCalled();
      expect(handler.isListenerActive).toBe(true);
    });

    it('should remove listener on stopListening()', () => {
      handler.listen();
      handler.stopListening();
      expect(browser.runtime.onMessage.removeListener).toHaveBeenCalled();
      expect(handler.isListenerActive).toBe(false);
    });
  });
});
