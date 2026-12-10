// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  google: vi.fn().mockResolvedValue({ success: true }),
  edge: vi.fn().mockResolvedValue({ success: true }),
  ended: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ debug: vi.fn(), warn: vi.fn() }),
}));
vi.mock('@/shared/logging/logConstants.js', () => ({
  LOG_COMPONENTS: { TTS: 'tts' },
}));
vi.mock('@/features/tts/handlers/handleGoogleTTS.js', () => ({
  handleGoogleTTSSpeak: mocks.google,
}));
vi.mock('@/features/tts/handlers/handleEdgeTTS.js', () => ({
  handleEdgeTTSSpeak: mocks.edge,
}));
vi.mock('@/features/tts/services/TTSStateManager.js', () => ({
  ttsStateManager: { notifyTTSEnded: mocks.ended },
}));

import { ttsQueueManager } from './TTSQueueManager.js';

describe('TTSQueueManager speech rate session snapshot', () => {
  afterEach(() => {
    ttsQueueManager.reset();
    mocks.google.mockClear().mockResolvedValue({ success: true });
    mocks.edge.mockClear().mockResolvedValue({ success: true });
  });

  it('retains the original session rate across every chunk', async () => {
    const text = `${'a'.repeat(110)}. ${'b'.repeat(110)}.`;
    const sessionMessage = {
      data: { ttsId: 'session-rate', speechRate: 1.4 },
    };

    await ttsQueueManager.start(text, 'en', 'google', sessionMessage, { id: 'sender' });
    await ttsQueueManager.playNext();

    expect(mocks.google).toHaveBeenCalledTimes(2);
    expect(mocks.google.mock.calls.map(([message]) => message.data.speechRate)).toEqual([1.4, 1.4]);
    expect(sessionMessage.data.speechRate).toBe(1.4);
  });
});
