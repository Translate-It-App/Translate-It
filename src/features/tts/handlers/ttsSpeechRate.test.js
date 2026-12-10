// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  chromium: true,
  sendMessage: vi.fn().mockResolvedValue({ success: true }),
  synthesize: vi.fn(),
  getEdgeVoiceForLanguage: vi.fn().mockResolvedValue('en-US-Voice'),
  manager: {
    createPendingRequestKey: vi.fn(() => ({})),
    getPendingRequest: vi.fn(() => null),
    currentTTSRequest: null,
    setPendingRequest: vi.fn(),
    clearPendingRequest: vi.fn(),
    acquirePlaybackLease: vi.fn().mockResolvedValue('playback-token'),
    commitPlaybackLease: vi.fn().mockResolvedValue(true),
    playFirefoxAudio: vi.fn().mockResolvedValue(undefined),
    notifyTTSEnded: vi.fn().mockResolvedValue(undefined),
    failPlaybackHandoff: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('@/shared/logging/logger.js', () => ({
  getScopedLogger: () => ({ warn: vi.fn(), debug: vi.fn() }),
}));
vi.mock('@/shared/logging/logConstants.js', () => ({
  LOG_COMPONENTS: { TTS: 'tts' },
}));
vi.mock('@/core/browserHandlers.js', () => ({
  isChromium: () => mocks.chromium,
}));
vi.mock('@/features/tts/core/useBrowserAPI.js', () => ({
  initializebrowserAPI: vi.fn(async () => ({
    runtime: { sendMessage: mocks.sendMessage },
  })),
}));
vi.mock('@/features/tts/services/EdgeTTSClient.js', () => ({
  EdgeTTSClient: { synthesize: mocks.synthesize },
}));
vi.mock('@/features/tts/services/TTSLanguageService.js', () => ({
  TTSLanguageService: {
    getEdgeVoiceForLanguage: mocks.getEdgeVoiceForLanguage,
  },
}));
vi.mock('@/features/tts/services/TTSStateManager.js', () => ({
  ttsStateManager: mocks.manager,
}));

import { MessageActions } from '@/shared/messaging/core/MessageActions.js';
import { handleEdgeTTSSpeak } from './handleEdgeTTS.js';
import { handleGoogleTTSSpeak } from './handleGoogleTTS.js';

const request = () => ({
  data: { text: 'test phrase', language: 'en', ttsId: 'rate-id', speechRate: 1.4 },
});

describe('provider speech-rate routing', () => {
  beforeEach(() => {
    mocks.chromium = true;
    mocks.sendMessage.mockReset().mockResolvedValue({ success: true });
    mocks.synthesize.mockReset().mockResolvedValue({
      arrayBuffer: async () => new Uint8Array([1, 2]).buffer,
    });
    mocks.getEdgeVoiceForLanguage.mockReset().mockResolvedValue('en-US-Voice');
    Object.values(mocks.manager).forEach(value => {
      if (vi.isMockFunction(value)) value.mockClear();
    });
    mocks.manager.currentTTSRequest = null;
    mocks.manager.acquirePlaybackLease.mockResolvedValue('playback-token');
    mocks.manager.commitPlaybackLease.mockResolvedValue(true);
    mocks.manager.playFirefoxAudio.mockResolvedValue(undefined);
  });

  it('forwards Google rate to Chromium offscreen without synthesis parameters', async () => {
    await handleGoogleTTSSpeak(request(), { id: 'sender' });

    expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      action: MessageActions.PLAY_OFFSCREEN_AUDIO,
      speechRate: 1.4,
      target: 'offscreen',
    }));
    expect(mocks.synthesize).not.toHaveBeenCalled();
  });

  it('forwards Edge rate to Chromium cached playback and keeps synthesis args unchanged', async () => {
    await handleEdgeTTSSpeak(request(), { id: 'sender' });

    expect(mocks.synthesize).toHaveBeenCalledWith('test phrase', 'en-US-Voice');
    expect(mocks.sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      action: 'playCachedAudio',
      speechRate: 1.4,
      target: 'offscreen',
    }));
  });

  it.each([
    ['Google', handleGoogleTTSSpeak],
    ['Edge', handleEdgeTTSSpeak],
  ])('forwards %s rate in Firefox playback metadata', async (_provider, handler) => {
    mocks.chromium = false;

    await handler(request(), { id: 'sender' });

    expect(mocks.manager.playFirefoxAudio).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ speechRate: 1.4 }),
    );
  });
});
