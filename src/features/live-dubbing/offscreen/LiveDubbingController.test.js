// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { LiveDubbingController } from './LiveDubbingController.js';
import { LiveDubbingAudioEngine } from './LiveDubbingAudioEngine.js';
import { PcmOutputPlayer } from './PcmOutputPlayer.js';
import {
  LIVE_DUBBING_ACTIONS,
  LIVE_DUBBING_AUDIO_MODES,
  LIVE_DUBBING_INTERNAL_STATUS,
  LIVE_DUBBING_STATUS,
  LIVE_DUBBING_STOP_TIMEOUT,
} from '../constants.js';

class FakeTrack {
  constructor({ readyState = 'live' } = {}) {
    this.kind = 'audio';
    this.readyState = readyState;
    this.listeners = new Map();
    this.stop = vi.fn(() => {
      this.readyState = 'ended';
    });
  }

  addEventListener(type, handler) {
    this.listeners.set(type, handler);
  }

  removeEventListener(type, handler) {
    if (this.listeners.get(type) === handler) this.listeners.delete(type);
  }

  end() {
    this.readyState = 'ended';
    this.listeners.get('ended')?.();
  }
}

function createStream(track) {
  return {
    getAudioTracks: () => [track],
    getTracks: () => [track],
  };
}

function createOriginalAudioContext() {
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const gain = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    gain: { setValueAtTime: vi.fn(), value: 0 },
  };
  return {
    createMediaStreamSource: vi.fn(() => source),
    createGain: vi.fn(() => gain),
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
}

describe('LiveDubbingController', () => {
  it('emits generation-zero START timing independently from provider fencing', () => {
    let now = 100;
    const logger = { isDebugEnabled: () => true, debug: vi.fn() };
    const controller = new LiveDubbingController({ logger, performanceNow: () => now });
    const session = { providerId: 'gemini', providerGeneration: 4,
      timing: { operation: 'start', generation: 0, startedAt: 70 } };

    controller._logOperationTiming(session, 'provider_ready', 'success', 3);
    now = 101.6;
    controller._logOperationTiming(session, 'provider_ready', 'success', 4);

    expect(logger.debug).toHaveBeenCalledTimes(1);
    expect(logger.debug).toHaveBeenCalledWith(
      'Live dubbing timing | provider=gemini | operation=start | generation=0 | stage=provider_ready | durationMs=32 | outcome=success',
    );
    expect(logger.debug.mock.calls[0]).toHaveLength(1);
    expect(typeof logger.debug.mock.calls[0][0]).toBe('string');
  });

  it('does not read the clock or log timing unless component debug is enabled', () => {
    const performanceNow = vi.fn(() => 10);
    const logger = { isDebugEnabled: () => false, debug: vi.fn() };
    const controller = new LiveDubbingController({ logger, performanceNow });
    const session = { providerId: 'openai', providerGeneration: 2,
      timing: { operation: 'start', generation: 0, startedAt: controller._timingNow() } };

    controller._logOperationTiming(session, 'provider_ready', 'success', 2);

    expect(performanceNow).not.toHaveBeenCalled();
    expect(logger.debug).not.toHaveBeenCalled();
  });

  it('keeps consecutive resume timings generation-scoped across failure, cancellation, and stale completion', () => {
    let now = 100;
    const logger = { isDebugEnabled: () => true, debug: vi.fn() };
    const controller = new LiveDubbingController({ logger, performanceNow: () => now });
    const session = { providerId: 'openai', providerGeneration: 5, mediaSequence: 11,
      timing: { operation: 'resume', generation: 11, startedAt: 80 } };
    expect(session.timing.generation).toBe(session.mediaSequence);

    now = 110;
    controller._logOperationTiming(session, 'provider_ready', 'failure', 5);
    session.providerGeneration = 6;
    session.mediaSequence = 12;
    session.timing = { operation: 'resume', generation: session.mediaSequence, startedAt: 110 };
    expect(session.timing.generation).toBe(session.mediaSequence);
    now = 125;
    controller._logOperationTiming(session, 'provider_ready', 'cancelled', 6);
    controller._logOperationTiming(session, 'provider_ready', 'success', 5);
    now = 130;
    controller._logOperationTiming(session, 'provider_ready', 'success', 6);

    expect(logger.debug.mock.calls).toEqual([
      ['Live dubbing timing | provider=openai | operation=resume | generation=11 | stage=provider_ready | durationMs=30 | outcome=failure'],
      ['Live dubbing timing | provider=openai | operation=resume | generation=12 | stage=provider_ready | durationMs=15 | outcome=cancelled'],
      ['Live dubbing timing | provider=openai | operation=resume | generation=12 | stage=provider_ready | durationMs=20 | outcome=success'],
    ]);
  });

  it('logs Gemini first audio under the timing generation, not the provider fence', () => {
    let now = 40;
    const logger = { isDebugEnabled: () => true, debug: vi.fn() };
    const controller = new LiveDubbingController({ logger, performanceNow: () => now });
    vi.spyOn(controller, '_isCurrentProvider').mockReturnValue(true);
    vi.spyOn(controller, '_isCurrentSession').mockReturnValue(true);
    vi.spyOn(controller, '_markMilestone').mockImplementation(() => {});
    const session = {
      providerId: 'gemini', providerGeneration: 9, setupComplete: true,
      mediaAdmissionClosed: false, outputEpoch: 1, outputSequence: 0,
      timing: { operation: 'resume', generation: 12, startedAt: 20 },
      metrics: { outputChunks: 0, outputBytes: 0, outputSafetyDrops: 0 },
      telemetry: { translatedAudioChunks: 0, outputSafetyDrops: 0 },
      audioEngine: { enqueuePcm16: vi.fn(() => ({ accepted: true })) },
    };

    now = 61;
    controller._handleProviderAudio(session, 9, new Uint8Array([1]));
    now = 62;
    controller._handlePlaybackAccepted(session, { accepted: false });
    expect(logger.debug).toHaveBeenCalledTimes(1);
    controller._handlePlaybackAccepted(session, { accepted: true });

    expect(logger.debug.mock.calls).toEqual([
      ['Live dubbing timing | provider=gemini | operation=resume | generation=12 | stage=first_audio_received | durationMs=41 | outcome=success'],
      ['Live dubbing timing | provider=gemini | operation=resume | generation=12 | stage=playback_accepted | durationMs=42 | outcome=success'],
    ]);
  });

  it.each([
    ['provider_creation', 'provider_creation'],
    ['media_gate', 'media_gate'],
    ['provider_bootstrap', 'provider_bootstrap'],
    ['provider_connection', 'provider_connection'],
    ['audio_output_reset', 'audio_output_reset'],
  ])('logs the actual %s failure stage without private values', async (failureStage, expectedStage) => {
    const logger = { debug: vi.fn() };
    const track = new FakeTrack();
    const inputPipeline = { start: vi.fn(async () => {}), stop: vi.fn(async () => {}),
      pauseInput: vi.fn(async () => {}), resumeInput: vi.fn(async () => {}) };
    const outputPlayer = { start: vi.fn(async () => {}), stop: vi.fn(async () => {}),
    };
    const controller = new LiveDubbingController({
      logger,
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipelineFactory: vi.fn(options => { inputPipeline.onFrame = options.onFrame; return inputPipeline; }),
      outputPlayerFactory: vi.fn(() => outputPlayer),
      requestBootstrap: vi.fn(async () => {
        if (failureStage === 'provider_bootstrap') {
          throw Object.assign(new Error('seed credential'), { code: 'SAFE_PROVIDER_CODE' });
        }
        return { success: true, providerId: 'gemini', targetLanguage: 'fr', bootstrap: { token: 'seed credential' } };
      }),
      providerClientFactory: vi.fn(options => {
        if (failureStage === 'provider_creation') {
          throw Object.assign(new Error('seed stream ID'), { code: 'SAFE_PROVIDER_CODE' });
        }
        return { connect: vi.fn(async () => {
          options.callbacks.onSetupComplete();
          if (failureStage === 'provider_connection') {
            throw Object.assign(new Error('private response body'), { code: 'SAFE_PROVIDER_CODE' });
          }
        }), dispose: vi.fn(async () => {}) };
      }),
    });
    controller.prepare('failure-session', 'gemini', 'fr', 0, { synchronizeMedia: true });
    await controller.consume('failure-session', 'gemini', 'stream', 1);
    const session = controller.currentSession;
    await controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1);
    if (failureStage === 'media_gate') {
      session.audioEngine.setPlaybackMuted = vi.fn(() => false);
    }
    if (failureStage === 'audio_output_reset') {
      session.audioEngine.resetOutputEpochAndWait = vi.fn(async () => {
        throw Object.assign(new Error('seed URL https://private.invalid'), { code: 'SAFE_PROVIDER_CODE' });
      });
    }
    await controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 2, 'rotation');
    const failures = logger.debug.mock.calls.filter(([message]) => message.startsWith('Live dubbing media resume failed'));
    const code = ['provider_bootstrap', 'media_gate'].includes(failureStage)
      ? 'LIVE_DUBBING_MEDIA_RESUME_FAILED' : 'SAFE_PROVIDER_CODE';
    expect(failures).toEqual([[`Live dubbing media resume failed | mediaSequence=2 | providerGeneration=2 | stage=${expectedStage} | outcome=${failureStage === 'media_gate' || failureStage === 'audio_output_reset' ? 'terminal' : 'failed'} | errorCode=${code}`]]);
    const serialized = JSON.stringify(failures);
    expect(failures.every(call => call.length === 1 && typeof call[0] === 'string')).toBe(true);
    expect(serialized).not.toContain('[object Object]');
    for (const secret of ['private response body', 'seed transcript', 'seed URL', 'seed credential', 'seed stream ID']) {
      expect(serialized).not.toContain(secret);
    }
    await controller.dispose(session.sessionId, session.providerId);
  });

  it('does not require pipelines from nested audio options alone', () => {
    const controller = new LiveDubbingController({
      inputPipelineOptions: { audioWorkletNodeFactory: vi.fn() },
      outputPlayerOptions: { audioWorkletNodeFactory: vi.fn() },
    });

    expect(controller.pipelineRequired).toBe(false);
  });

  it.each([LIVE_DUBBING_AUDIO_MODES.PCM, LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM])(
    'passes pre-engine volume to the %s audio engine',
    async audioMode => {
      const track = new FakeTrack();
      const controller = new LiveDubbingController({
        mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
        providerRegistry: { getAudioMode: vi.fn(() => audioMode) },
        audioContextFactory: vi.fn(async () => createOriginalAudioContext()),
        inputPipeline: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) },
        outputPlayer: {
          start: vi.fn(async () => {}),
          stop: vi.fn(async () => {}),
          clear: vi.fn(),
        },
      });

      controller.prepare('session-1', 'gemini', null, 0);
      expect(controller.setOriginalVolume('session-1', 'gemini', 0.4, 0)).toEqual({
        success: true,
        sessionId: 'session-1',
        providerId: 'gemini',
        eventSequence: 0,
        status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
        originalVolume: 0.4,
      });
      await controller.consume('session-1', 'gemini', 'stream-secret', 1);

      await vi.waitFor(() => expect(controller.currentSession.audioEngine.originalVolume).toBe(0.4));
      await controller.dispose('session-1', 'gemini');
    },
  );

  it('seeds the PCM audio engine with the PREPARE dubbed volume', async () => {
    const track = new FakeTrack();
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      providerRegistry: { getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.PCM) },
      audioContextFactory: vi.fn(async () => createOriginalAudioContext()),
      inputPipeline: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) },
      outputPlayer: {
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        clear: vi.fn(),
      },
    });

    controller.prepare('session-1', 'gemini', null, 0, { dubbedVolume: 0.3 });
    expect(controller.currentSession.dubbedVolume).toBe(0.3);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);

    // Constructor-seeded: the engine graph starts at 0.3, never observes 1.
    const engine = controller.currentSession.audioEngine;
    expect(engine).not.toBeNull();
    expect(engine.getDubbedVolume()).toBe(0.3);
    await vi.waitFor(() => expect(controller.currentSession.dubbedVolume).toBe(0.3));
    expect(controller.currentSession.audioEngine).toBe(engine);

    await controller.dispose('session-1', 'gemini');
  });

  it('applies the latest dubbed volume when a newer SET arrives during startup', async () => {
    const track = new FakeTrack();
    let resolveInputStart;
    const inputStarted = new Promise(resolve => {
      resolveInputStart = resolve;
    });
    const outputPlayer = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      clear: vi.fn(),
      setVolume: vi.fn(),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      providerRegistry: { getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.PCM) },
      audioContextFactory: vi.fn(async () => createOriginalAudioContext()),
      inputPipeline: {
        start: vi.fn(() => inputStarted),
        stop: vi.fn(async () => {}),
      },
      outputPlayer,
    });

    controller.prepare('session-1', 'gemini', null, 0, { dubbedVolume: 0.3 });
    const consumePromise = controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await vi.waitFor(() => expect(controller.currentSession.audioEngine).not.toBeNull());
    const pendingEngine = controller.currentSession.audioEngine;
    // Engine construction captured the PREPARE value.
    expect(pendingEngine.getDubbedVolume()).toBe(0.3);

    // Newer SET while the core path is not ready: store-only, engine untouched.
    expect(controller.setDubbedVolume('session-1', 'gemini', 0.6, 1)).toMatchObject({
      success: true,
      dubbedVolume: 0.6,
    });
    expect(controller.currentSession.dubbedVolume).toBe(0.6);
    expect(pendingEngine.getDubbedVolume()).toBe(0.3);

    resolveInputStart();
    await expect(consumePromise).resolves.toMatchObject({
      success: true,
      ack: 'MEDIA_ACQUIRED',
    });

    // Deferred realization applies the latest session value, not the stale
    // constructor one; the player gain ends at 0.6.
    await vi.waitFor(() => expect(controller.currentSession.audioEngine.getDubbedVolume()).toBe(0.6));
    expect(controller.currentSession.dubbedVolume).toBe(0.6);
    expect(controller.currentSession.audioEngine).toBe(pendingEngine);
    expect(outputPlayer.setVolume).toHaveBeenCalledWith(0.6);
    expect(outputPlayer.setVolume.mock.calls.at(-1)[0]).toBe(0.6);

    await controller.dispose('session-1', 'gemini');
  });

  it('keeps the default full-gain dubbed path unchanged without a configured volume', async () => {
    const track = new FakeTrack();
    const outputPlayer = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      clear: vi.fn(),
      setVolume: vi.fn(),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      providerRegistry: { getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.PCM) },
      audioContextFactory: vi.fn(async () => createOriginalAudioContext()),
      inputPipeline: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) },
      outputPlayer,
    });

    controller.prepare('session-1', 'gemini', null, 0);
    expect(controller.currentSession.dubbedVolume).toBe(1);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);

    const engine = controller.currentSession.audioEngine;
    expect(engine.getDubbedVolume()).toBe(1);
    // Deferred apply early-returns at full gain; the only player gain write
    // is the engine-startup threading of the constructor value.
    await vi.waitFor(() => expect(controller.currentSession.audioPathReady).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(controller.currentSession.dubbedVolume).toBe(1);
    expect(engine.getDubbedVolume()).toBe(1);
    expect(outputPlayer.setVolume).toHaveBeenCalledWith(1);

    await controller.dispose('session-1', 'gemini');
  });

  it('keeps PCM capture ready when deferred original audio fails', async () => {
    const track = new FakeTrack();
    const notify = vi.fn();
    const provider = {
      connect: vi.fn(async () => provider.onSetupComplete()),
      close: vi.fn(),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      providerRegistry: { getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.PCM) },
      inputPipeline: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) },
      outputPlayer: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), clear: vi.fn() },
      audioContextFactory: vi.fn(async () => {
        throw new Error('ctx boom');
      }),
      providerClient: provider,
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'en',
        bootstrap: { accessToken: 'test-token' },
      }),
      notify,
    });

    controller.prepare('session-1', 'gemini', 'en', 0);
    expect(controller.setOriginalVolume('session-1', 'gemini', 0.6, 0)).toMatchObject({
      success: true,
      originalVolume: 0.6,
    });

    const consumed = await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    expect(consumed).toMatchObject({
      success: true,
      ack: 'MEDIA_ACQUIRED',
      audioPathReady: true,
    });
    const session = controller.currentSession;
    expect(session.status).toBe(LIVE_DUBBING_STATUS.CONNECTING_PROVIDER);
    expect(session.lastError).toBeNull();
    await vi.waitFor(() => expect(controller.currentSession.originalVolume).toBe(0));
    await vi.waitFor(() => expect(controller.currentSession.audioEngine.getOriginalVolume()).toBe(0));
    expect(track.readyState).toBe('live');
    expect(track.stop).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();

    await expect(controller.connectProvider('session-1', 'gemini', 'en', 2)).resolves.toMatchObject({
      success: true,
      ack: 'PROVIDER_READY',
    });
    expect(controller.currentSession.status).toBe(LIVE_DUBBING_STATUS.RUNNING);

    await controller.dispose('session-1', 'gemini');
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('keeps media-stream capture ready when deferred original audio fails', async () => {
    const track = new FakeTrack();
    const stream = createStream(track);
    const notify = vi.fn();
    const logger = { isDebugEnabled: () => true, debug: vi.fn(), warn: vi.fn() };
    const clients = [];
    let providerCallbacks;
    const registry = {
      create: vi.fn((providerId, options) => {
        providerCallbacks = options.callbacks;
        const client = {
          connect: vi.fn(async () => providerCallbacks.onSetupComplete()),
          dispose: vi.fn(async () => {}),
        };
        clients.push(client);
        return client;
      }),
      getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM),
    };
    const controller = new LiveDubbingController({
      logger,
      performanceNow: () => 100,
      mediaDevices: { getUserMedia: vi.fn(async () => stream) },
      providerRegistry: registry,
      audioContextFactory: vi.fn(async () => {
        throw new Error('ctx boom');
      }),
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'en',
        bootstrap: { accessToken: 'test-token' },
      }),
      notify,
    });

    controller.prepare('session-1', 'gemini', 'en', 0);
    expect(controller.setOriginalVolume('session-1', 'gemini', 0.6, 0)).toMatchObject({
      success: true,
      originalVolume: 0.6,
    });

    const consumed = await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    expect(consumed).toMatchObject({
      success: true,
      ack: 'MEDIA_ACQUIRED',
      audioPathReady: true,
    });
    const session = controller.currentSession;
    expect(session.status).toBe(LIVE_DUBBING_STATUS.CONNECTING_PROVIDER);
    expect(session.lastError).toBeNull();
    await vi.waitFor(() => expect(controller.currentSession.originalVolume).toBe(0));
    await vi.waitFor(() => expect(controller.currentSession.audioEngine.getOriginalVolume()).toBe(0));
    expect(track.readyState).toBe('live');
    expect(track.stop).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();

    await expect(controller.connectProvider('session-1', 'gemini', 'en', 2)).resolves.toMatchObject({
      success: true,
      ack: 'PROVIDER_READY',
    });
    expect(controller.currentSession.status).toBe(LIVE_DUBBING_STATUS.RUNNING);
    expect(controller.currentSession.timing.generation).toBe(0);
    expect(registry.create.mock.calls.at(-1)[1]).toMatchObject({
      timingOperation: 'start', timingGeneration: 0,
    });
    expect(logger.debug.mock.calls.filter(([line]) => line.startsWith('Live dubbing timing | '))).toEqual([
      ['Live dubbing timing | provider=gemini | operation=start | generation=0 | stage=bootstrap_request | durationMs=0 | outcome=success'],
      ['Live dubbing timing | provider=gemini | operation=start | generation=0 | stage=provider_ready | durationMs=0 | outcome=success'],
    ]);

    await controller.dispose('session-1', 'gemini');
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('realizes the latest volume with a real monitor when a newer command arrives during init', async () => {
    const track = new FakeTrack();
    let resolveInputStart;
    const inputStarted = new Promise(resolve => {
      resolveInputStart = resolve;
    });
    const audioContextFactory = vi.fn(async () => createOriginalAudioContext());
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      providerRegistry: { getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.PCM) },
      audioContextFactory,
      inputPipeline: {
        start: vi.fn(() => inputStarted),
        stop: vi.fn(async () => {}),
      },
      outputPlayer: {
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        clear: vi.fn(),
      },
    });

    controller.prepare('session-1', 'gemini', null, 0);
    expect(controller.setOriginalVolume('session-1', 'gemini', 0.4, 0)).toMatchObject({
      success: true,
      originalVolume: 0.4,
    });

    const consumePromise = controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await vi.waitFor(() => expect(controller.currentSession.audioEngine).not.toBeNull());
    const pendingEngine = controller.currentSession.audioEngine;
    expect(pendingEngine.getOriginalVolume()).toBe(0);

    expect(controller.setOriginalVolume('session-1', 'gemini', 0.8, 1)).toMatchObject({
      success: true,
      originalVolume: 0.8,
    });
    expect(controller.currentSession.originalVolume).toBe(0.8);
    expect(pendingEngine.getOriginalVolume()).toBe(0);
    expect(pendingEngine.originalAudioMonitor).toBeNull();
    expect(audioContextFactory).not.toHaveBeenCalled();

    resolveInputStart();
    await expect(consumePromise).resolves.toMatchObject({
      success: true,
      ack: 'MEDIA_ACQUIRED',
    });

    await vi.waitFor(() => expect(controller.currentSession.audioEngine.getOriginalVolume()).toBe(0.8));
    expect(controller.currentSession.originalVolume).toBe(0.8);
    expect(controller.currentSession.audioEngine).toBe(pendingEngine);
    expect(audioContextFactory).toHaveBeenCalledOnce();
    expect(controller.currentSession.audioEngine.originalAudioMonitor).not.toBeNull();
    expect(controller.currentSession.eventSequence).toBe(1);

    await controller.dispose('session-1', 'gemini');
  });

  it('falls back to silence when the deferred volume fails during startup without losing capture', async () => {
    const track = new FakeTrack();
    let resolveInputStart;
    const inputStarted = new Promise(resolve => {
      resolveInputStart = resolve;
    });
    const notify = vi.fn();
    const audioContextFactory = vi.fn(async () => {
      throw new Error('ctx boom');
    });
    const provider = {
      connect: vi.fn(async () => provider.onSetupComplete()),
      close: vi.fn(),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      providerRegistry: { getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.PCM) },
      audioContextFactory,
      inputPipeline: {
        start: vi.fn(() => inputStarted),
        stop: vi.fn(async () => {}),
      },
      outputPlayer: {
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        clear: vi.fn(),
      },
      providerClient: provider,
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'en',
        bootstrap: { accessToken: 'test-token' },
      }),
      notify,
    });

    controller.prepare('session-1', 'gemini', 'en', 0);
    const consumePromise = controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await vi.waitFor(() => expect(controller.currentSession.audioEngine).not.toBeNull());
    expect(controller.currentSession.audioEngine.getOriginalVolume()).toBe(0);

    expect(controller.setOriginalVolume('session-1', 'gemini', 0.8, 1)).toMatchObject({
      success: true,
      originalVolume: 0.8,
    });
    expect(controller.currentSession.audioEngine.getOriginalVolume()).toBe(0);

    resolveInputStart();
    await expect(consumePromise).resolves.toMatchObject({
      success: true,
      ack: 'MEDIA_ACQUIRED',
      audioPathReady: true,
    });

    const session = controller.currentSession;
    expect(session.status).toBe(LIVE_DUBBING_STATUS.CONNECTING_PROVIDER);
    expect(session.lastError).toBeNull();
    await vi.waitFor(() => expect(controller.currentSession.originalVolume).toBe(0));
    await vi.waitFor(() => expect(controller.currentSession.audioEngine.getOriginalVolume()).toBe(0));
    expect(track.readyState).toBe('live');
    expect(track.stop).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();

    await expect(controller.connectProvider('session-1', 'gemini', 'en', 2)).resolves.toMatchObject({
      success: true,
      ack: 'PROVIDER_READY',
    });
    expect(controller.currentSession.status).toBe(LIVE_DUBBING_STATUS.RUNNING);

    await controller.dispose('session-1', 'gemini');
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('does not block capture on a hanging deferred monitor startup', async () => {
    const track = new FakeTrack();
    let resolveCtx;
    const ctxPending = new Promise(resolve => {
      resolveCtx = resolve;
    });
    const notify = vi.fn();
    const audioContextFactory = vi.fn(() => ctxPending);
    const provider = {
      connect: vi.fn(async () => provider.onSetupComplete()),
      close: vi.fn(),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      providerRegistry: { getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.PCM) },
      audioContextFactory,
      inputPipeline: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) },
      outputPlayer: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), clear: vi.fn() },
      providerClient: provider,
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'en',
        bootstrap: { accessToken: 'test-token' },
      }),
      notify,
    });

    controller.prepare('session-1', 'gemini', 'en', 0);
    expect(controller.setOriginalVolume('session-1', 'gemini', 0.6, 0)).toMatchObject({
      success: true,
      originalVolume: 0.6,
    });

    const consumed = await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    expect(consumed).toMatchObject({
      success: true,
      ack: 'MEDIA_ACQUIRED',
      audioPathReady: true,
    });
    await vi.waitFor(() => expect(audioContextFactory).toHaveBeenCalledOnce());
    expect(controller.currentSession.status).toBe(LIVE_DUBBING_STATUS.CONNECTING_PROVIDER);
    expect(controller.currentSession.lastError).toBeNull();
    expect(track.readyState).toBe('live');
    expect(track.stop).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();

    await expect(controller.connectProvider('session-1', 'gemini', 'en', 2)).resolves.toMatchObject({
      success: true,
      ack: 'PROVIDER_READY',
    });
    expect(controller.currentSession.status).toBe(LIVE_DUBBING_STATUS.RUNNING);

    await expect(controller.dispose('session-1', 'gemini')).resolves.toMatchObject({
      success: true,
      ack: 'DISPOSED',
    });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(controller.currentSession).toBeNull();

    resolveCtx(createOriginalAudioContext());
    await Promise.resolve();
    await Promise.resolve();
    expect(notify).not.toHaveBeenCalled();
  });

  it('mutes promptly while a deferred monitor startup hangs with no stale gain', async () => {
    const track = new FakeTrack();
    let resolveCtx;
    const ctxPending = new Promise(resolve => {
      resolveCtx = resolve;
    });
    const notify = vi.fn();
    const audioContextFactory = vi.fn(() => ctxPending);
    const provider = {
      connect: vi.fn(async () => provider.onSetupComplete()),
      close: vi.fn(),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      providerRegistry: { getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.PCM) },
      audioContextFactory,
      inputPipeline: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) },
      outputPlayer: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), clear: vi.fn() },
      providerClient: provider,
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'en',
        bootstrap: { accessToken: 'test-token' },
      }),
      notify,
    });

    controller.prepare('session-1', 'gemini', 'en', 0);
    expect(controller.setOriginalVolume('session-1', 'gemini', 0.6, 0)).toMatchObject({
      success: true,
      originalVolume: 0.6,
    });

    await expect(controller.consume('session-1', 'gemini', 'stream-secret', 1)).resolves.toMatchObject({
      success: true,
      ack: 'MEDIA_ACQUIRED',
      audioPathReady: true,
    });
    await vi.waitFor(() => expect(audioContextFactory).toHaveBeenCalledOnce());

    await expect(controller.connectProvider('session-1', 'gemini', 'en', 2)).resolves.toMatchObject({
      success: true,
      ack: 'PROVIDER_READY',
    });
    expect(controller.currentSession.status).toBe(LIVE_DUBBING_STATUS.RUNNING);
    expect(controller.currentSession.originalVolume).toBe(0.6);
    expect(controller.currentSession.audioEngine.getOriginalVolume()).toBe(0.6);

    const mute = controller.setOriginalVolume('session-1', 'gemini', 0, 3);
    await expect(mute).resolves.toMatchObject({ success: true, originalVolume: 0 });
    expect(controller.currentSession.originalVolume).toBe(0);
    expect(track.stop).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();

    const fakeCtx = createOriginalAudioContext();
    resolveCtx(fakeCtx);
    const engine = controller.currentSession.audioEngine;
    await vi.waitFor(() => expect(engine.originalAudioMonitor).not.toBeNull());

    expect(controller.currentSession.originalVolume).toBe(0);
    expect(engine.getOriginalVolume()).toBe(0);
    const gainNode = fakeCtx.createGain.mock.results[0].value;
    expect(gainNode.gain.setValueAtTime).toHaveBeenCalled();
    expect(gainNode.gain.setValueAtTime).toHaveBeenLastCalledWith(0, expect.anything());
    expect(track.readyState).toBe('live');
    expect(track.stop).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();

    await controller.dispose('session-1', 'gemini');
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('stays silent with no monitor when muted to zero during startup', async () => {
    const track = new FakeTrack();
    let resolveInputStart;
    const inputStarted = new Promise(resolve => {
      resolveInputStart = resolve;
    });
    const audioContextFactory = vi.fn(async () => createOriginalAudioContext());
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      providerRegistry: { getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.PCM) },
      audioContextFactory,
      inputPipeline: {
        start: vi.fn(() => inputStarted),
        stop: vi.fn(async () => {}),
      },
      outputPlayer: {
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        clear: vi.fn(),
      },
    });

    controller.prepare('session-1', 'gemini', null, 0);
    expect(controller.setOriginalVolume('session-1', 'gemini', 0.4, 0)).toMatchObject({
      success: true,
      originalVolume: 0.4,
    });

    const consumePromise = controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await vi.waitFor(() => expect(controller.currentSession.audioEngine).not.toBeNull());

    expect(controller.setOriginalVolume('session-1', 'gemini', 0, 1)).toMatchObject({
      success: true,
      originalVolume: 0,
    });

    resolveInputStart();
    await expect(consumePromise).resolves.toMatchObject({
      success: true,
      ack: 'MEDIA_ACQUIRED',
    });

    expect(controller.currentSession.originalVolume).toBe(0);
    expect(controller.currentSession.audioEngine.getOriginalVolume()).toBe(0);
    expect(controller.currentSession.audioEngine.originalAudioMonitor).toBeNull();
    expect(audioContextFactory).not.toHaveBeenCalled();

    await controller.dispose('session-1', 'gemini');
  });

  it('stores original volume before engine creation without changing lifecycle state', () => {
    const controller = new LiveDubbingController();
    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    const before = {
      eventSequence: session.eventSequence,
      status: session.status,
      providerGeneration: session.providerGeneration,
      stream: session.stream,
    };

    expect(controller.handle({
      action: LIVE_DUBBING_ACTIONS.SET_ORIGINAL_VOLUME_OFFSCREEN,
      data: { sessionId: 'session-1', providerId: 'gemini', volume: 0.4, eventSequence: 0 },
    })).toEqual({
      success: true,
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      originalVolume: 0.4,
    });

    expect(session.originalVolume).toBe(0.4);
    expect(session.audioEngine).toBeNull();
    expect(session).toMatchObject(before);
    expect(controller.status()).not.toHaveProperty('originalVolume');
  });

  it('reads the committed original volume without touching lifecycle or audio state', () => {
    const controller = new LiveDubbingController();
    controller.prepare('session-1', 'gemini', null, 0);
    expect(controller.setOriginalVolume('session-1', 'gemini', 0.4, 0)).toMatchObject({
      success: true,
      originalVolume: 0.4,
    });
    const session = controller.currentSession;
    const audioEngine = {
      setOriginalVolume: vi.fn().mockResolvedValue(0.4),
      getReadiness: () => ({}),
    };
    session.audioEngine = audioEngine;
    session.audioPathReady = true;
    const before = {
      eventSequence: session.eventSequence,
      status: session.status,
      providerGeneration: session.providerGeneration,
      originalVolumeRequestToken: session.originalVolumeRequestToken,
      terminalRequested: session.terminalRequested,
      originalVolume: session.originalVolume,
    };

    expect(controller.handle({
      action: LIVE_DUBBING_ACTIONS.GET_ORIGINAL_VOLUME_OFFSCREEN,
      data: { sessionId: 'session-1', providerId: 'gemini', eventSequence: 0 },
    })).toEqual({
      success: true,
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      originalVolume: 0.4,
    });

    expect(session).toMatchObject(before);
    expect(audioEngine.setOriginalVolume).not.toHaveBeenCalled();
    expect(controller.status()).not.toHaveProperty('originalVolume');
  });

  it('reads the default original volume as silence', () => {
    const controller = new LiveDubbingController();
    controller.prepare('session-1', 'gemini', null, 0);

    expect(controller.getOriginalVolume('session-1', 'gemini', 0)).toEqual({
      success: true,
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      originalVolume: 0,
    });
  });

  it('rejects volume query fencing exactly like the write path', () => {
    const controller = new LiveDubbingController();
    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    const before = {
      eventSequence: session.eventSequence,
      status: session.status,
      providerGeneration: session.providerGeneration,
      originalVolume: session.originalVolume,
    };

    expect(controller.getOriginalVolume('other-session', 'gemini', 0)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_SESSION_MISMATCH',
      ignored: true,
    });
    expect(controller.getOriginalVolume('session-1', 'openai', 0)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_SESSION_MISMATCH',
      ignored: true,
    });
    expect(controller.getOriginalVolume('session-1', 'gemini', 1)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
      ignored: true,
    });
    expect(controller.getOriginalVolume('session-1', 'gemini', undefined)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
    });
    expect(session).toMatchObject(before);

    session.status = LIVE_DUBBING_STATUS.ERROR;
    expect(controller.getOriginalVolume('session-1', 'gemini', 0)).toEqual({
      success: false,
      error: 'LIVE_DUBBING_SESSION_UNAVAILABLE',
    });
    expect(session.eventSequence).toBe(0);
    expect(session.originalVolume).toBe(0);
  });

  it.each([
    [{ originalVolume: 0.7, dubbedVolume: 0.3 }, 0.7, 0.3],
    [{}, 0, 1],
    [{ originalVolume: 'loud', dubbedVolume: 'loud' }, 0, 1],
    [{ originalVolume: -1, dubbedVolume: 2 }, 0, 1],
    [{ originalVolume: Number.NaN, dubbedVolume: null }, 0, 1],
  ])('seeds a new session from persisted volumes %p', (volumes, originalVolume, dubbedVolume) => {
    const controller = new LiveDubbingController();
    const response = controller.handle({
      action: LIVE_DUBBING_ACTIONS.PREPARE,
      data: { sessionId: 'session-1', providerId: 'gemini', eventSequence: 0, ...volumes },
    });

    expect(response).toMatchObject({ success: true });
    expect(controller.currentSession.originalVolume).toBe(originalVolume);
    expect(controller.currentSession.dubbedVolume).toBe(dubbedVolume);
    expect(controller.currentSession.eventSequence).toBe(0);
  });

  it('never reseeds volumes on repeat prepare for the same session', () => {
    const controller = new LiveDubbingController();
    controller.handle({
      action: LIVE_DUBBING_ACTIONS.PREPARE,
      data: { sessionId: 'session-1', providerId: 'gemini', eventSequence: 0, originalVolume: 0.7, dubbedVolume: 0.3 },
    });
    expect(controller.currentSession.originalVolume).toBe(0.7);

    controller.handle({
      action: LIVE_DUBBING_ACTIONS.PREPARE,
      data: { sessionId: 'session-1', providerId: 'gemini', eventSequence: 0, originalVolume: 0.1, dubbedVolume: 0.1 },
    });
    expect(controller.currentSession.originalVolume).toBe(0.7);
    expect(controller.currentSession.dubbedVolume).toBe(0.3);
  });

  it.each([-1, 1.1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '0.5', null])(
    'rejects invalid original volume %p without mutation', volume => {
      const controller = new LiveDubbingController();
      controller.prepare('session-1', 'gemini', null, 0);
      const session = controller.currentSession;

      expect(controller.setOriginalVolume('session-1', 'gemini', volume, 0)).toMatchObject({
        success: false,
        error: 'LIVE_DUBBING_ORIGINAL_VOLUME_INVALID',
      });
      expect(session.originalVolume).toBe(0);
      expect(session.eventSequence).toBe(0);
      expect(session.status).toBe(LIVE_DUBBING_STATUS.PREPARING_CAPTURE);
    },
  );

  it('rejects wrong identity and sequence without changing the session fence', () => {
    const controller = new LiveDubbingController();
    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    const before = {
      eventSequence: session.eventSequence,
      status: session.status,
      providerGeneration: session.providerGeneration,
      originalVolume: session.originalVolume,
    };

    expect(controller.setOriginalVolume('other-session', 'gemini', 0.5, 0)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_SESSION_MISMATCH',
      ignored: true,
    });
    expect(controller.setOriginalVolume('session-1', 'openai', 0.5, 0)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_SESSION_MISMATCH',
      ignored: true,
    });
    expect(controller.setOriginalVolume('session-1', 'gemini', 0.5, 1)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
      ignored: true,
    });
    expect(session).toMatchObject(before);
  });

  it('forwards active engine volume and commits only after success', async () => {
    const controller = new LiveDubbingController();
    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    const audioEngine = { setOriginalVolume: vi.fn().mockResolvedValue(0.6) };
    session.audioEngine = audioEngine;
    session.audioPathReady = true;
    const before = {
      eventSequence: session.eventSequence,
      status: session.status,
      providerGeneration: session.providerGeneration,
      terminalRequested: session.terminalRequested,
    };

    await expect(controller.setOriginalVolume('session-1', 'gemini', 0.6, 0)).resolves.toEqual({
      success: true,
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      originalVolume: 0.6,
    });
    expect(audioEngine.setOriginalVolume).toHaveBeenCalledWith(0.6);
    expect(session.originalVolume).toBe(0.6);
    expect(session).toMatchObject(before);
  });

  it('returns superseded latest-wins success when a newer volume commits first', async () => {
    const deferred = [];
    const controller = new LiveDubbingController();
    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    const audioEngine = {
      setOriginalVolume: vi.fn(volume => new Promise(resolve => {
        deferred.push({ volume, resolve });
      })),
    };
    session.audioEngine = audioEngine;
    session.audioPathReady = true;

    const first = controller.setOriginalVolume('session-1', 'gemini', 0.2, 0);
    const second = controller.setOriginalVolume('session-1', 'gemini', 0.8, 0);
    await vi.waitFor(() => expect(audioEngine.setOriginalVolume).toHaveBeenCalledTimes(2));

    deferred[1].resolve(0.8);
    await expect(second).resolves.toEqual({
      success: true,
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      originalVolume: 0.8,
    });
    expect(session.originalVolume).toBe(0.8);

    deferred[0].resolve(0.2);
    await expect(first).resolves.toEqual({
      success: true,
      ignored: true,
      superseded: true,
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      originalVolume: 0.8,
    });
    expect(session.originalVolume).toBe(0.8);
    expect(session.eventSequence).toBe(0);
  });

  it('keeps an early completion superseded while a newer volume is still pending', async () => {
    const deferred = [];
    const controller = new LiveDubbingController();
    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    const audioEngine = {
      setOriginalVolume: vi.fn(volume => new Promise(resolve => {
        deferred.push({ volume, resolve });
      })),
    };
    session.audioEngine = audioEngine;
    session.audioPathReady = true;

    const first = controller.setOriginalVolume('session-1', 'gemini', 0.2, 0);
    const second = controller.setOriginalVolume('session-1', 'gemini', 0.8, 0);
    await vi.waitFor(() => expect(audioEngine.setOriginalVolume).toHaveBeenCalledTimes(2));

    deferred[0].resolve(0.2);
    await expect(first).resolves.toEqual({
      success: true,
      ignored: true,
      superseded: true,
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      originalVolume: 0,
    });
    expect(session.originalVolume).toBe(0);

    deferred[1].resolve(0.8);
    await expect(second).resolves.toEqual({
      success: true,
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      originalVolume: 0.8,
    });
    expect(session.originalVolume).toBe(0.8);
    expect(session.eventSequence).toBe(0);
  });

  it('reconciles the real engine back to silence after a failed volume command', async () => {
    const notify = vi.fn();
    const controller = new LiveDubbingController({ notify });
    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    const track = new FakeTrack();
    const stream = createStream(track);
    const engine = new LiveDubbingAudioEngine({
      audioMode: LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM,
      originalAudioMonitorFactory: async () => {
        throw new Error('monitor boom');
      },
    });
    await engine.start(stream);
    session.audioEngine = engine;
    session.audioPathReady = true;
    const beforeGeneration = controller.providerGeneration;

    await expect(controller.setOriginalVolume('session-1', 'gemini', 0.6, 0)).resolves.toEqual({
      success: false,
      error: 'LIVE_DUBBING_ORIGINAL_AUDIO_UNAVAILABLE',
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
    });

    expect(session.originalVolume).toBe(0);
    expect(engine.getOriginalVolume()).toBe(0);
    expect(session.status).toBe(LIVE_DUBBING_STATUS.PREPARING_CAPTURE);
    expect(session.eventSequence).toBe(0);
    expect(session.terminalRequested).toBe(false);
    expect(session.disposing).toBe(false);
    expect(session.providerClient).toBeNull();
    expect(controller.providerGeneration).toBe(beforeGeneration);
    expect(controller.currentSession).toBe(session);
    expect(notify).not.toHaveBeenCalled();
    expect(track.stop).not.toHaveBeenCalled();

    await engine.stop();
    await controller.dispose('session-1', 'gemini');
  });

  it('rolls the real engine back to a prior non-zero volume after a failed command', async () => {
    const controller = new LiveDubbingController({ notify: vi.fn() });
    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    const stream = createStream(new FakeTrack());
    let failVolume = null;
    const monitor = {
      start: vi.fn(async () => {}),
      setVolume: vi.fn(volume => {
        if (volume === failVolume) throw new Error('gain boom');
      }),
      stop: vi.fn(async () => {}),
    };
    const engine = new LiveDubbingAudioEngine({
      audioMode: LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM,
      originalAudioMonitor: monitor,
    });
    await engine.start(stream);
    session.audioEngine = engine;
    session.audioPathReady = true;

    await expect(controller.setOriginalVolume('session-1', 'gemini', 0.4, 0)).resolves.toMatchObject({
      success: true,
      originalVolume: 0.4,
    });
    expect(session.originalVolume).toBe(0.4);
    expect(engine.getOriginalVolume()).toBe(0.4);

    failVolume = 0.9;
    await expect(controller.setOriginalVolume('session-1', 'gemini', 0.9, 0)).resolves.toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_ORIGINAL_AUDIO_UNAVAILABLE',
    });
    expect(session.originalVolume).toBe(0.4);
    expect(engine.getOriginalVolume()).toBe(0.4);
    expect(session.status).toBe(LIVE_DUBBING_STATUS.PREPARING_CAPTURE);
    expect(session.terminalRequested).toBe(false);
    expect(controller.currentSession).toBe(session);

    await engine.stop();
    await controller.dispose('session-1', 'gemini');
  });

  it('bounds engine failures without terminalizing or cleaning up the session', async () => {
    const controller = new LiveDubbingController({ notify: vi.fn() });
    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    session.audioEngine = {
      setOriginalVolume: vi.fn().mockRejectedValue(new Error('monitor unavailable')),
    };
    session.audioPathReady = true;
    const beforeGeneration = controller.providerGeneration;

    await expect(controller.setOriginalVolume('session-1', 'gemini', 0.6, 0)).resolves.toEqual({
      success: false,
      error: 'LIVE_DUBBING_ORIGINAL_AUDIO_UNAVAILABLE',
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
    });
    expect(session.originalVolume).toBe(0);
    expect(session.status).toBe(LIVE_DUBBING_STATUS.PREPARING_CAPTURE);
    expect(session.terminalRequested).toBe(false);
    expect(controller.providerGeneration).toBe(beforeGeneration);
    expect(controller.currentSession).toBe(session);
  });

  it('does not publish a late volume completion after disposal', async () => {
    let resolveVolume;
    const controller = new LiveDubbingController();
    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    session.audioEngine = {
      setOriginalVolume: vi.fn(() => new Promise(resolve => { resolveVolume = resolve; })),
    };
    session.audioPathReady = true;

    const pending = controller.setOriginalVolume('session-1', 'gemini', 0.6, 0);
    await Promise.resolve();
    await controller.dispose('session-1', 'gemini');
    resolveVolume(0.6);

    await expect(pending).resolves.toMatchObject({
      success: false,
      ignored: true,
      error: 'LIVE_DUBBING_SESSION_DISPOSED',
    });
    expect(session.originalVolume).toBe(0);
    expect(controller.currentSession).toBeNull();
  });

  it('routes dubbed-volume offscreen actions and stores pre-target values without lifecycle change', () => {
    expect(new LiveDubbingController().handles(LIVE_DUBBING_ACTIONS.SET_DUBBED_VOLUME_OFFSCREEN)).toBe(true);
    expect(new LiveDubbingController().handles(LIVE_DUBBING_ACTIONS.GET_DUBBED_VOLUME_OFFSCREEN)).toBe(true);

    // PCM pre-engine: no audio engine yet, stores only.
    const pcm = new LiveDubbingController();
    pcm.prepare('session-1', 'gemini', null, 0);
    const pcmSession = pcm.currentSession;
    expect(pcmSession.audioMode).toBe(LIVE_DUBBING_AUDIO_MODES.PCM);
    const pcmBefore = { eventSequence: pcmSession.eventSequence, status: pcmSession.status };

    expect(pcm.handle({
      action: LIVE_DUBBING_ACTIONS.SET_DUBBED_VOLUME_OFFSCREEN,
      data: { sessionId: 'session-1', providerId: 'gemini', volume: 0.4, eventSequence: 0 },
    })).toEqual({
      success: true,
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      dubbedVolume: 0.4,
    });
    expect(pcmSession.dubbedVolume).toBe(0.4);
    expect(pcmSession.audioEngine).toBeNull();
    expect(pcmSession).toMatchObject(pcmBefore);

    // Media-stream pre-client: no provider client yet, stores only.
    const ms = new LiveDubbingController({
      providerRegistry: { getAudioMode: () => LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM, create: () => null },
    });
    ms.prepare('session-9', 'openai', null, 0);
    const msSession = ms.currentSession;
    expect(msSession.audioMode).toBe(LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM);
    expect(ms.setDubbedVolume('session-9', 'openai', 0.3, 0)).toMatchObject({
      success: true,
      dubbedVolume: 0.3,
    });
    expect(msSession.dubbedVolume).toBe(0.3);
    expect(msSession.providerClient).toBeNull();
  });

  it('reads the committed dubbed volume without touching lifecycle or audio state', () => {
    const controller = new LiveDubbingController();
    controller.prepare('session-1', 'gemini', null, 0);
    expect(controller.setDubbedVolume('session-1', 'gemini', 0.4, 0)).toMatchObject({
      success: true,
      dubbedVolume: 0.4,
    });
    const session = controller.currentSession;
    const audioEngine = {
      setDubbedVolume: vi.fn().mockResolvedValue(0.4),
      getReadiness: () => ({}),
    };
    session.audioEngine = audioEngine;
    session.audioPathReady = true;
    const before = {
      eventSequence: session.eventSequence,
      status: session.status,
      providerGeneration: session.providerGeneration,
      dubbedVolumeRequestToken: session.dubbedVolumeRequestToken,
      terminalRequested: session.terminalRequested,
      dubbedVolume: session.dubbedVolume,
    };

    expect(controller.handle({
      action: LIVE_DUBBING_ACTIONS.GET_DUBBED_VOLUME_OFFSCREEN,
      data: { sessionId: 'session-1', providerId: 'gemini', eventSequence: 0 },
    })).toEqual({
      success: true,
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      dubbedVolume: 0.4,
    });

    expect(session).toMatchObject(before);
    expect(audioEngine.setDubbedVolume).not.toHaveBeenCalled();
    expect(controller.status()).not.toHaveProperty('dubbedVolume');
  });

  it.each([-1, 1.1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '0.5', null])(
    'rejects invalid dubbed volume %p without mutation', volume => {
      const controller = new LiveDubbingController();
      controller.prepare('session-1', 'gemini', null, 0);
      const session = controller.currentSession;

      expect(controller.setDubbedVolume('session-1', 'gemini', volume, 0)).toMatchObject({
        success: false,
        error: 'LIVE_DUBBING_DUBBED_VOLUME_INVALID',
      });
      expect(session.dubbedVolume).toBe(1);
      expect(session.eventSequence).toBe(0);
      expect(session.status).toBe(LIVE_DUBBING_STATUS.PREPARING_CAPTURE);
    },
  );

  it('rejects dubbed identity and sequence without changing the session fence', () => {
    const controller = new LiveDubbingController();
    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    const before = {
      eventSequence: session.eventSequence,
      status: session.status,
      providerGeneration: session.providerGeneration,
      dubbedVolume: session.dubbedVolume,
    };

    expect(controller.setDubbedVolume('other-session', 'gemini', 0.5, 0)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_SESSION_MISMATCH',
      ignored: true,
    });
    expect(controller.setDubbedVolume('session-1', 'openai', 0.5, 0)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_SESSION_MISMATCH',
      ignored: true,
    });
    expect(controller.setDubbedVolume('session-1', 'gemini', 0.5, 1)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
      ignored: true,
    });
    expect(controller.getDubbedVolume('session-1', 'gemini', 1)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
      ignored: true,
    });
    expect(session).toMatchObject(before);
  });

  it('forwards PCM dubbed volume to the audio engine and commits only after success', async () => {
    const controller = new LiveDubbingController();
    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    const audioEngine = { setDubbedVolume: vi.fn().mockResolvedValue(0.6) };
    session.audioEngine = audioEngine;
    session.audioPathReady = true;
    const before = {
      eventSequence: session.eventSequence,
      status: session.status,
      providerGeneration: session.providerGeneration,
      terminalRequested: session.terminalRequested,
    };

    await expect(controller.setDubbedVolume('session-1', 'gemini', 0.6, 0)).resolves.toEqual({
      success: true,
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      dubbedVolume: 0.6,
    });
    expect(audioEngine.setDubbedVolume).toHaveBeenCalledWith(0.6);
    expect(session.dubbedVolume).toBe(0.6);
    expect(session).toMatchObject(before);
  });

  it('forwards media-stream dubbed volume to the provider client', async () => {
    const controller = new LiveDubbingController({
      providerRegistry: { getAudioMode: () => LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM, create: () => null },
    });
    controller.prepare('session-9', 'openai', null, 0);
    const session = controller.currentSession;
    expect(session.audioMode).toBe(LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM);
    const providerClient = { setDubbedVolume: vi.fn().mockResolvedValue(0.5) };
    const audioEngine = { setDubbedVolume: vi.fn().mockResolvedValue(0.5) };
    session.providerClient = providerClient;
    session.audioEngine = audioEngine;
    session.audioPathReady = true;

    await expect(controller.setDubbedVolume('session-9', 'openai', 0.5, 0)).resolves.toEqual({
      success: true,
      sessionId: 'session-9',
      providerId: 'openai',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      dubbedVolume: 0.5,
    });
    expect(providerClient.setDubbedVolume).toHaveBeenCalledWith(0.5);
    expect(audioEngine.setDubbedVolume).not.toHaveBeenCalled();
    expect(session.dubbedVolume).toBe(0.5);
  });

  it('media-stream active SET failure rolls back to previous committed value with LIVE_DUBBING_DUBBED_AUDIO_UNAVAILABLE', async () => {
    const notify = vi.fn();
    const controller = new LiveDubbingController({
      providerRegistry: { getAudioMode: () => LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM, create: () => null },
      notify,
    });
    controller.prepare('session-9', 'openai', null, 0);
    const session = controller.currentSession;
    expect(session.audioMode).toBe(LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM);
    const providerClient = { setDubbedVolume: vi.fn().mockResolvedValue(undefined) };
    const audioEngine = { setDubbedVolume: vi.fn().mockResolvedValue(undefined) };
    session.providerClient = providerClient;
    session.audioEngine = audioEngine;
    session.audioPathReady = true;
    const beforeGeneration = controller.providerGeneration;
    const beforeSequence = session.eventSequence;
    const beforeStatus = session.status;

    await expect(controller.setDubbedVolume('session-9', 'openai', 0.7, 0)).resolves.toEqual({
      success: true,
      sessionId: 'session-9',
      providerId: 'openai',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      dubbedVolume: 0.7,
    });
    expect(session.dubbedVolume).toBe(0.7);

    // Models the provider-client contract where an active-target assignment
    // failure propagates instead of being swallowed pre-commit.
    providerClient.setDubbedVolume.mockRejectedValueOnce(new Error('active dubbed target unavailable'));

    await expect(controller.setDubbedVolume('session-9', 'openai', 0.2, 0)).resolves.toEqual({
      success: false,
      error: 'LIVE_DUBBING_DUBBED_AUDIO_UNAVAILABLE',
      sessionId: 'session-9',
      providerId: 'openai',
      eventSequence: beforeSequence,
      status: beforeStatus,
    });
    // Rolled back: the committed 0.7 survives, the failed 0.2 never commits.
    expect(session.dubbedVolume).toBe(0.7);
    expect(providerClient.setDubbedVolume).toHaveBeenCalledWith(0.2);
    // Best-effort reconciliation targets the committed value, never the PCM engine.
    expect(providerClient.setDubbedVolume).toHaveBeenLastCalledWith(0.7);
    expect(audioEngine.setDubbedVolume).not.toHaveBeenCalled();
    // No lifecycle movement and no terminal/cleanup state.
    expect(session.eventSequence).toBe(beforeSequence);
    expect(session.status).toBe(beforeStatus);
    expect(session.terminalRequested).toBe(false);
    expect(session.disposing).toBe(false);
    expect(session.providerClient).toBe(providerClient);
    expect(controller.currentSession).toBe(session);
    expect(controller.providerGeneration).toBe(beforeGeneration);
    expect(notify).not.toHaveBeenCalled();
  });

  it('returns superseded dubbed latest-wins success and reconciles failures without terminalizing', async () => {
    const deferred = [];
    const controller = new LiveDubbingController();
    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    const audioEngine = {
      setDubbedVolume: vi.fn(volume => new Promise(resolve => {
        deferred.push({ volume, resolve });
      })),
    };
    session.audioEngine = audioEngine;
    session.audioPathReady = true;

    const first = controller.setDubbedVolume('session-1', 'gemini', 0.2, 0);
    const second = controller.setDubbedVolume('session-1', 'gemini', 0.8, 0);
    await vi.waitFor(() => expect(audioEngine.setDubbedVolume).toHaveBeenCalledTimes(2));

    deferred[1].resolve(0.8);
    await expect(second).resolves.toEqual({
      success: true,
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      dubbedVolume: 0.8,
    });
    expect(session.dubbedVolume).toBe(0.8);

    deferred[0].resolve(0.2);
    await expect(first).resolves.toEqual({
      success: true,
      ignored: true,
      superseded: true,
      sessionId: 'session-1',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
      dubbedVolume: 0.8,
    });
    expect(session.dubbedVolume).toBe(0.8);
    expect(session.eventSequence).toBe(0);

    // Non-terminal failure reconciles the target back to the committed value.
    const failing = new LiveDubbingController({ notify: vi.fn() });
    failing.prepare('session-2', 'gemini', null, 0);
    const failingSession = failing.currentSession;
    failingSession.audioEngine = {
      setDubbedVolume: vi.fn().mockRejectedValue(new Error('dubbed unavailable')),
    };
    failingSession.audioPathReady = true;
    const beforeGeneration = failing.providerGeneration;

    await expect(failing.setDubbedVolume('session-2', 'gemini', 0.6, 0)).resolves.toEqual({
      success: false,
      error: 'LIVE_DUBBING_DUBBED_AUDIO_UNAVAILABLE',
      sessionId: 'session-2',
      providerId: 'gemini',
      eventSequence: 0,
      status: LIVE_DUBBING_STATUS.PREPARING_CAPTURE,
    });
    expect(failingSession.dubbedVolume).toBe(1);
    expect(failingSession.status).toBe(LIVE_DUBBING_STATUS.PREPARING_CAPTURE);
    expect(failingSession.terminalRequested).toBe(false);
    expect(failing.providerGeneration).toBe(beforeGeneration);
    expect(failing.currentSession).toBe(failingSession);
  });

  it('requires an explicit zero sequence for the initial prepare', () => {
    const controller = new LiveDubbingController();
    const missing = controller.handle({
      action: LIVE_DUBBING_ACTIONS.PREPARE,
      data: { sessionId: 'session-1' },
    });
    const future = controller.prepare('session-1', 'gemini', null, 1);

    expect(missing).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
      eventSequence: 0,
      status: 'IDLE',
    });
    expect(future).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
    });
    expect(controller.currentSession).toBeNull();

    expect(controller.prepare('session-1', 'gemini', null, 0)).toMatchObject({
      success: true,
      eventSequence: 0,
    });
  });

  it('requires the next sequence to start capture and current sequence to retry it', async () => {
    const track = new FakeTrack();
    const getUserMedia = vi.fn(async () => createStream(track));
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia },
    });

    controller.prepare('session-1', 'gemini', null, 0);
    for (const eventSequence of [undefined, 0, 2]) {
      const response = controller.consume('session-1', 'gemini', 'stream-secret', eventSequence);
      expect(response).toMatchObject({
        success: false,
        error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
      });
      expect(controller.currentSession.eventSequence).toBe(0);
      expect(controller.currentSession.status).toBe(LIVE_DUBBING_STATUS.PREPARING_CAPTURE);
    }
    expect(getUserMedia).not.toHaveBeenCalled();

    const firstConsume = controller.consume('session-1', 'gemini', 'stream-secret', 1);
    expect(controller.currentSession.eventSequence).toBe(1);
    expect(controller.consume('session-1', 'gemini', 'other-stream-secret', 1)).toBe(firstConsume);
    await expect(firstConsume).resolves.toMatchObject({
      success: true,
      ack: 'MEDIA_ACQUIRED',
    });

    expect(controller.consume('session-1', 'gemini', 'stream-secret', 0)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
    });
    expect(controller.consume('session-1', 'gemini', 'stream-secret', 2)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
    });
    expect(controller.consume('session-1', 'gemini', 'stream-secret', 1)).toMatchObject({
      success: true,
      ack: 'MEDIA_ACQUIRED',
    });
    expect(getUserMedia).toHaveBeenCalledOnce();

    await controller.dispose('session-1', 'gemini');
  });

  it('requires the next sequence to start provider connection and current sequence to retry it', async () => {
    const track = new FakeTrack();
    const inputPipeline = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      clear: vi.fn(),
    };
    let resolveBootstrap;
    const bootstrap = new Promise(resolve => {
      resolveBootstrap = resolve;
    });
    const provider = {
      connect: vi.fn(async () => provider.onSetupComplete()),
      close: vi.fn(),
    };
    const requestBootstrap = vi.fn(() => bootstrap);
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipeline,
      outputPlayer,
      providerClient: provider,
      requestBootstrap,
    });

    controller.prepare('session-1', 'gemini', 'en', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    for (const eventSequence of [undefined, 1, 3]) {
      const response = controller.connectProvider('session-1', 'gemini', 'en', eventSequence);
      expect(response).toMatchObject({
        success: false,
        error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
      });
      expect(controller.currentSession.eventSequence).toBe(1);
      expect(controller.currentSession.status).toBe(LIVE_DUBBING_STATUS.CONNECTING_PROVIDER);
    }
    expect(requestBootstrap).not.toHaveBeenCalled();

    const firstConnect = controller.connectProvider('session-1', 'gemini', 'en', 2);
    expect(controller.connectProvider('session-1', 'gemini', 'en', 2)).toBe(firstConnect);
    expect(controller.currentSession.eventSequence).toBe(2);
    expect(controller.connectProvider('session-1', 'gemini', 'en', 1)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
    });

    resolveBootstrap({
      success: true,
      providerId: 'gemini',
      targetLanguage: 'en',
      bootstrap: { accessToken: 'test-token' },
    });
    await expect(firstConnect).resolves.toMatchObject({
      success: true,
      ack: 'PROVIDER_READY',
      eventSequence: 3,
    });
    expect(controller.getOriginalVolume('session-1', 'gemini', 3)).toMatchObject({
      success: true,
      eventSequence: 3,
    });
    expect(controller.getOriginalVolume('session-1', 'gemini', 2)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
    });
    expect(controller.setOriginalVolume('session-1', 'gemini', 0.5, 2)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
    });
    expect(controller.connectProvider('session-1', 'gemini', 'en', 2)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_EVENT_SEQUENCE_MISMATCH',
    });
    expect(controller.connectProvider('session-1', 'gemini', 'en', 3)).toMatchObject({
      success: true,
      ack: 'PROVIDER_READY',
    });

    await controller.dispose('session-1', 'gemini');
  });

  it('clears settled bootstrap before pending provider setup resolves', async () => {
    const track = new FakeTrack();
    const inputPipeline = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      clear: vi.fn(),
    };
    let resolveSetup;
    const setup = new Promise(resolve => {
      resolveSetup = resolve;
    });
    let resolveSetupStarted;
    const setupStarted = new Promise(resolve => {
      resolveSetupStarted = resolve;
    });
    let resolveClient;
    const clientReady = new Promise(resolve => {
      resolveClient = resolve;
    });
    const provider = {
      connect: vi.fn(() => {
        resolveSetupStarted();
        return setup;
      }),
      close: vi.fn(),
    };
    const providerClientFactory = vi.fn(() => clientReady);
    const requestBootstrap = vi.fn().mockResolvedValue({
      success: true,
      providerId: 'gemini',
      targetLanguage: 'en',
      bootstrap: { accessToken: 'test-token' },
    });
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipeline,
      outputPlayer,
      providerClientFactory,
      requestBootstrap,
    });

    controller.prepare('session-1', 'gemini', 'en', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    const connecting = controller.connectProvider('session-1', 'gemini', 'en', 2);
    await vi.waitFor(() => expect(providerClientFactory).toHaveBeenCalledOnce());
    expect(requestBootstrap).not.toHaveBeenCalled();
    expect(controller.currentSession.bootstrapRequestPromise).toBeNull();

    resolveClient(provider);
    await setupStarted;

    const session = controller.currentSession;
    expect(provider.connect).toHaveBeenCalledWith({
      bootstrap: { accessToken: 'test-token' },
      targetLanguage: 'en',
    });
    expect(session.bootstrapRequestPromise).toBeNull();
    expect(session.bootstrapRequested).toBe(true);
    await expect(controller.requestProviderBootstrapForSession(session)).resolves.toBeNull();
    expect(requestBootstrap).toHaveBeenCalledOnce();
    expect(session).not.toHaveProperty('bootstrap');
    expect(session).not.toHaveProperty('accessToken');
    expect(JSON.stringify(session)).not.toContain('test-token');

    provider.onSetupComplete();
    resolveSetup();
    await expect(connecting).resolves.toMatchObject({
      success: true,
      ack: 'PROVIDER_READY',
    });
    expect(session.bootstrapRequestPromise).toBeNull();
    expect(JSON.stringify(session)).not.toContain('test-token');

    await controller.dispose('session-1', 'gemini');
  });

  it('calls getUserMedia immediately with Chrome tab constraints', async () => {
    const stream = createStream(new FakeTrack());
    const getUserMedia = vi.fn(() => Promise.resolve(stream));
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia },
    });

    controller.prepare('session-1', 'gemini', null, 0);
    const consume = controller.consume('session-1', 'gemini', 'stream-secret', 1);

    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: 'stream-secret',
        },
      },
      video: false,
    });
    await expect(consume).resolves.toMatchObject({
      success: true,
      ack: 'MEDIA_ACQUIRED',
      status: LIVE_DUBBING_INTERNAL_STATUS.CAPTURING,
    });
  });

  it('shares pending capture and keeps returned tracks managed', async () => {
    const track = new FakeTrack();
    const stream = createStream(track);
    let resolveCapture;
    const capture = new Promise(resolve => {
      resolveCapture = resolve;
    });
    const getUserMedia = vi.fn(() => capture);
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia },
    });

    controller.prepare('session-1', 'gemini', null, 0);
    const firstConsume = controller.consume('session-1', 'gemini', 'stream-secret', 1);
    const duplicateConsume = controller.consume('session-1', 'gemini', 'other-stream-secret', 1);

    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(duplicateConsume).toBe(firstConsume);

    resolveCapture(stream);
    await expect(firstConsume).resolves.toMatchObject({
      success: true,
      ack: 'MEDIA_ACQUIRED',
      status: LIVE_DUBBING_INTERNAL_STATUS.CAPTURING,
    });
    expect(track.listeners.has('ended')).toBe(true);

    await controller.dispose('session-1', 'gemini');
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('disposes pending capture immediately and stops a stream that resolves late', async () => {
    const track = new FakeTrack();
    let resolveCapture;
    const capture = new Promise(resolve => { resolveCapture = resolve; });
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(() => capture) },
    });

    controller.prepare('session-1', 'gemini', null, 0);
    const consume = controller.consume('session-1', 'gemini', 'stream-secret', 1);
    const disposed = await controller.dispose('session-1', 'gemini', 'STOP_REQUESTED');

    expect(disposed).toMatchObject({ ack: 'DISPOSED', sessionId: 'session-1' });
    resolveCapture(createStream(track));

    await expect(consume).resolves.toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_SESSION_DISPOSED',
      sessionId: 'session-1',
    });
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('rejects capture without a live audio track and stops returned tracks', async () => {
    const track = new FakeTrack({ readyState: 'ended' });
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
    });

    controller.prepare('session-1', 'gemini', null, 0);
    await expect(controller.consume('session-1', 'gemini', 'stream-secret', 1)).resolves.toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_NO_LIVE_AUDIO_TRACK',
      status: LIVE_DUBBING_STATUS.ERROR,
    });
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('returns sanitized OFFSCREEN_GET_USER_MEDIA diagnostics without stream data', async () => {
    const streamId = 'stream-secret';
    const failure = new Error(`denied for ${streamId} at https://example.test/media`);
    failure.name = 'NotAllowedError';
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(() => Promise.reject(failure)) },
    });

    controller.prepare('session-1', 'gemini', null, 0);
    const result = await controller.consume('session-1', 'gemini', streamId, 1);

    expect(result).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_CAPTURE_FAILED',
      diagnostic: {
        stage: 'OFFSCREEN_GET_USER_MEDIA',
        error: { name: 'NotAllowedError' },
      },
    });
    expect(JSON.stringify(result.diagnostic)).not.toContain(streamId);
    expect(JSON.stringify(result.diagnostic)).not.toContain('example.test');
    expect(result).not.toHaveProperty('streamId');
  });

  it('fences stale disposal and performs matching idempotent cleanup once per session', async () => {
    const track = new FakeTrack();
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
    });

    controller.prepare('session-1', 'gemini', null, 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);

    const stale = await controller.handle({
      action: LIVE_DUBBING_ACTIONS.DISPOSE,
      data: { sessionId: 'stale-session', providerId: 'gemini', reason: 'STALE' },
    });
    expect(stale).toMatchObject({
      success: true,
      ack: 'DISPOSED',
      ignored: true,
    });
    expect(track.stop).not.toHaveBeenCalled();
    expect(controller.status()).toMatchObject({
      sessionId: 'session-1',
      status: LIVE_DUBBING_INTERNAL_STATUS.CAPTURING,
    });

    const disposed = await controller.dispose('session-1', 'gemini', 'STOP');
    const repeated = await controller.dispose('session-1', 'gemini', 'STOP');
    expect(disposed).toMatchObject({ success: true, ack: 'DISPOSED', disposed: true });
    expect(repeated).toMatchObject({ success: true, ack: 'DISPOSED', disposed: true });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(controller.status()).toEqual({
      success: true,
      active: false,
      sessionId: null,
      status: 'IDLE',
    });
  });

  it('fences track-ended terminal status to its owning session', async () => {
    const track = new FakeTrack();
    const notify = vi.fn();
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      notify,
    });

    controller.prepare('session-1', 'gemini', null, 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    track.end();

    expect(controller.status()).toMatchObject({
      sessionId: 'session-1',
      active: false,
      status: LIVE_DUBBING_STATUS.ERROR,
      lastError: 'LIVE_DUBBING_CAPTURE_TRACK_ENDED',
    });
    expect(notify).toHaveBeenCalledWith({
      action: LIVE_DUBBING_ACTIONS.TERMINAL,
      data: {
        sessionId: 'session-1',
        providerId: 'gemini',
        eventSequence: 1,
        status: LIVE_DUBBING_STATUS.ERROR,
        event: 'TRACK_ENDED',
        error: 'LIVE_DUBBING_CAPTURE_TRACK_ENDED',
      },
    });

    await controller.dispose('session-1', 'gemini');
    track.end();
    expect(controller.status().sessionId).toBeNull();
    expect(notify).toHaveBeenCalledOnce();
  });

  it('delivers a successful terminal notification immediately and only once', async () => {
    const notify = vi.fn();
    const controller = new LiveDubbingController({ notify });

    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    session.status = LIVE_DUBBING_STATUS.ERROR;
    session.lastError = 'LIVE_DUBBING_INPUT_PIPELINE_ERROR';
    controller._notifyTerminal(session, 'INPUT_PIPELINE_ERROR');
    await Promise.resolve();

    expect(notify).toHaveBeenCalledOnce();
    expect(session.terminalDelivery).toMatchObject({
      attempts: 1,
      cancelled: false,
      delivered: true,
    });
    expect(Object.isFrozen(notify.mock.calls[0][0])).toBe(true);
    expect(Object.isFrozen(notify.mock.calls[0][0].data)).toBe(true);
  });

  it.each([
    ['INPUT_PIPELINE_ERROR', 'LIVE_DUBBING_INPUT_PIPELINE_ERROR'],
    ['OUTPUT_PIPELINE_ERROR', 'LIVE_DUBBING_OUTPUT_PIPELINE_ERROR'],
    ['INPUT_SEND_ERROR', 'LIVE_DUBBING_INPUT_SEND_ERROR'],
    ['OUTPUT_AUDIO_ERROR', 'LIVE_DUBBING_OUTPUT_AUDIO_ERROR'],
    ['TRACK_ENDED', 'LIVE_DUBBING_CAPTURE_TRACK_ENDED'],
  ])('retries terminal %s with the same sanitized immutable payload', async (event, error) => {
    vi.useFakeTimers();
    try {
      const notify = vi.fn()
        .mockRejectedValueOnce(new Error('transport-secret'))
        .mockResolvedValueOnce(undefined);
      const controller = new LiveDubbingController({ notify });

      controller.prepare('session-1', 'gemini', null, 0);
      const session = controller.currentSession;
      session.status = LIVE_DUBBING_STATUS.ERROR;
      session.lastError = error;
      session.providerDiagnostic = {
        stage: 'CONNECT_PROVIDER',
        code: 'SAFE_PROVIDER_ERROR',
        closeCode: null,
        wasClean: null,
        terminalCategory: 'PROVIDER_ERROR',
        malformedAt: null,
        wsOpen: true,
        setupSent: true,
        setupComplete: false,
        message: 'provider-secret',
      };
      controller._notifyTerminal(session, event, {
        cleanupCause: `LIVE_DUBBING_${event}`,
        capturedFrames: 1,
        inputSentFrames: 1,
        inputPendingFrames: 0,
        providerLastSendReason: null,
        providerAudioChunks: 1,
        playbackAccepted: false,
        outputSafetyDrops: 0,
        interruptions: 0,
        providerTerminalCategory: event,
        secret: 'cleanup-secret',
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(notify).toHaveBeenCalledOnce();
      const payload = notify.mock.calls[0][0];
      expect(payload).toMatchObject({
        action: LIVE_DUBBING_ACTIONS.TERMINAL,
        data: {
          event,
          error,
        },
      });
      expect(JSON.stringify(payload)).not.toContain('provider-secret');
      expect(JSON.stringify(payload)).not.toContain('cleanup-secret');
      expect(Object.isFrozen(payload)).toBe(true);
      expect(Object.isFrozen(payload.data)).toBe(true);

      await vi.advanceTimersByTimeAsync(25);
      expect(notify).toHaveBeenCalledTimes(2);
      expect(notify.mock.calls[1][0]).toBe(payload);
      expect(session.terminalDelivery).toMatchObject({ attempts: 2, delivered: true });
      await vi.advanceTimersByTimeAsync(100);
      expect(notify).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops after exactly three failed terminal notification attempts', async () => {
    vi.useFakeTimers();
    try {
      const debug = vi.fn();
      const notify = vi.fn(() => Promise.reject(new Error('transport-secret')));
      const controller = new LiveDubbingController({ notify, logger: { debug } });

      controller.prepare('session-1', 'gemini', null, 0);
      const session = controller.currentSession;
      session.status = LIVE_DUBBING_STATUS.ERROR;
      session.lastError = 'LIVE_DUBBING_OUTPUT_AUDIO_ERROR';
      controller._notifyTerminal(session, 'OUTPUT_AUDIO_ERROR');

      await vi.advanceTimersByTimeAsync(25);
      await vi.advanceTimersByTimeAsync(50);
      expect(notify).toHaveBeenCalledTimes(3);
      expect(session.terminalDelivery).toMatchObject({ attempts: 3, delivered: false });
      expect(debug).toHaveBeenCalledWith(
        'Live dubbing terminal notification delivery exhausted',
        { attempts: 3 },
      );

      await vi.advanceTimersByTimeAsync(100);
      expect(notify).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts cleanup without waiting for terminal notification retry', async () => {
    vi.useFakeTimers();
    try {
      const notify = vi.fn(() => Promise.reject(new Error('transport-secret')));
      const controller = new LiveDubbingController({ notify });
      controller.prepare('session-1', 'gemini', null, 0);
      const session = controller.currentSession;
      session.status = LIVE_DUBBING_STATUS.ERROR;
      session.lastError = 'LIVE_DUBBING_PROVIDER_ERROR';

      controller._providerFailed(session, { code: 'LIVE_DUBBING_PROVIDER_ERROR' }, 'PROVIDER_ERROR');
      await session.cleanupPromise;

      expect(notify).toHaveBeenCalledOnce();
      expect(session.telemetry.milestones.cleanupComplete).not.toBeNull();
      await vi.advanceTimersByTimeAsync(25);
      expect(notify).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('cancels late terminal delivery when disposing and replacing a session', async () => {
    vi.useFakeTimers();
    try {
      let rejectNotification;
      const notify = vi.fn(() => new Promise((resolve, reject) => {
        void resolve;
        rejectNotification = reject;
      }));
      const controller = new LiveDubbingController({ notify });

      controller.prepare('session-1', 'gemini', null, 0);
      const oldSession = controller.currentSession;
      oldSession.status = LIVE_DUBBING_STATUS.ERROR;
      oldSession.lastError = 'LIVE_DUBBING_PROVIDER_ERROR';
      controller._notifyTerminal(oldSession, 'PROVIDER_ERROR');

      await controller.dispose('session-1', 'gemini');
      expect(oldSession.terminalDelivery.cancelled).toBe(true);
      controller.prepare('session-2', 'gemini', null, 0);
      rejectNotification(new Error('late-transport-secret'));
      await vi.advanceTimersByTimeAsync(100);

      expect(notify).toHaveBeenCalledOnce();
      expect(controller.currentSession).toMatchObject({
        sessionId: 'session-2',
        terminalDelivery: null,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps provider, pipeline, and track terminal paths single-flight', () => {
    const notify = vi.fn();
    const controller = new LiveDubbingController({ notify });
    const track = new FakeTrack();

    controller.prepare('session-1', 'gemini', null, 0);
    const session = controller.currentSession;
    session.status = LIVE_DUBBING_STATUS.RUNNING;
    session.stream = createStream(track);
    controller._providerFailed(session, { code: 'LIVE_DUBBING_PROVIDER_ERROR' }, 'PROVIDER_ERROR');
    controller._handlePipelineError(session, { code: 'LIVE_DUBBING_INPUT_PIPELINE_ERROR' }, 'INPUT_PIPELINE_ERROR');
    controller._handleTrackEnded(session);

    expect(notify).toHaveBeenCalledOnce();
  });

  it('rejects status requests for another session with explicit mismatch proof', async () => {
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(new FakeTrack())) },
    });

    controller.prepare('session-1', 'gemini', null, 0);
    const response = controller.handle({
      action: LIVE_DUBBING_ACTIONS.STATUS,
      data: { sessionId: 'stale-session', providerId: 'gemini' },
    });

    expect(response).toMatchObject({
      success: false,
      ignored: true,
      error: 'LIVE_DUBBING_SESSION_MISMATCH',
      sessionId: 'stale-session',
      providerId: 'gemini',
      requestedSessionId: 'stale-session',
      actualSessionId: 'session-1',
      requestedProviderId: 'gemini',
      actualProviderId: 'gemini',
    });
  });

  it('rejects status requests with explicit provider mismatch proof', async () => {
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(new FakeTrack())) },
    });

    controller.prepare('session-1', 'gemini', null, 0);
    // Simulate a future provider owning the active session while the caller
    // still presents the same sessionId with the fixed background provider.
    controller.currentSession.providerId = 'future-provider';
    const response = controller.status('session-1', 'gemini');

    expect(response).toMatchObject({
      success: false,
      ignored: true,
      error: 'LIVE_DUBBING_SESSION_MISMATCH',
      sessionId: 'session-1',
      providerId: 'gemini',
      requestedSessionId: 'session-1',
      actualSessionId: 'session-1',
      requestedProviderId: 'gemini',
      actualProviderId: 'future-provider',
    });
  });

  it('does not request provider bootstrap before capture pipelines are ready', async () => {
    const requestBootstrap = vi.fn().mockResolvedValue({
      success: true,
      providerId: 'gemini',
      targetLanguage: 'fil',
      bootstrap: { accessToken: 'test-token' },
    });
    const controller = new LiveDubbingController({ requestBootstrap });

    controller.prepare('session-1', 'gemini', 'fil', 0);
    const first = await controller.requestProviderBootstrap();

    expect(first).toEqual({
      success: false,
      error: 'LIVE_DUBBING_AUDIO_PIPELINES_UNAVAILABLE',
    });
    expect(requestBootstrap).not.toHaveBeenCalled();
  });

  it('passes bootstrap opaquely to the provider adapter', async () => {
    const bootstrap = {};
    Object.defineProperty(bootstrap, 'accessToken', {
      get() {
        throw new Error('generic controller must not inspect accessToken');
      },
    });
    const provider = {
      connect: vi.fn(async options => {
        expect(options.bootstrap).toBe(bootstrap);
      }),
      close: vi.fn(),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(new FakeTrack())) },
      inputPipeline: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) },
      outputPlayer: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), clear: vi.fn() },
      providerClient: provider,
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'en',
        bootstrap,
      }),
    });

    controller.prepare('opaque-session', 'gemini', 'en', 0);
    await controller.consume('opaque-session', 'gemini', 'stream-secret', 1);

    await expect(controller.connectProvider('opaque-session', 'gemini', 'en', 2))
      .resolves.toMatchObject({ success: true, ack: 'PROVIDER_READY' });
    expect(provider.connect).toHaveBeenCalledOnce();
    expect(provider.connect.mock.calls[0][0].bootstrap).toBe(bootstrap);
    expect(provider.connect.mock.calls[0][0].targetLanguage).toBe('en');
    await controller.dispose('opaque-session', 'gemini');
  });

  it('gates provider setup and input until both pipelines and setup complete', async () => {
    const track = new FakeTrack();
    const inputPipeline = {
      onFrame: null,
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      clear: vi.fn(),
      enqueuePcm16: vi.fn(() => ({ accepted: true })),
      resetEpoch: vi.fn(),
    };
    const provider = {
      connect: vi.fn(async () => providerCallbacks.onSetupComplete()),
      sendAudio: vi.fn(() => true),
      close: vi.fn(),
    };
    let providerCallbacks;
    const requestBootstrap = vi.fn().mockResolvedValue({
      success: true,
      providerId: 'gemini',
      targetLanguage: 'fr',
      bootstrap: { accessToken: 'test-token' },
    });
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => stream) },
      requestBootstrap,
      inputPipelineFactory: vi.fn(options => {
        inputPipeline.onFrame = options.onFrame;
        return inputPipeline;
      }),
      outputPlayerFactory: vi.fn(() => outputPlayer),
      providerClientFactory: vi.fn(options => {
        providerCallbacks = options.callbacks;
        return provider;
      }),
    });
    const stream = createStream(track);

    controller.prepare('session-1', 'gemini', 'fr', 0);
    const captured = await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    expect(captured).toMatchObject({
      ack: 'MEDIA_ACQUIRED',
      status: LIVE_DUBBING_STATUS.CONNECTING_PROVIDER,
      inputPipelineReady: true,
      outputPipelineReady: true,
    });
    inputPipeline.onFrame({ buffer: new ArrayBuffer(2), sampleCount: 1, sampleRate: 16_000 });
    expect(provider.sendAudio).not.toHaveBeenCalled();
    expect(controller.getTelemetry()).toMatchObject({
      preSetupDroppedFrames: 1,
      preSetupDroppedDurationMs: expect.closeTo(0.0625, 5),
    });

    const connected = await controller.connectProvider('session-1', 'gemini', 'fr', 2);
    expect(connected).toMatchObject({
        ack: 'PROVIDER_READY',
        status: LIVE_DUBBING_STATUS.RUNNING,
        setupComplete: true,
    });
    expect(requestBootstrap).toHaveBeenCalledOnce();
    expect(provider.connect).toHaveBeenCalledWith({
      bootstrap: { accessToken: 'test-token' },
      targetLanguage: 'fr',
    });
    inputPipeline.onFrame({ buffer: new ArrayBuffer(2), sampleCount: 1, sampleRate: 16_000 });
    expect(provider.sendAudio).toHaveBeenCalledOnce();

    providerCallbacks.onAudio(new Uint8Array([1]));
    expect(outputPlayer.enqueuePcm16).toHaveBeenCalledOnce();
    expect(outputPlayer.enqueuePcm16).toHaveBeenCalledWith(
      new Uint8Array([1]),
      expect.objectContaining({ epoch: 0, sequence: 1 }),
    );
    providerCallbacks.onInterrupted();
    expect(outputPlayer.resetEpoch).toHaveBeenCalledWith(1);

    await controller.dispose('session-1', 'gemini');
    expect(provider.close).toHaveBeenCalledOnce();
    expect(inputPipeline.stop).toHaveBeenCalledOnce();
    expect(outputPlayer.stop).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('keeps status readiness closed while one local graph start is pending', async () => {
    const track = new FakeTrack();
    let resolveOutputStart;
    const inputPipeline = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    };
    const outputPlayer = {
      start: vi.fn(() => new Promise(resolve => { resolveOutputStart = resolve; })),
      stop: vi.fn(async () => {}),
      clear: vi.fn(),
    };
    const inputPipelineFactory = vi.fn(options => {
      expect(options.sessionId).toBe('session-1');
      expect(options).not.toHaveProperty('factoryContext');
      return inputPipeline;
    });
    const outputPlayerFactory = vi.fn(options => {
      expect(options.sessionId).toBe('session-1');
      expect(options).not.toHaveProperty('factoryContext');
      return outputPlayer;
    });
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipelineFactory,
      outputPlayerFactory,
    });

    controller.prepare('session-1', 'gemini', null, 0);
    const capture = controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await vi.waitFor(() => expect(controller.currentSession.telemetry.milestones.inputReady)
      .not.toBeNull());

    expect(controller.status()).toMatchObject({
      active: true,
      status: LIVE_DUBBING_INTERNAL_STATUS.CAPTURING,
      audioPathReady: false,
      inputPipelineReady: false,
      outputPipelineReady: false,
    });
    expect(controller.currentSession.telemetry.milestones.outputReady).toBeNull();

    resolveOutputStart();
    await expect(capture).resolves.toMatchObject({
      status: LIVE_DUBBING_STATUS.CONNECTING_PROVIDER,
      audioPathReady: true,
      inputPipelineReady: true,
      outputPipelineReady: true,
    });
    await controller.dispose('session-1', 'gemini');
  });

  it('captures output metrics baseline before reused player start notifications', async () => {
    const track = new FakeTrack();
    let metrics = {
      queuedSamples: 2_400,
      peakQueuedSamples: 2_400,
      underruns: 7,
      underrunSamples: 70,
      safetyDrops: 2,
      epochResets: 1,
      acceptedChunks: 3,
    };
    const inputPipeline = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    };
    const outputPlayer = {
      onMetrics: null,
      start: vi.fn(() => {
        metrics = {
          ...metrics,
          queuedSamples: 4_800,
          peakQueuedSamples: 4_800,
          underruns: 8,
          underrunSamples: 90,
          safetyDrops: 3,
          epochResets: 2,
          acceptedChunks: 4,
        };
        outputPlayer.onMetrics(metrics);
      }),
      stop: vi.fn(async () => {}),
      clear: vi.fn(),
      getMetrics: vi.fn(() => ({ ...metrics })),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipelineFactory: vi.fn(() => inputPipeline),
      outputPlayerFactory: vi.fn(() => outputPlayer),
    });

    controller.prepare('session-1', 'gemini', null, 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);

    expect(controller.getTelemetry()).toMatchObject({
      outputQueueCurrentDurationMs: 200,
      outputQueuePeakDurationMs: 200,
      underruns: 1,
      underrunSamples: 20,
      outputSafetyDrops: 1,
    });
    await controller.dispose('session-1', 'gemini');
  });

  it('exposes scalar telemetry, playback acceptance, and cleanup milestones', async () => {
    let now = 0;
    const track = new FakeTrack();
    const inputPipeline = {
      onFrame: null,
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      clear: vi.fn(),
      getMetrics: vi.fn(() => ({ queuedSamples: 2_400, underruns: 3 })),
      enqueuePcm16: vi.fn()
        .mockReturnValueOnce({ accepted: true, sampleCount: 0, partialByte: true })
        .mockReturnValueOnce({ accepted: false, error: 'OUTPUT_AUDIO_QUEUE_SAFETY_LIMIT' }),
      resetEpoch: vi.fn(),
    };
    const provider = {
      connect: vi.fn(async () => provider.onSetupComplete()),
      sendAudio: vi.fn(() => true),
      close: vi.fn(),
    };
    let providerCallbacks;
    const onPlaybackAccepted = vi.fn(() => {
      throw new Error('callback failures are isolated');
    });
    const controller = new LiveDubbingController({
      performanceNow: () => ++now,
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipelineFactory: vi.fn(options => {
        inputPipeline.onFrame = options.onFrame;
        return inputPipeline;
      }),
      outputPlayerFactory: vi.fn(() => outputPlayer),
      providerClientFactory: vi.fn(options => {
        providerCallbacks = options.callbacks;
        return provider;
      }),
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'en',
        bootstrap: { accessToken: 'test-token' },
      }),
      onPlaybackAccepted,
    });

    controller.prepare('session-1', 'gemini', 'en', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    inputPipeline.onFrame({ buffer: new ArrayBuffer(2), sampleCount: 1, sampleRate: 16_000 });
    await controller.connectProvider('session-1', 'gemini', 'en', 2);
    inputPipeline.onFrame({ buffer: new ArrayBuffer(2), sampleCount: 1, sampleRate: 16_000 });
    providerCallbacks.onAudio(new Uint8Array([1]));
    expect(controller.getTelemetry().milestones.firstTranslatedAudioAcceptedByPlayback).toBeNull();
    providerCallbacks.onAudio(new Uint8Array([2]));
    expect(controller.getTelemetry().milestones.firstTranslatedAudioAcceptedByPlayback).toBeNull();
    outputPlayer.onMetrics({ queuedSamples: 4_800, underruns: 4 });
    outputPlayer.onPlaybackAccepted({ accepted: false, sampleCount: 2 });
    expect(controller.getTelemetry().milestones.firstTranslatedAudioAcceptedByPlayback).toBeNull();
    outputPlayer.onPlaybackAccepted({ id: 1, sampleCount: 2, queuedSamples: 0 });
    const acceptedAt = controller.getTelemetry().milestones.firstTranslatedAudioAcceptedByPlayback;
    outputPlayer.onPlaybackAccepted({ accepted: true, sampleCount: 2 });

    const telemetry = controller.getTelemetry();
    expect(telemetry).toMatchObject({
      preSetupDroppedFrames: 1,
      preSetupDroppedDurationMs: expect.closeTo(0.0625, 5),
      outputQueueCurrentDurationMs: 200,
      outputQueuePeakDurationMs: 200,
      underruns: 1,
      milestones: {
        captureReady: expect.any(Number),
        inputReady: expect.any(Number),
        outputReady: expect.any(Number),
        setupComplete: expect.any(Number),
        firstInputSent: expect.any(Number),
        firstTranslatedAudioReceived: expect.any(Number),
        firstTranslatedAudioAcceptedByPlayback: expect.any(Number),
      },
    });
    expect(telemetry.milestones.firstTranslatedAudioAcceptedByPlayback).toBe(acceptedAt);
    expect(onPlaybackAccepted).toHaveBeenCalledWith({ accepted: true, sampleCount: 2 });
    expect(JSON.stringify(telemetry)).not.toContain('test-token');
    expect(JSON.stringify(telemetry)).not.toContain('stream-secret');
    expect(JSON.stringify(telemetry)).not.toContain('AQ==');

    const session = controller.currentSession;
    await controller.dispose('session-1', 'gemini');
    expect(session.bootstrapRequested).toBe(false);
    expect(controller.getSnapshot()).toMatchObject({
      active: false,
      status: 'IDLE',
      telemetry: {
        milestones: {
          cleanupStart: expect.any(Number),
          cleanupComplete: expect.any(Number),
        },
      },
    });
  });

  it('logs one bounded cleanup diagnostic when setup completed without playback', async () => {
    const debug = vi.fn();
    const notify = vi.fn();
    const controller = new LiveDubbingController({ logger: { debug }, notify });
    controller.prepare('session-1', 'gemini', 'en', 0);
    const session = controller.currentSession;
    session.setupComplete = true;
    session.lastError = 'LIVE_DUBBING_PROVIDER_ERROR';
    session.stream = { streamId: 'stream-secret', transcript: 'private transcript' };
    session.providerClient = {
      getSendState: vi.fn(() => ({ lastReason: 'BACKPRESSURE' })),
      sessionId: 'session-secret',
      data: 'AQ==',
    };
    session.metrics = {
      ...session.metrics,
      preSetupDroppedFrames: 2,
      inputFrames: 5,
      inputSentFrames: 3,
      inputPendingFrames: 2,
      outputChunks: 4,
      outputSafetyDrops: 1,
    };
    session.telemetry.milestones.setupComplete = 1;
    session.telemetry.interruptions = 6;
    session.telemetry.providerTerminalCategory = 'PROVIDER_ERROR';

    controller._providerFailed(session, { code: 'LIVE_DUBBING_PROVIDER_ERROR' }, 'PROVIDER_ERROR');
    await session.cleanupPromise;

    expect(debug).toHaveBeenCalledOnce();
    expect(debug).toHaveBeenCalledWith('Live dubbing ended without translated playback', {
      cleanupCause: 'LIVE_DUBBING_PROVIDER_ERROR',
      capturedFrames: 7,
      inputSentFrames: 3,
      inputPendingFrames: 2,
      providerLastSendReason: 'BACKPRESSURE',
      providerAudioChunks: 4,
      playbackAccepted: false,
      outputSafetyDrops: 1,
      interruptions: 6,
      providerTerminalCategory: 'PROVIDER_ERROR',
    });
    const diagnostic = debug.mock.calls[0][1];
    expect(Object.values(diagnostic).every(value => value === null || ['string', 'number', 'boolean'].includes(typeof value))).toBe(true);
    expect(JSON.stringify(diagnostic)).not.toContain('session-secret');
    expect(JSON.stringify(diagnostic)).not.toContain('stream-secret');
    expect(JSON.stringify(diagnostic)).not.toContain('AQ==');
    expect(JSON.stringify(diagnostic)).not.toContain('private transcript');
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ cleanupDiagnostic: diagnostic }),
    }));

    await controller.dispose('session-1', 'gemini');

    controller.prepare('session-2', 'gemini', 'en', 0);
    const playedSession = controller.currentSession;
    playedSession.setupComplete = true;
    playedSession.telemetry.milestones.setupComplete = 1;
    playedSession.telemetry.milestones.firstTranslatedAudioAcceptedByPlayback = 2;
    await controller.dispose('session-2', 'gemini');

    expect(debug).toHaveBeenCalledOnce();
  });

  it('cleans up provider failures and fences the old generation', async () => {
    const track = new FakeTrack();
    const inputPipeline = {
      onFrame: null,
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      clear: vi.fn(),
      enqueuePcm16: vi.fn(() => ({ accepted: true })),
      resetEpoch: vi.fn(),
    };
    const provider = {
      connect: vi.fn(async () => provider.onSetupComplete()),
      sendAudio: vi.fn(() => true),
      close: vi.fn(),
    };
    const notify = vi.fn();
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipeline,
      outputPlayer,
      providerClient: provider,
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'de',
        bootstrap: { accessToken: 'test-token' },
      }),
      notify,
    });

    controller.prepare('session-1', 'gemini', 'de', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('session-1', 'gemini', 'de', 2);
    provider.onError(new Error('provider-secret'));

    expect(controller.status()).toMatchObject({
      sessionId: 'session-1',
      status: LIVE_DUBBING_STATUS.ERROR,
      lastError: 'LIVE_DUBBING_PROVIDER_ERROR',
    });
    expect(provider.close).toHaveBeenCalledOnce();
    expect(inputPipeline.stop).toHaveBeenCalledOnce();
    expect(outputPlayer.stop).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(JSON.stringify(notify.mock.calls)).not.toContain('provider-secret');

    const outputCalls = outputPlayer.enqueuePcm16.mock.calls.length;
    provider.onAudio(new Uint8Array([1]));
    expect(outputPlayer.enqueuePcm16).toHaveBeenCalledTimes(outputCalls);
    await controller.dispose('session-1', 'gemini');
  });

  it.each([
    ['LIVE_DUBBING_INVALID_OUTPUT_AUDIO', 'INVALID_OUTPUT_AUDIO'],
    ['LIVE_DUBBING_OUTPUT_AUDIO_ERROR', 'OUTPUT_AUDIO_ERROR'],
  ])('preserves typed provider output failure %s and reason %s', async (code, reason) => {
    const track = new FakeTrack();
    const inputPipeline = { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) };
    const outputPlayer = { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), clear: vi.fn() };
    const provider = {
      connect: vi.fn(async () => provider.onSetupComplete()),
      close: vi.fn(),
    };
    const notify = vi.fn();
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipeline,
      outputPlayer,
      providerClient: provider,
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'fr',
        bootstrap: { accessToken: 'test-token' },
      }),
      notify,
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('session-1', 'gemini', 'fr', 2);
    provider.onError(Object.assign(new Error('provider output failure'), {
      code,
      providerReason: reason,
    }));

    expect(controller.status()).toMatchObject({
      status: LIVE_DUBBING_STATUS.ERROR,
      lastError: code,
    });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ event: reason, error: code }),
    }));

    await controller.dispose('session-1', 'gemini');
  });

  it('returns and notifies the sanitized diagnostic from failed CONNECT_PROVIDER', async () => {
    const track = new FakeTrack();
    const inputPipeline = { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) };
    const outputPlayer = { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), clear: vi.fn() };
    const provider = {
      connect: vi.fn(() => Promise.reject(Object.assign(new Error('provider-body-secret'), {
        code: 'GEMINI_LIVE_REMOTE_ERROR',
        providerDiagnostic: {
          stage: 'REMOTE_ERROR',
          code: 'GEMINI_LIVE_REMOTE_ERROR',
          closeCode: 1011,
          wasClean: false,
          terminalCategory: 'REMOTE_ERROR',
          wsOpen: true,
          setupSent: true,
          setupComplete: false,
          message: 'provider-body-secret',
          key: 'secret-key',
        },
      }))),
      close: vi.fn(),
    };
    const notify = vi.fn();
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipeline,
      outputPlayer,
      providerClient: provider,
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'fr',
        bootstrap: { accessToken: 'test-token' },
      }),
      notify,
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    const result = await controller.connectProvider('session-1', 'gemini', 'fr', 2);
    const providerDiagnostic = result.providerDiagnostic;

    expect(result).toMatchObject({
      success: false,
      error: 'GEMINI_LIVE_REMOTE_ERROR',
      providerDiagnostic: {
        stage: 'CONNECT_PROVIDER',
        code: 'GEMINI_LIVE_REMOTE_ERROR',
        closeCode: 1011,
        wasClean: false,
        terminalCategory: 'REMOTE_ERROR',
        wsOpen: true,
        setupSent: true,
        setupComplete: false,
        malformedAt: null,
      },
    });
    expect(Object.keys(providerDiagnostic)).toHaveLength(9);
    expect(JSON.stringify(notify.mock.calls)).not.toContain('provider-body-secret');
    expect(provider.close).toHaveBeenCalledOnce();

    await controller.dispose('session-1', 'gemini');
  });

  it('preserves GoAway as the terminal provider reason when generic callbacks arrive afterward', async () => {
    const track = new FakeTrack();
    const inputPipeline = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      clear: vi.fn(),
    };
    const provider = {
      connect: vi.fn(async () => provider.onSetupComplete()),
      close: vi.fn(),
    };
    const notify = vi.fn();
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipeline,
      outputPlayer,
      providerClient: provider,
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'fr',
        bootstrap: { accessToken: 'test-token' },
      }),
      notify,
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('session-1', 'gemini', 'fr', 2);

    provider.onGoAway({ timeLeft: '10s' });
    provider.onError(new Error('late generic provider error'));
    provider.onClose({ code: 1000, wasClean: false });

    expect(controller.status()).toMatchObject({
      sessionId: 'session-1',
      status: LIVE_DUBBING_STATUS.ERROR,
      lastError: 'PROVIDER_GO_AWAY',
    });
    expect(controller.getTelemetry()).toMatchObject({
      providerTerminalCategory: 'PROVIDER_GO_AWAY',
    });
    expect(notify).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        event: 'PROVIDER_GO_AWAY',
        error: 'PROVIDER_GO_AWAY',
        providerDiagnostic: expect.objectContaining({
          stage: 'CONNECT_PROVIDER',
          terminalCategory: 'PROVIDER_GO_AWAY',
        }),
      }),
    }));
    expect(provider.close).toHaveBeenCalledOnce();

    await controller.dispose('session-1', 'gemini');
  });
});

describe('LiveDubbingController Gemini PCM pause path', () => {
  it('fails closed when provider shutdown fails during Pause', async () => {
    const track = new FakeTrack();
    let callbacks;
    const inputPipeline = {
      start: vi.fn(async () => {}), stop: vi.fn(async () => {}),
      pauseInput: vi.fn(async () => {}), resumeInput: vi.fn(async () => {}),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}), stop: vi.fn(async () => {}), clear: vi.fn(),
      setPlaybackMuted: vi.fn(muted => muted), resetEpochAndWait: vi.fn(async epoch => epoch),
      enqueuePcm16: vi.fn(() => ({ accepted: true })),
    };
    const provider = {
      connect: vi.fn(async () => callbacks.onSetupComplete()),
      sendAudio: vi.fn(() => true), dispose: vi.fn(async () => {}),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      requestBootstrap: vi.fn(async () => ({
        success: true, providerId: 'gemini', targetLanguage: 'fr', bootstrap: {},
      })),
      inputPipelineFactory: vi.fn(options => { inputPipeline.onFrame = options.onFrame; return inputPipeline; }),
      outputPlayerFactory: vi.fn(() => outputPlayer),
      providerClientFactory: vi.fn(options => { callbacks = options.callbacks; return provider; }),
    });
    controller.prepare('gemini-pause-close-failure', 'gemini', 'fr', 0, { synchronizeMedia: true });
    await controller.consume('gemini-pause-close-failure', 'gemini', 'stream-secret', 1);
    const session = controller.currentSession;
    await controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1);
    await controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 2, 'resume-2');
    await controller.commitMedia(session.sessionId, session.providerId, session.eventSequence, 2, 'resume-2');
    provider.dispose.mockRejectedValueOnce(new Error('private close failure'));

    await expect(controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 3))
      .resolves.toMatchObject({ success: false, error: 'LIVE_DUBBING_MEDIA_PAUSE_FAILED' });
    expect(controller.currentSession).toBeNull();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(outputPlayer.setPlaybackMuted).toHaveBeenCalledWith(true);
    expect(outputPlayer.resetEpochAndWait.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(inputPipeline.pauseInput.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(provider.dispose).toHaveBeenCalledOnce();
  });
});

describe('LiveDubbingController media-stream audio path', () => {
  function createMediaStreamHarness({
    makeClient,
    registryMode = LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM,
    controllerOptions = {},
    targetLanguage = 'fr',
    providerId: expectedProviderId = 'gemini',
  } = {}) {
    const track = new FakeTrack();
    const stream = createStream(track);
    const accepted = vi.fn();
    const notify = vi.fn();
    const clients = [];
    let providerCallbacks;
    const registry = {
      // Mirrors the real registry signature: create(providerId, options).
      create: vi.fn((providerId, options) => {
        expect(providerId).toBe(expectedProviderId);
        providerCallbacks = options.callbacks;
        const client = makeClient
          ? makeClient(providerCallbacks)
          : {
            connect: vi.fn(async () => providerCallbacks.onSetupComplete()),
            dispose: vi.fn(async () => {}),
          };
        clients.push(client);
        return client;
      }),
      getAudioMode: vi.fn(() => registryMode),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => stream) },
      providerRegistry: registry,
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: expectedProviderId,
        targetLanguage,
        bootstrap: { accessToken: 'test-token' },
      }),
      onPlaybackAccepted: accepted,
      notify,
      ...controllerOptions,
    });
    return {
      controller,
      track,
      stream,
      registry,
      clients,
      accepted,
      notify,
      callbacks: () => providerCallbacks,
    };
  }

  it('stops capture-only synchronized media without creating or disposing a provider', async () => {
    const track = new FakeTrack();
    const providerClientFactory = vi.fn();
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      providerRegistry: { getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM) },
      providerClientFactory,
    });
    controller.prepare('capture-only-stop', 'openai', 'en-US', 0, { synchronizeMedia: true });
    const acquired = await controller.consume('capture-only-stop', 'openai', 'ephemeral-stream', 1);

    expect(acquired).toMatchObject({
      ack: 'MEDIA_ACQUIRED', status: LIVE_DUBBING_STATUS.RUNNING, eventSequence: 2,
      captureReady: true, audioPathReady: true, setupComplete: false,
    });
    expect(controller.consume('capture-only-stop', 'openai', 'second-stream', 2))
      .toMatchObject({ ack: 'MEDIA_ACQUIRED', status: LIVE_DUBBING_STATUS.RUNNING,
        eventSequence: 2, setupComplete: false });
    expect(providerClientFactory).not.toHaveBeenCalled();
    await expect(controller.dispose('capture-only-stop', 'openai')).resolves.toMatchObject({ success: true });
    expect(providerClientFactory).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('drives a media-stream provider without local pipelines', async () => {
    const inputPipelineFactory = vi.fn();
    const outputPlayerFactory = vi.fn();
    const { controller, track, stream, registry, clients, accepted, callbacks } = createMediaStreamHarness({
      controllerOptions: { inputPipelineFactory, outputPlayerFactory },
    });

    const prepared = controller.prepare('session-1', 'gemini', 'fr', 0);
    expect(prepared.success).toBe(true);
    expect(controller.currentSession.audioMode).toBe(LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM);
    expect(registry.getAudioMode).toHaveBeenCalledOnce();
    const repeatedPrepare = controller.prepare('session-1', 'gemini', 'fr', 0);
    expect(repeatedPrepare).toMatchObject({ success: true, ready: true });
    expect(controller.currentSession.audioMode).toBe(LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM);
    expect(registry.getAudioMode).toHaveBeenCalledOnce();
    const captured = await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    const audioEngine = controller.currentSession.audioEngine;
    expect(audioEngine).toBeTruthy();
    vi.spyOn(audioEngine, 'setOriginalVolume').mockResolvedValue(0.35);
    await expect(controller.setOriginalVolume('session-1', 'gemini', 0.35, 1)).resolves.toMatchObject({
      success: true,
      originalVolume: 0.35,
    });
    expect(captured).toMatchObject({
      ack: 'MEDIA_ACQUIRED',
      status: LIVE_DUBBING_STATUS.CONNECTING_PROVIDER,
      audioPathReady: true,
      // Truthful: no local pipelines exist in media-stream mode; the
      // generic audioPathReady alone carries readiness.
      inputPipelineReady: false,
      outputPipelineReady: false,
      captureReady: true,
    });
    expect(controller.currentSession.audioMode).toBe(LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM);
    expect(controller.currentSession.inputPipeline).toBeNull();
    expect(controller.currentSession.outputPlayer).toBeNull();
    expect(audioEngine.inputPipeline).toBeNull();
    expect(audioEngine.outputPlayer).toBeNull();
    expect(registry.getAudioMode).toHaveBeenCalledOnce();
    expect(inputPipelineFactory).not.toHaveBeenCalled();
    expect(outputPlayerFactory).not.toHaveBeenCalled();

    const connected = await controller.connectProvider('session-1', 'gemini', 'fr', 2);
    expect(connected).toMatchObject({
      ack: 'PROVIDER_READY',
      status: LIVE_DUBBING_STATUS.RUNNING,
      audioPathReady: true,
      inputPipelineReady: false,
      outputPipelineReady: false,
      setupComplete: true,
    });
    expect(registry.create).toHaveBeenCalledOnce();
    const mediaClient = clients[0];
    expect(mediaClient.connect).toHaveBeenCalledOnce();
    const connectInput = mediaClient.connect.mock.calls[0][0];
    expect(connectInput.sourceStream).toBe(stream);
    expect(connectInput).not.toHaveProperty('streamId');
    expect(connectInput.bootstrap).toEqual({ accessToken: 'test-token' });
    expect(mediaClient.sendAudio).toBeUndefined();

    // The PCM pending queue stays inert even when poked directly.
    controller._handleInputFrame(controller.currentSession, {
      buffer: new ArrayBuffer(2),
      sampleCount: 1,
      sampleRate: 16_000,
    });
    expect(controller.getTelemetry()).toMatchObject({ inputFrames: 0, inputSentFrames: 0 });

    // Provider-managed playback acceptance keeps milestone semantics.
    // inputReady/outputReady stay null: they describe local PCM graph
    // starts, and media-stream readiness is audioPathReady alone.
    expect(controller.getTelemetry().milestones.inputReady).toBeNull();
    expect(controller.getTelemetry().milestones.outputReady).toBeNull();
    callbacks().onPlaybackAccepted({ accepted: true, sampleCount: 480 });
    expect(controller.getTelemetry().milestones.firstTranslatedAudioAcceptedByPlayback)
      .toEqual(expect.any(Number));
    expect(accepted).toHaveBeenCalledWith({ accepted: true, sampleCount: 480 });

    expect(controller.status()).toMatchObject({
      active: true,
      status: LIVE_DUBBING_STATUS.RUNNING,
      audioPathReady: true,
      inputPipelineReady: false,
      outputPipelineReady: false,
      captureReady: true,
    });

    const engineStop = vi.spyOn(audioEngine, 'stop');
    await controller.dispose('session-1', 'gemini');
    expect(mediaClient.dispose).toHaveBeenCalledOnce();
    expect(engineStop).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();

    await controller.dispose('session-1', 'gemini');
    expect(mediaClient.dispose).toHaveBeenCalledOnce();
  });

  it('seeds a newly-created media-stream provider with the PREPARE dubbed volume before connect', async () => {
    const order = [];
    const { controller } = createMediaStreamHarness({
      makeClient: callbacks => ({
        setDubbedVolume: vi.fn(async volume => {
          order.push(['setDubbedVolume', volume]);
        }),
        connect: vi.fn(async () => {
          order.push(['connect']);
          callbacks.onSetupComplete();
        }),
        dispose: vi.fn(async () => {}),
      }),
    });

    controller.prepare('session-1', 'gemini', 'fr', 0, { dubbedVolume: 0.3 });
    expect(controller.currentSession.dubbedVolume).toBe(0.3);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);

    const connected = await controller.connectProvider('session-1', 'gemini', 'fr', 2);
    expect(connected).toMatchObject({ ack: 'PROVIDER_READY' });
    expect(order).toEqual([['setDubbedVolume', 0.3], ['connect']]);
    expect(controller.currentSession.dubbedVolume).toBe(0.3);

    await controller.dispose('session-1', 'gemini');
  });

  it('seeds a newly-created media-stream provider with a pre-connect runtime SET before connect', async () => {
    const order = [];
    const { controller } = createMediaStreamHarness({
      makeClient: callbacks => ({
        setDubbedVolume: vi.fn(async volume => {
          order.push(['setDubbedVolume', volume]);
        }),
        connect: vi.fn(async () => {
          order.push(['connect']);
          callbacks.onSetupComplete();
        }),
        dispose: vi.fn(async () => {}),
      }),
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    expect(controller.currentSession.dubbedVolume).toBe(1);
    expect(controller.setDubbedVolume('session-1', 'gemini', 0.4, 0)).toMatchObject({
      success: true,
      dubbedVolume: 0.4,
    });
    expect(controller.currentSession.dubbedVolume).toBe(0.4);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);

    const connected = await controller.connectProvider('session-1', 'gemini', 'fr', 2);
    expect(connected).toMatchObject({ ack: 'PROVIDER_READY' });
    expect(order).toEqual([['setDubbedVolume', 0.4], ['connect']]);
    expect(controller.currentSession.dubbedVolume).toBe(0.4);

    await controller.dispose('session-1', 'gemini');
  });

  it('drives the production OpenAI identity through the media-stream path', async () => {
    const track = new FakeTrack();
    const stream = createStream(track);
    const inputPipelineFactory = vi.fn();
    const outputPlayerFactory = vi.fn();
    const accepted = vi.fn();
    const providerClientFactory = vi.fn();
    const client = {
      connect: vi.fn(),
      dispose: vi.fn(async () => {}),
    };
    let providerCallbacks;
    providerClientFactory.mockImplementation(options => {
      expect(options.providerId).toBe('openai');
      providerCallbacks = options.callbacks;
      client.connect.mockImplementationOnce(async () => providerCallbacks.onSetupComplete());
      return client;
    });
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => stream) },
      inputPipelineFactory,
      outputPlayerFactory,
      providerClientFactory,
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'openai',
        targetLanguage: 'en-US',
        bootstrap: { secret: 'openai-secret' },
      }),
      onPlaybackAccepted: accepted,
      notify: vi.fn(),
    });

    expect(controller.prepare('session-openai', 'openai', 'en-US', 0)).toMatchObject({
      success: true,
      providerId: 'openai',
    });
    expect(controller.currentSession.audioMode).toBe(LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM);

    const captured = await controller.consume('session-openai', 'openai', 'stream-secret', 1);
    expect(captured).toMatchObject({
      ack: 'MEDIA_ACQUIRED',
      status: LIVE_DUBBING_STATUS.CONNECTING_PROVIDER,
      audioPathReady: true,
      inputPipelineReady: false,
      outputPipelineReady: false,
    });
    expect(inputPipelineFactory).not.toHaveBeenCalled();
    expect(outputPlayerFactory).not.toHaveBeenCalled();

    const connected = await controller.connectProvider('session-openai', 'openai', 'en-US', 2);
    expect(connected).toMatchObject({
      ack: 'PROVIDER_READY',
      providerId: 'openai',
      status: LIVE_DUBBING_STATUS.RUNNING,
      audioPathReady: true,
      inputPipelineReady: false,
      outputPipelineReady: false,
      setupComplete: true,
    });
    expect(client.connect).toHaveBeenCalledWith({
      bootstrap: { secret: 'openai-secret' },
      targetLanguage: 'en-US',
      sourceStream: stream,
    });
    expect(JSON.stringify(controller.currentSession)).not.toContain('openai-secret');

    providerCallbacks.onPlaybackAccepted({ accepted: true, sampleCount: 480 });
    expect(accepted).toHaveBeenCalledWith({ accepted: true, sampleCount: 480 });
    expect(controller.getTelemetry().milestones.firstTranslatedAudioAcceptedByPlayback)
      .toEqual(expect.any(Number));
    expect(controller.status()).toMatchObject({
      active: true,
      providerId: 'openai',
      status: LIVE_DUBBING_STATUS.RUNNING,
      audioPathReady: true,
      inputPipelineReady: false,
      outputPipelineReady: false,
    });

    await controller.dispose('session-openai', 'openai');
    expect(client.dispose).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('maps the OpenAI fixed close callback to one Controller PROVIDER_CLOSED terminal', async () => {
    const { controller, track, clients, notify, callbacks } = createMediaStreamHarness({
      providerId: 'openai',
      targetLanguage: 'en-US',
    });

    controller.prepare('session-openai-close', 'openai', 'en-US', 0);
    await controller.consume('session-openai-close', 'openai', 'stream-secret', 1);
    await controller.connectProvider('session-openai-close', 'openai', 'en-US', 2);

    const activeSession = controller.currentSession;
    expect(activeSession.status).toBe(LIVE_DUBBING_STATUS.RUNNING);

    callbacks().onClose({ code: 1000, wasClean: true });
    await activeSession.cleanupPromise;

    expect(controller.currentSession).toBe(activeSession);
    expect(activeSession.status).toBe(LIVE_DUBBING_STATUS.ERROR);
    expect(activeSession.lastError).toBe('LIVE_DUBBING_PROVIDER_CLOSED');
    expect(activeSession.telemetry.providerTerminalCategory).toBe('PROVIDER_CLOSED');
    expect(notify).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        event: 'PROVIDER_CLOSED',
        error: 'LIVE_DUBBING_PROVIDER_CLOSED',
      }),
    }));
    expect(clients[0].dispose).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();

    callbacks().onClose({ code: 1000, wasClean: true });

    expect(notify).toHaveBeenCalledOnce();
    expect(clients[0].dispose).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('rejects a same-session PREPARE that changes provider identity', () => {
    const { controller, registry } = createMediaStreamHarness();

    expect(controller.prepare('session-1', 'gemini', 'en', 0)).toMatchObject({ success: true });
    expect(controller.prepare('session-1', 'openai', 'en-US', 0)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_SESSION_MISMATCH',
      requestedProviderId: 'openai',
      actualProviderId: 'gemini',
    });
    expect(controller.currentSession.providerId).toBe('gemini');
    expect(registry.getAudioMode).toHaveBeenCalledOnce();
  });

  it('awaits async provider dispose and fences late callbacks', async () => {
    let resolveDispose;
    const { controller, track, clients, callbacks } = createMediaStreamHarness({
      makeClient: (clientCallbacks) => ({
        connect: vi.fn(async () => clientCallbacks.onSetupComplete()),
        dispose: vi.fn(() => new Promise(resolve => { resolveDispose = resolve; })),
      }),
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('session-1', 'gemini', 'fr', 2);

    const stopped = controller.dispose('session-1', 'gemini');
    expect(clients[0].dispose).toHaveBeenCalledOnce();

    // Late provider callbacks while dispose is in flight are fenced.
    callbacks().onPlaybackAccepted({ accepted: true, sampleCount: 1 });
    callbacks().onAudio(new Uint8Array([1]));
    expect(controller.getTelemetry().milestones.firstTranslatedAudioAcceptedByPlayback).toBeNull();
    expect(controller.getTelemetry()).toMatchObject({ translatedAudioChunks: 0 });

    resolveDispose();
    await expect(stopped).resolves.toMatchObject({ ack: 'DISPOSED' });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(clients[0].dispose).toHaveBeenCalledOnce();
  });

  it('joins exact pending disposal and blocks PREPARE through its tombstone', async () => {
    let resolveDispose;
    const { controller, clients } = createMediaStreamHarness({
      makeClient: clientCallbacks => ({
        connect: vi.fn(async () => clientCallbacks.onSetupComplete()),
        dispose: vi.fn(() => new Promise(resolve => { resolveDispose = resolve; })),
      }),
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('session-1', 'gemini', 'fr', 2);

    const first = controller.dispose('session-1', 'gemini');
    const repeated = controller.dispose('session-1', 'gemini');
    let repeatedResult;
    repeated.then(result => { repeatedResult = result; });
    await Promise.resolve();

    expect(clients[0].dispose).toHaveBeenCalledOnce();
    expect(repeatedResult).toBeUndefined();
    expect(controller.disposedSession.cleanupPromise).toBe(controller.disposedSession.session.cleanupPromise);
    expect(controller.prepare('session-2', 'gemini', 'fr', 0)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_SESSION_DISPOSED',
      ignored: true,
    });
    expect(controller.prepare('session-1', 'gemini', 'fr', 0)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_SESSION_DISPOSED',
      ignored: true,
    });

    resolveDispose();
    await expect(first).resolves.toMatchObject({ ack: 'DISPOSED' });
    await expect(repeated).resolves.toMatchObject({ ack: 'DISPOSED', idempotent: true });
    expect(clients[0].dispose).toHaveBeenCalledOnce();
  });

  it('blocks a new session until stale cleanup settles', async () => {
    let resolveDispose;
    const { controller, clients } = createMediaStreamHarness({
      makeClient: clientCallbacks => ({
        connect: vi.fn(async () => clientCallbacks.onSetupComplete()),
        dispose: vi.fn(() => new Promise(resolve => { resolveDispose = resolve; })),
      }),
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('session-1', 'gemini', 'fr', 2);
    controller.currentSession.metrics.outputChunks = 7;

    const oldCleanup = controller.dispose('session-1', 'gemini');
    while (!resolveDispose) await Promise.resolve();
    expect(controller.prepare('session-2', 'gemini', 'fr', 0)).toMatchObject({
      success: false,
      error: 'LIVE_DUBBING_SESSION_DISPOSED',
      ignored: true,
    });

    const repeatedOldCleanup = controller.dispose('session-1', 'gemini');
    resolveDispose();
    await expect(oldCleanup).resolves.toMatchObject({ ack: 'DISPOSED' });
    await expect(repeatedOldCleanup).resolves.toMatchObject({ ack: 'DISPOSED' });

    expect(controller.prepare('session-2', 'gemini', 'fr', 0)).toMatchObject({
      success: true,
      sessionId: 'session-2',
    });

    expect(clients[0].dispose).toHaveBeenCalledOnce();
    expect(controller.currentSession).toMatchObject({ sessionId: 'session-2' });
    expect(controller.getTelemetry()).toMatchObject({ translatedAudioChunks: 0 });
  });

  it('bounds repeated exact DISPOSE while provider teardown is slow/delayed', async () => {
    vi.useFakeTimers();
    try {
      let resolveDispose;
      const { controller, clients } = createMediaStreamHarness({
        makeClient: clientCallbacks => ({
          connect: vi.fn(async () => clientCallbacks.onSetupComplete()),
          dispose: vi.fn(() => new Promise(resolve => { resolveDispose = resolve; })),
        }),
      });

      controller.prepare('session-1', 'gemini', 'fr', 0);
      await controller.consume('session-1', 'gemini', 'stream-secret', 1);
      await controller.connectProvider('session-1', 'gemini', 'fr', 2);

      const first = controller.dispose('session-1', 'gemini');
      // Let the first disposal reach its bounded wait so the physical
      // teardown is provably single-flight before the retry joins it.
      await vi.advanceTimersByTimeAsync(0);
      expect(clients[0].dispose).toHaveBeenCalledOnce();

      const second = controller.dispose('session-1', 'gemini');
      await vi.advanceTimersByTimeAsync(0);
      expect(clients[0].dispose).toHaveBeenCalledOnce();

      // Both externally visible waits are bounded even though the single
      // physical teardown is slow/delayed. Neither falsely reports DISPOSED
      // and neither reruns provider.dispose.
      await vi.advanceTimersByTimeAsync(LIVE_DUBBING_STOP_TIMEOUT);
      await expect(first).resolves.toMatchObject({
        success: false,
        error: 'LIVE_DUBBING_CLEANUP_PENDING',
        cleanupPending: true,
        retryable: true,
        sessionId: 'session-1',
        providerId: 'gemini',
        disposed: false,
      });
      await expect(second).resolves.toMatchObject({
        success: false,
        error: 'LIVE_DUBBING_CLEANUP_PENDING',
        cleanupPending: true,
        retryable: true,
        sessionId: 'session-1',
        providerId: 'gemini',
        disposed: false,
      });
      expect(clients[0].dispose).toHaveBeenCalledOnce();
      expect(controller.disposedSession.cleanupComplete).toBe(false);
      // Ownership is retained via the pending tombstone: any new PREPARE
      // is rejected while physical cleanup is unresolved.
      expect(controller.prepare('session-2', 'gemini', 'fr', 0)).toMatchObject({
        success: false,
        error: 'LIVE_DUBBING_SESSION_DISPOSED',
        ignored: true,
      });

      // Authoritative success: resolving the single physical teardown lets
      // a fresh exact DISPOSE acknowledge and unblocks the next session.
      // Stale pending results above never become DISPOSED on their own.
      resolveDispose();
      await vi.advanceTimersByTimeAsync(0);
      expect(controller.disposedSession.cleanupComplete).toBe(true);

      await expect(controller.dispose('session-1', 'gemini')).resolves.toMatchObject({
        success: true,
        ack: 'DISPOSED',
        disposed: true,
      });
      expect(clients[0].dispose).toHaveBeenCalledOnce();
      expect(controller.prepare('session-2', 'gemini', 'fr', 0)).toMatchObject({
        success: true,
        sessionId: 'session-2',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds repeated exact DISPOSE while pipeline teardown is slow/delayed', async () => {
    vi.useFakeTimers();
    try {
      const track = new FakeTrack();
      let resolvePipelineStop;
      const inputPipeline = {
        start: vi.fn(async () => {}),
        stop: vi.fn(() => new Promise(resolve => { resolvePipelineStop = resolve; })),
      };
      const outputPlayer = {
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        clear: vi.fn(),
      };
      const controller = new LiveDubbingController({
        mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
        inputPipeline,
        outputPlayer,
        providerClient: { connect: vi.fn(), close: vi.fn() },
        requestBootstrap: vi.fn(),
      });

      controller.prepare('session-1', 'gemini', null, 0);
      await controller.consume('session-1', 'gemini', 'stream-secret', 1);

      const first = controller.dispose('session-1', 'gemini');
      await vi.advanceTimersByTimeAsync(0);
      expect(inputPipeline.stop).toHaveBeenCalledOnce();

      // Same single-flight mode as AudioContext.close() inside pipeline
      // teardown: the retry joins the canonical promise, it does not rerun
      // stop while the old teardown is still executing.
      const second = controller.dispose('session-1', 'gemini');
      await vi.advanceTimersByTimeAsync(LIVE_DUBBING_STOP_TIMEOUT);
      await expect(first).resolves.toMatchObject({
        success: false,
        error: 'LIVE_DUBBING_CLEANUP_PENDING',
        cleanupPending: true,
        retryable: true,
      });
      await expect(second).resolves.toMatchObject({
        success: false,
        error: 'LIVE_DUBBING_CLEANUP_PENDING',
        cleanupPending: true,
        retryable: true,
      });
      expect(inputPipeline.stop).toHaveBeenCalledOnce();
      expect(outputPlayer.stop).toHaveBeenCalledOnce();

      resolvePipelineStop();
      await vi.advanceTimersByTimeAsync(0);
      await expect(controller.dispose('session-1', 'gemini')).resolves.toMatchObject({
        success: true,
        ack: 'DISPOSED',
      });
      expect(inputPipeline.stop).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('settles cleanup canonically when pipeline and player stops throw synchronously', async () => {
    const track = new FakeTrack();
    const inputPipeline = {
      start: vi.fn(async () => {}),
      stop: vi.fn(() => { throw new Error('input stop failed'); }),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}),
      stop: vi.fn(() => { throw new Error('output stop failed'); }),
      clear: vi.fn(),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipeline,
      outputPlayer,
    });

    controller.prepare('session-1', 'gemini', null, 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    const disposed = await controller.dispose('session-1', 'gemini');

    expect(disposed).toMatchObject({ success: true, ack: 'DISPOSED' });
    expect(inputPipeline.stop).toHaveBeenCalledOnce();
    expect(outputPlayer.stop).toHaveBeenCalledOnce();
    expect(controller.disposedSession.cleanupComplete).toBe(true);
  });

  it('clears failed engine output once before stopping each local graph', async () => {
    const track = new FakeTrack();
    const inputPipeline = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    };
    const outputPlayer = {
      start: vi.fn(async () => { throw new Error('output start failed'); }),
      stop: vi.fn(async () => {}),
      clear: vi.fn(),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipeline,
      outputPlayer,
    });

    controller.prepare('session-1', 'gemini', null, 0);
    const result = await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    const session = controller.currentSession;
    controller._cleanupSessionResources(session);

    expect(result).toMatchObject({ success: false });
    expect(outputPlayer.clear).toHaveBeenCalledOnce();
    expect(inputPipeline.stop).toHaveBeenCalledOnce();
    expect(outputPlayer.stop).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('orders provider shutdown, track stop, output clear, and graph stops', async () => {
    const events = [];
    const track = new FakeTrack();
    track.stop = vi.fn(() => events.push('tracks'));
    const inputPipeline = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => events.push('input-stop')),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => events.push('output-stop')),
      clear: vi.fn(() => events.push('output-clear')),
    };
    const provider = {
      connect: vi.fn(async () => provider.onSetupComplete()),
      dispose: vi.fn(() => events.push('provider-dispose')),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipeline,
      outputPlayer,
      providerClient: provider,
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'en',
        bootstrap: { accessToken: 'test-token' },
      }),
    });

    controller.prepare('session-1', 'gemini', 'en', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('session-1', 'gemini', 'en', 2);
    await controller.dispose('session-1', 'gemini');

    expect(events).toEqual([
      'provider-dispose',
      'tracks',
      'output-clear',
      'input-stop',
      'output-stop',
    ]);
  });

  it('keeps legacy direct cleanup clearing output before stopping resources', async () => {
    const events = [];
    const track = new FakeTrack();
    track.stop = vi.fn(() => events.push('tracks'));
    const controller = new LiveDubbingController();
    controller.prepare('legacy-session', 'gemini', null, 0);
    const activeSession = controller.currentSession;
    activeSession.stream = createStream(track);
    activeSession.inputPipeline = { stop: vi.fn(() => events.push('input-stop')) };
    activeSession.outputPlayer = {
      clear: vi.fn(() => events.push('output-clear')),
      stop: vi.fn(() => events.push('output-stop')),
    };

    await controller._cleanupSessionResources(activeSession);

    expect(events).toEqual([
      'tracks',
      'output-clear',
      'input-stop',
      'output-stop',
    ]);
    expect(activeSession.outputPlayer).toBeNull();
  });

  it('ignores late provider callbacks after disposal', async () => {
    const { controller, track, clients, accepted, notify, callbacks } = createMediaStreamHarness();

    controller.prepare('session-1', 'gemini', 'fr', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('session-1', 'gemini', 'fr', 2);
    await controller.dispose('session-1', 'gemini');

    expect(() => {
      callbacks().onSetupComplete();
      callbacks().onPlaybackAccepted({ accepted: true });
      callbacks().onError(new Error('late'));
      callbacks().onClose({ code: 1000 });
    }).not.toThrow();
    expect(notify).not.toHaveBeenCalled();
    expect(accepted).not.toHaveBeenCalled();
    expect(clients[0].dispose).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(controller.getTelemetry().milestones.firstTranslatedAudioAcceptedByPlayback).toBeNull();
  });

  it('stops a pending provider connection without publishing', async () => {
    let resolveConnect;
    const { controller, track, clients } = createMediaStreamHarness({
      makeClient: () => ({
        connect: vi.fn(() => new Promise(resolve => { resolveConnect = resolve; })),
        dispose: vi.fn(async () => {}),
      }),
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    const connecting = controller.connectProvider('session-1', 'gemini', 'fr', 2);
    await vi.waitFor(() => expect(clients[0].connect).toHaveBeenCalledOnce());

    const stopping = controller.dispose('session-1', 'gemini');
    expect(clients[0].dispose).toHaveBeenCalledOnce();

    resolveConnect();
    await expect(connecting).resolves.toMatchObject({ success: false, ignored: true });
    await expect(stopping).resolves.toMatchObject({ success: true, disposed: true });
    expect(clients[0].dispose).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('restarts with a fresh session after dispose', async () => {
    const track1 = new FakeTrack();
    const track2 = new FakeTrack();
    const { controller, clients } = createMediaStreamHarness({
      controllerOptions: {
        mediaDevices: {
          getUserMedia: vi.fn()
            .mockResolvedValueOnce(createStream(track1))
            .mockResolvedValueOnce(createStream(track2)),
        },
      },
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('session-1', 'gemini', 'fr', 2);
    await controller.dispose('session-1', 'gemini');
    expect(clients).toHaveLength(1);
    expect(clients[0].dispose).toHaveBeenCalledOnce();
    expect(track1.stop).toHaveBeenCalledOnce();

    controller.prepare('session-2', 'gemini', 'fr', 0);
    await controller.consume('session-2', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('session-2', 'gemini', 'fr', 2);
    expect(clients).toHaveLength(2);
    expect(clients[1].connect).toHaveBeenCalledOnce();
    expect(clients[1].connect.mock.calls[0][0].sourceStream.getAudioTracks()[0]).toBe(track2);
    expect(track2.stop).not.toHaveBeenCalled();
    expect(controller.status()).toMatchObject({ active: true, status: LIVE_DUBBING_STATUS.RUNNING });

    await controller.dispose('session-2', 'gemini');
    expect(clients[1].dispose).toHaveBeenCalledOnce();
    expect(track2.stop).toHaveBeenCalledOnce();
  });

  it('fails PREPARE on an unsupported provider audio mode, before any audio resource', async () => {
    const track = new FakeTrack();
    const getUserMedia = vi.fn(async () => createStream(track));
    const create = vi.fn(() => ({ connect: vi.fn(), close: vi.fn() }));
    const requestBootstrap = vi.fn();
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia },
      providerRegistry: { create, getAudioMode: () => 'bogus-mode' },
      requestBootstrap,
      notify: vi.fn(),
    });

    expect(controller.prepare('session-1', 'gemini', 'fr', 0))
      .toMatchObject({ success: false, error: 'LIVE_DUBBING_AUDIO_MODE_UNSUPPORTED' });
    expect(controller.currentSession).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(requestBootstrap).not.toHaveBeenCalled();
    expect(track.stop).not.toHaveBeenCalled();

    // Repeat PREPARE fails identically without creating anything.
    expect(controller.prepare('session-1', 'gemini', 'fr', 0))
      .toMatchObject({ success: false, error: 'LIVE_DUBBING_AUDIO_MODE_UNSUPPORTED' });
    expect(controller.currentSession).toBeNull();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('keeps the pcm path explicit end to end', async () => {
    const track = new FakeTrack();
    const inputPipeline = {
      onFrame: null,
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      clear: vi.fn(),
      enqueuePcm16: vi.fn(() => ({ accepted: true })),
      resetEpoch: vi.fn(),
    };
    const provider = {
      connect: vi.fn(async () => providerCallbacks.onSetupComplete()),
      sendAudio: vi.fn(() => true),
      close: vi.fn(),
    };
    let providerCallbacks;
    const accepted = vi.fn();
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipelineFactory: vi.fn(options => {
        inputPipeline.onFrame = options.onFrame;
        return inputPipeline;
      }),
      outputPlayerFactory: vi.fn(() => outputPlayer),
      providerClientFactory: vi.fn(options => {
        providerCallbacks = options.callbacks;
        return provider;
      }),
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'fr',
        bootstrap: { accessToken: 'test-token' },
      }),
      onPlaybackAccepted: accepted,
      notify: vi.fn(),
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    const captured = await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    expect(controller.currentSession.audioMode).toBe(LIVE_DUBBING_AUDIO_MODES.PCM);
    vi.spyOn(controller.currentSession.audioEngine, 'setOriginalVolume').mockResolvedValue(0.35);
    await expect(controller.setOriginalVolume('session-1', 'gemini', 0.35, 1)).resolves.toMatchObject({
      success: true,
      originalVolume: 0.35,
    });
    expect(captured).toMatchObject({
      ack: 'MEDIA_ACQUIRED',
      audioPathReady: true,
      inputPipelineReady: true,
      outputPipelineReady: true,
    });

    await controller.connectProvider('session-1', 'gemini', 'fr', 2);
    expect(provider.connect).toHaveBeenCalledWith({
      bootstrap: { accessToken: 'test-token' },
      targetLanguage: 'fr',
    });
    expect(provider.connect.mock.calls[0][0]).not.toHaveProperty('sourceStream');

    inputPipeline.onFrame({ buffer: new ArrayBuffer(2), sampleCount: 1, sampleRate: 16_000 });
    expect(provider.sendAudio).toHaveBeenCalledOnce();
    providerCallbacks.onAudio(new Uint8Array([1]));
    expect(outputPlayer.enqueuePcm16).toHaveBeenCalledOnce();
    expect(controller.getTelemetry()).toMatchObject({ inputSentFrames: 1, translatedAudioChunks: 1 });

    // Player-driven acceptance still owns the milestone on the pcm path.
    outputPlayer.onPlaybackAccepted({ accepted: true, sampleCount: 5 });
    expect(controller.getTelemetry().milestones.firstTranslatedAudioAcceptedByPlayback)
      .toEqual(expect.any(Number));
    expect(accepted).toHaveBeenCalledWith({ accepted: true, sampleCount: 5 });

    await controller.dispose('session-1', 'gemini');
    expect(provider.close).toHaveBeenCalledOnce();
    expect(provider.dispose).toBeUndefined();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('rejects playback claims from a pcm provider callback', async () => {
    const track = new FakeTrack();
    const provider = {
      connect: vi.fn(async () => providerCallbacks.onSetupComplete()),
      sendAudio: vi.fn(() => true),
      close: vi.fn(),
    };
    let providerCallbacks;
    const accepted = vi.fn();
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipelineFactory: vi.fn(() => ({
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
      })),
      outputPlayerFactory: vi.fn(() => ({
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        clear: vi.fn(),
      })),
      providerClientFactory: vi.fn(options => {
        providerCallbacks = options.callbacks;
        return provider;
      }),
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'fr',
        bootstrap: { accessToken: 'test-token' },
      }),
      onPlaybackAccepted: accepted,
      notify: vi.fn(),
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('session-1', 'gemini', 'fr', 2);

    // The provider callback is exposed but must not claim playback on the
    // pcm path, where the player owns the milestone.
    providerCallbacks.onPlaybackAccepted({ accepted: true, sampleCount: 5 });
    expect(controller.getTelemetry().milestones.firstTranslatedAudioAcceptedByPlayback).toBeNull();
    expect(accepted).not.toHaveBeenCalled();

    await controller.dispose('session-1', 'gemini');
  });

  it('routes factory exceptions to the controller error boundary', async () => {
    const track = new FakeTrack();
    const failure = new Error('factory boom');
    const notify = vi.fn();
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipeline: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}) },
      outputPlayer: { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), clear: vi.fn() },
      providerRegistry: {
        getAudioMode: () => LIVE_DUBBING_AUDIO_MODES.PCM,
        create: () => { throw failure; },
      },
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'fr',
        bootstrap: { accessToken: 'test-token' },
      }),
      notify,
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    await controller.consume('session-1', 'gemini', 'stream-secret', 1);
    // Not masked as unavailable: the exception reaches the connect error
    // boundary and terminalizes the session like any provider failure.
    await expect(controller.connectProvider('session-1', 'gemini', 'fr', 2))
      .resolves.toMatchObject({ success: false, error: 'LIVE_DUBBING_PROVIDER_ERROR' });
    expect(controller.status()).toMatchObject({
      status: LIVE_DUBBING_STATUS.ERROR,
      lastError: 'LIVE_DUBBING_PROVIDER_ERROR',
    });
    expect(notify).toHaveBeenCalledOnce();
    expect(JSON.stringify(notify.mock.calls)).not.toContain('factory boom');
    expect(track.stop).toHaveBeenCalledOnce();

    await controller.dispose('session-1', 'gemini');
  });

  it('forwards current normalized transcript callbacks with one shared sequence', async () => {
    const track = new FakeTrack();
    const notifyTranscript = vi.fn();
    let providerCallbacks;
    const provider = {
      connect: vi.fn(async () => providerCallbacks.onSetupComplete()),
      sendAudio: vi.fn(() => true),
      close: vi.fn(),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      inputPipelineFactory: vi.fn(() => ({ start: vi.fn(async () => {}), stop: vi.fn(async () => {}) })),
      outputPlayerFactory: vi.fn(() => ({
        start: vi.fn(async () => {}),
        stop: vi.fn(async () => {}),
        clear: vi.fn(),
      })),
      providerClientFactory: vi.fn(options => {
        providerCallbacks = options.callbacks;
        return provider;
      }),
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'fr',
        bootstrap: { accessToken: 'token' },
      }),
      notify: vi.fn(),
      notifyTranscript,
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    await controller.consume('session-1', 'gemini', 'stream-id', 1);
    await controller.connectProvider('session-1', 'gemini', 'fr', 2);
    providerCallbacks.onTranslatedTranscript({ kind: 'translated', text: 'bonjour' });
    providerCallbacks.onTranslatedTranscript({ kind: 'translated', text: ' monde' });
    providerCallbacks.onOriginalTranscript({ kind: 'source', text: 'source' });

    expect(notifyTranscript).toHaveBeenNthCalledWith(1, {
      action: LIVE_DUBBING_ACTIONS.TRANSLATED_TRANSCRIPT,
      data: {
        sessionId: 'session-1',
        providerId: 'gemini',
        eventSequence: 3,
        transcriptSequence: 1,
        transcript: { kind: 'translated', text: 'bonjour' },
      },
    });
    expect(notifyTranscript).toHaveBeenNthCalledWith(2, expect.objectContaining({
      data: expect.objectContaining({
        eventSequence: 3,
        transcriptSequence: 2,
        transcript: { kind: 'translated', text: ' monde' },
      }),
    }));
    expect(notifyTranscript).toHaveBeenNthCalledWith(3, expect.objectContaining({
      action: LIVE_DUBBING_ACTIONS.ORIGINAL_TRANSCRIPT,
      data: expect.objectContaining({
        transcriptSequence: 3,
        transcript: { kind: 'source', text: 'source' },
      }),
    }));

    const staleCallback = providerCallbacks.onTranslatedTranscript;
    await controller.dispose('session-1', 'gemini');
    staleCallback({ kind: 'translated', text: 'late' });
    expect(notifyTranscript).toHaveBeenCalledTimes(3);
  });

  it('keeps the connecting sequence stable before an early setup transcript', async () => {
    const track = new FakeTrack();
    const notifyTranscript = vi.fn();
    let providerCallbacks;
    let resolveSetup;
    const setupPromise = new Promise(resolve => { resolveSetup = resolve; });
    const provider = {
      connect: vi.fn(() => {
        providerCallbacks.onSetupComplete();
        providerCallbacks.onOriginalTranscript({ kind: 'source', text: 'hello' });
        providerCallbacks.onTranslatedTranscript({ kind: 'translated', text: 'bonjour' });
        return setupPromise;
      }),
      sendAudio: vi.fn(() => true),
      close: vi.fn(),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
       inputPipelineFactory: vi.fn(() => ({ start: vi.fn(async () => {}), stop: vi.fn(async () => {}) })),
       outputPlayerFactory: vi.fn(() => ({
         start: vi.fn(async () => {}),
         stop: vi.fn(async () => {}),
         clear: vi.fn(),
       })),
       audioContextFactory: vi.fn(async () => createOriginalAudioContext()),
      providerClientFactory: vi.fn(options => {
        providerCallbacks = options.callbacks;
        return provider;
      }),
      requestBootstrap: vi.fn().mockResolvedValue({
        success: true,
        providerId: 'gemini',
        targetLanguage: 'fr',
        bootstrap: { accessToken: 'token' },
      }),
      notify: vi.fn(),
      notifyTranscript,
    });

    controller.prepare('session-1', 'gemini', 'fr', 0);
    await controller.consume('session-1', 'gemini', 'stream-id', 1);
    const connectPromise = controller.connectProvider('session-1', 'gemini', 'fr', 2);

     await vi.waitFor(() => expect(notifyTranscript).toHaveBeenCalledTimes(2));
      expect(notifyTranscript).toHaveBeenCalledWith(expect.objectContaining({
       data: expect.objectContaining({ eventSequence: 3, transcriptSequence: 1, transcript: { kind: 'source', text: 'hello' } }),
      }));
      expect(notifyTranscript).toHaveBeenNthCalledWith(2, expect.objectContaining({
        data: expect.objectContaining({ eventSequence: 3, transcriptSequence: 2 }),
      }));
     expect(controller.currentSession.status).toBe(LIVE_DUBBING_STATUS.CONNECTING_PROVIDER);
     expect(controller.currentSession.eventSequence).toBe(2);

     await expect(controller.setOriginalVolume('session-1', 'gemini', 0.25, 2))
       .resolves.toMatchObject({
         success: true,
         eventSequence: 2,
         status: LIVE_DUBBING_STATUS.CONNECTING_PROVIDER,
       });
     await expect(controller.setDubbedVolume('session-1', 'gemini', 0.75, 2))
       .resolves.toMatchObject({
         success: true,
         eventSequence: 2,
         status: LIVE_DUBBING_STATUS.CONNECTING_PROVIDER,
       });
     expect(controller.currentSession.eventSequence).toBe(2);

     resolveSetup();
     await expect(connectPromise).resolves.toMatchObject({
       success: true,
       ack: 'PROVIDER_READY',
       eventSequence: 3,
     });
     expect(controller.currentSession.status).toBe(LIVE_DUBBING_STATUS.RUNNING);
     expect(controller.currentSession.eventSequence).toBe(3);
     await controller.dispose('session-1', 'gemini');
   });

  it('suppresses translated transcript callbacks from stale provider generations and sessions', () => {
    const notifyTranscript = vi.fn();
    const controller = new LiveDubbingController({ notifyTranscript });
    const currentSession = {
      sessionId: 'session-current',
      providerId: 'gemini',
      eventSequence: 7,
      providerGeneration: 2,
      providerClient: {},
      setupComplete: true,
      terminalRequested: false,
      disposing: false,
      transcriptSequence: 0,
    };
    const staleSession = { ...currentSession, sessionId: 'session-stale' };
    controller.currentSession = currentSession;

    controller._handleProviderTranslatedTranscript(staleSession, 2, {
      kind: 'translated',
      text: 'stale session',
    });
    controller._handleProviderTranslatedTranscript(currentSession, 1, {
      kind: 'translated',
      text: 'stale generation',
    });
    controller._handleProviderTranslatedTranscript(currentSession, 2, {
      kind: 'translated',
      text: 'current',
    });

    expect(notifyTranscript).toHaveBeenCalledOnce();
    expect(notifyTranscript).toHaveBeenCalledWith({
      action: LIVE_DUBBING_ACTIONS.TRANSLATED_TRANSCRIPT,
      data: {
        sessionId: 'session-current',
        providerId: 'gemini',
        eventSequence: 7,
        transcriptSequence: 1,
        transcript: { kind: 'translated', text: 'current' },
      },
    });
  });

  it('mutes synchronously, joins duplicate PAUSE, fences callbacks and leaves capture alive until STOP', async () => {
    const track = new FakeTrack();
    let callbacks;
    let releaseClose;
    const closePending = new Promise(resolve => { releaseClose = resolve; });
    const inputPipeline = {
      start: vi.fn(async () => {}), stop: vi.fn(async () => {}),
      pauseInput: vi.fn(async () => {}),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}), stop: vi.fn(async () => {}), clear: vi.fn(),
      setPlaybackMuted: vi.fn(muted => muted), resetEpochAndWait: vi.fn(async epoch => epoch),
      setVolume: vi.fn(async () => {}),
      enqueuePcm16: vi.fn(() => ({ accepted: true })),
    };
    const provider = {
      connect: vi.fn(async () => callbacks.onSetupComplete()),
      sendAudio: vi.fn(() => true), dispose: vi.fn(() => closePending),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      requestBootstrap: vi.fn(async () => ({ success: true, providerId: 'gemini', targetLanguage: 'fr', bootstrap: {} })),
      inputPipelineFactory: vi.fn(options => { inputPipeline.onFrame = options.onFrame; return inputPipeline; }),
      outputPlayerFactory: vi.fn(() => outputPlayer),
      providerClientFactory: vi.fn(options => { callbacks = options.callbacks; return provider; }),
    });
    controller.prepare('pause-session', 'gemini', 'fr', 0);
    await controller.consume('pause-session', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('pause-session', 'gemini', 'fr', 2);
    const session = controller.currentSession;
    const oldGeneration = session.providerGeneration;
    inputPipeline.onFrame({ buffer: new ArrayBuffer(2), sampleCount: 1, sampleRate: 16_000 });
    const muteCallsBeforePause = outputPlayer.setPlaybackMuted.mock.calls.length;
    const pause = controller.handle({ action: LIVE_DUBBING_ACTIONS.MEDIA_PAUSE,
      sessionId: session.sessionId, providerId: session.providerId,
      eventSequence: session.eventSequence, mediaSequence: 1 });
    expect(outputPlayer.setPlaybackMuted).toHaveBeenCalledWith(true);
    expect(session.dubbedVolume).toBe(1);
    expect(session.setupComplete).toBe(false);
    expect(callbacks.onAudio(new Uint8Array([1]))).toBeUndefined();
    await expect(controller.setDubbedVolume(session.sessionId, session.providerId, 0.4,
      session.eventSequence)).resolves.toMatchObject({ success: true, dubbedVolume: 0.4 });
    expect(session.audioEngine.getDubbedVolume()).toBe(0.4);
    expect(outputPlayer.setPlaybackMuted.mock.calls.slice(muteCallsBeforePause)
      .every(([muted]) => muted === true)).toBe(true);
    inputPipeline.onFrame({ buffer: new ArrayBuffer(2), sampleCount: 1, sampleRate: 16_000 });
    expect(provider.sendAudio).toHaveBeenCalledTimes(1);
    const duplicate = controller.pauseMedia(session.sessionId, session.providerId,
      session.eventSequence, 1);
    expect(duplicate).toBe(pause);
    expect(session.pendingProviderShutdowns.size).toBe(1);
    expect(track.stop).not.toHaveBeenCalled();
    const stop = controller.dispose(session.sessionId, session.providerId);
    expect(track.stop).toHaveBeenCalledOnce();
    releaseClose();
    await expect(pause).resolves.toMatchObject({ success: false, ignored: true });
    await expect(stop).resolves.toMatchObject({ success: true, disposed: true });
    expect(session.pendingProviderShutdowns.size).toBe(0);
    expect(provider.dispose).toHaveBeenCalledOnce();
    expect(inputPipeline.pauseInput).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(session.providerGeneration).not.toBe(oldGeneration);
  });

  it('ignores PAUSE with mismatched identity, revision, or media sequence', () => {
    const controller = new LiveDubbingController();
    controller.currentSession = { sessionId: 's', providerId: 'gemini', eventSequence: 4,
      status: LIVE_DUBBING_STATUS.RUNNING, mediaSequence: 0 };
    for (const message of [
      { sessionId: 'other', providerId: 'gemini', eventSequence: 4, mediaSequence: 1 },
      { sessionId: 's', providerId: 'gemini', eventSequence: 3, mediaSequence: 1 },
      { sessionId: 's', providerId: 'gemini', eventSequence: 4, mediaSequence: 0 },
    ]) {
      expect(controller.handle({ action: LIVE_DUBBING_ACTIONS.MEDIA_PAUSE, ...message }))
        .toMatchObject({ success: false, ignored: true });
    }
  });

  it('gates OpenAI cloned media and remote playback before awaiting shutdown', async () => {
    const track = new FakeTrack();
    let callbacks;
    let releaseClose;
    const closing = new Promise(resolve => { releaseClose = resolve; });
    const inputPipeline = { start: vi.fn(async () => {}), stop: vi.fn(async () => {}), pauseInput: vi.fn(async () => {}) };
    const gateOrder = [];
    const provider = {
      connect: vi.fn(async () => callbacks.onSetupComplete()),
      setMediaGateOpen: vi.fn(open => { gateOrder.push(`gate:${open}`); }),
      dispose: vi.fn(() => closing),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      providerRegistry: { getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM) },
      requestBootstrap: vi.fn(async () => ({ success: true, providerId: 'openai', targetLanguage: 'en-US', bootstrap: {} })),
      inputPipelineFactory: vi.fn(options => { inputPipeline.onFrame = options.onFrame; return inputPipeline; }),
      providerClientFactory: vi.fn(options => { callbacks = options.callbacks; return provider; }),
    });
    controller.prepare('openai-pause', 'openai', 'en-US', 0);
    await controller.consume('openai-pause', 'openai', 'stream-secret', 1);
    await controller.connectProvider('openai-pause', 'openai', 'en-US', 2);
    const session = controller.currentSession;
    expect(session.status).toBe(LIVE_DUBBING_STATUS.RUNNING);
    const stoppedBeforePause = track.stop.mock.calls.length;
    const pause = controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1);
    expect(gateOrder).toEqual(['gate:false']);
    expect(track.stop).toHaveBeenCalledTimes(stoppedBeforePause);
    releaseClose();
    await expect(pause).resolves.toMatchObject({ success: true, paused: true });
    await controller.dispose(session.sessionId, session.providerId);
  });

  it('coalesces newer PAUSE revisions while capture and provider shutdown are pending', async () => {
    const track = new FakeTrack();
    let callbacks;
    let acknowledgeCapture;
    let finishProviderClose;
    const captureAck = new Promise(resolve => { acknowledgeCapture = resolve; });
    const providerClose = new Promise(resolve => { finishProviderClose = resolve; });
    const inputPipeline = {
      start: vi.fn(async () => {}), stop: vi.fn(async () => {}),
      pauseInput: vi.fn(() => captureAck),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}), stop: vi.fn(async () => {}), clear: vi.fn(),
      setPlaybackMuted: vi.fn(muted => muted), resetEpochAndWait: vi.fn(async epoch => epoch),
    };
    const provider = {
      connect: vi.fn(async () => callbacks.onSetupComplete()),
      sendAudio: vi.fn(() => true), dispose: vi.fn(() => providerClose),
    };
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      requestBootstrap: vi.fn(async () => ({ success: true, providerId: 'gemini', targetLanguage: 'fr', bootstrap: {} })),
      inputPipelineFactory: vi.fn(options => { inputPipeline.onFrame = options.onFrame; return inputPipeline; }),
      outputPlayerFactory: vi.fn(() => outputPlayer),
      providerClientFactory: vi.fn(options => { callbacks = options.callbacks; return provider; }),
    });
    controller.prepare('pause-revisions', 'gemini', 'fr', 0);
    await controller.consume('pause-revisions', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('pause-revisions', 'gemini', 'fr', 2);
    const session = controller.currentSession;
    const first = controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1);
    const newer = controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 2);
    expect(newer).toBe(first);
    expect(inputPipeline.pauseInput).toHaveBeenCalledOnce();
    expect(outputPlayer.resetEpochAndWait).toHaveBeenCalledOnce();
    expect(provider.dispose).toHaveBeenCalledOnce();
    expect(track.stop).not.toHaveBeenCalled();
    expect(session.terminalRequested).toBe(false);

    acknowledgeCapture();
    finishProviderClose();
    await expect(first).resolves.toMatchObject({ success: true, paused: true, mediaSequence: 2 });
    await expect(newer).resolves.toMatchObject({ success: true, paused: true, mediaSequence: 2 });
    expect(controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 3))
      .toMatchObject({ success: true, paused: true, mediaSequence: 3 });
    expect(controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1))
      .toMatchObject({ success: false, ignored: true });
    expect(inputPipeline.pauseInput).toHaveBeenCalledOnce();
    expect(outputPlayer.resetEpochAndWait).toHaveBeenCalledOnce();
    expect(provider.dispose).toHaveBeenCalledOnce();
    await controller.dispose(session.sessionId, session.providerId);
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('rebinds fresh providers while synchronized media stays gated until COMMIT', async () => {
    const track = new FakeTrack();
    const logger = { debug: vi.fn(), info: vi.fn() };
    let callbacks = [];
    const notifyTranscript = vi.fn();
    let deferInputResume = false;
    let releaseInputResume;
    const inputResumeAck = new Promise(resolve => { releaseInputResume = resolve; });
    const inputPipeline = {
      start: vi.fn(async () => {}), stop: vi.fn(async () => {}),
      pauseInput: vi.fn(async () => {}),
      resumeInput: vi.fn(() => (deferInputResume ? inputResumeAck : Promise.resolve())),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}), stop: vi.fn(async () => {}), clear: vi.fn(),
      setPlaybackMuted: vi.fn(muted => muted), setVolume: vi.fn(async () => {}),
      resetEpochAndWait: vi.fn(async epoch => epoch), enqueuePcm16: vi.fn(() => ({ accepted: true })),
    };
    const providers = [];
    const controller = new LiveDubbingController({
      logger,
      notifyTranscript,
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      requestBootstrap: vi.fn(async () => ({ success: true, providerId: 'gemini', targetLanguage: 'fr', bootstrap: {} })),
      inputPipelineFactory: vi.fn(options => { inputPipeline.onFrame = options.onFrame; return inputPipeline; }),
      outputPlayerFactory: vi.fn(() => outputPlayer),
      providerClientFactory: vi.fn(options => {
        callbacks.push(options.callbacks);
        const provider = {
          connect: vi.fn(async () => options.callbacks.onSetupComplete()),
          markMediaCommitted: vi.fn(),
          sendAudio: vi.fn(() => true), dispose: vi.fn(async () => {}),
        };
        providers.push(provider);
        return provider;
      }),
    });
    controller.prepare('rotation-session', 'gemini', 'fr', 0, { synchronizeMedia: true });
    await controller.consume('rotation-session', 'gemini', 'stream-secret', 1);
    const session = controller.currentSession;
    expect(session.mediaAdmissionClosed).toBe(true);
    await controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1);
    await expect(controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 2, 'rotation-2'))
      .resolves.toMatchObject({ success: true, ready: true, mediaSequence: 2, rotationId: 'rotation-2' });
    expect(logger.debug).toHaveBeenCalledWith(
      'Live dubbing media resume started | mediaSequence=2 | providerGeneration=2 | stage=reconnect',
    );
    expect(logger.info).toHaveBeenCalledWith(
      'Live dubbing provider reconnected | mediaSequence=2 | providerGeneration=2 | outcome=ready',
    );
    expect(controller.requestBootstrap).toHaveBeenCalledTimes(1);
    expect(controller.requestBootstrap.mock.calls[0][0].data).toMatchObject({
      sessionId: session.sessionId, eventSequence: session.eventSequence,
      mediaSequence: 2, rotationId: 'rotation-2',
    });
    expect(providers).toHaveLength(1);
    expect(controller.status(session.sessionId, session.providerId, session.eventSequence)).toMatchObject({
      status: LIVE_DUBBING_STATUS.RUNNING, mediaState: 'ready', mediaSequence: 2,
      rotationId: 'rotation-2',
    });
    const oldCallbacks = callbacks[0];
    const outputEnqueuesBeforePause = outputPlayer.enqueuePcm16.mock.calls.length;
    const transcriptsBeforePause = notifyTranscript.mock.calls.length;
    await controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 3);
    oldCallbacks.onAudio(new Uint8Array([1, 0]));
    oldCallbacks.onTranslatedTranscript({ kind: 'translated', text: 'stale while paused' });
    oldCallbacks.onOriginalTranscript({ kind: 'source', text: 'stale source while paused' });
    oldCallbacks.onError(Object.assign(new Error('stale provider error'), { code: 'STALE_PROVIDER_ERROR' }));
    oldCallbacks.onClose({ code: 1000, wasClean: true });
    await Promise.resolve();
    expect(outputPlayer.enqueuePcm16).toHaveBeenCalledTimes(outputEnqueuesBeforePause);
    expect(notifyTranscript).toHaveBeenCalledTimes(transcriptsBeforePause);
    expect(session.terminalRequested).toBe(false);
    expect(outputPlayer.enqueuePcm16).not.toHaveBeenCalled();
    expect(providers[0].sendAudio).not.toHaveBeenCalled();

    await controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 4, 'rotation-4');
    const outputEnqueuesBeforeReplacementCommit = outputPlayer.enqueuePcm16.mock.calls.length;
    const transcriptsBeforeReplacementCommit = notifyTranscript.mock.calls.length;
    oldCallbacks.onAudio(new Uint8Array([1, 0]));
    oldCallbacks.onTranslatedTranscript({ kind: 'translated', text: 'stale before commit' });
    oldCallbacks.onOriginalTranscript({ kind: 'source', text: 'stale source before commit' });
    await Promise.resolve();
    expect(outputPlayer.enqueuePcm16).toHaveBeenCalledTimes(outputEnqueuesBeforeReplacementCommit);
    expect(notifyTranscript).toHaveBeenCalledTimes(transcriptsBeforeReplacementCommit);
    await expect(controller.commitMedia(session.sessionId, session.providerId, session.eventSequence, 4, 'rotation-4'))
      .resolves.toMatchObject({ success: true, playing: true });
    expect(providers[1].markMediaCommitted).toHaveBeenCalledOnce();
    expect(session.mediaAdmissionClosed).toBe(false);

    expect(logger.debug).toHaveBeenCalledWith(
      'Live dubbing media commit started | mediaSequence=4 | providerGeneration=4 | stage=commit',
    );
    expect(logger.info).toHaveBeenCalledWith(
      'Live dubbing media committed | mediaSequence=4 | providerGeneration=4 | stage=playback | outcome=playing',
    );
    const diagnosticCalls = JSON.stringify([...logger.debug.mock.calls, ...logger.info.mock.calls]);
    expect([...logger.debug.mock.calls, ...logger.info.mock.calls]
      .every(call => call.length === 1 && typeof call[0] === 'string')).toBe(true);
    expect(diagnosticCalls).not.toContain('[object Object]');
    for (const secret of ['stream-secret', 'stale', 'rotation-4']) expect(diagnosticCalls).not.toContain(secret);

    const acceptedAudioBeforeStaleCallback = outputPlayer.enqueuePcm16.mock.calls.length;
    const acceptedTranscriptsBeforeStaleCallback = notifyTranscript.mock.calls.length;
    oldCallbacks.onAudio(new Uint8Array([1, 0]));
    oldCallbacks.onTranslatedTranscript({ kind: 'translated', text: 'stale after commit' });
    oldCallbacks.onOriginalTranscript({ kind: 'source', text: 'stale source after commit' });
    await Promise.resolve();
    expect(outputPlayer.enqueuePcm16).toHaveBeenCalledTimes(acceptedAudioBeforeStaleCallback);
    expect(notifyTranscript).toHaveBeenCalledTimes(acceptedTranscriptsBeforeStaleCallback);

    callbacks[1].onAudio(new Uint8Array([2, 0]));
    callbacks[1].onTranslatedTranscript({ kind: 'translated', text: 'current after commit' });
    callbacks[1].onOriginalTranscript({ kind: 'source', text: 'current source after commit' });
    await Promise.resolve();
    expect(outputPlayer.enqueuePcm16).toHaveBeenCalledTimes(acceptedAudioBeforeStaleCallback + 1);
    expect(notifyTranscript).toHaveBeenCalledTimes(acceptedTranscriptsBeforeStaleCallback + 2);
    inputPipeline.onFrame({ buffer: new ArrayBuffer(2), sampleCount: 1, sampleRate: 16_000 });
    expect(providers[1].sendAudio).toHaveBeenCalledOnce();
    expect(inputPipeline.resumeInput).toHaveBeenCalledOnce();

    await controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 5);
    await controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 6, 'rotation-6');
    deferInputResume = true;
    const staleCommit = controller.commitMedia(
      session.sessionId, session.providerId, session.eventSequence, 6, 'rotation-6',
    );
    await vi.waitFor(() => expect(inputPipeline.resumeInput).toHaveBeenCalledTimes(2));
    const unmuteCallsBeforeStop = outputPlayer.setPlaybackMuted.mock.calls.filter(([muted]) => muted === false).length;
    const stop = controller.dispose(session.sessionId, session.providerId);
    releaseInputResume();
    await expect(staleCommit).resolves.toMatchObject({ success: false, ignored: true });
    await expect(stop).resolves.toMatchObject({ success: true, disposed: true });
    expect(providers[2].markMediaCommitted).not.toHaveBeenCalled();
    expect(outputPlayer.setPlaybackMuted.mock.calls.filter(([muted]) => muted === false).length)
      .toBe(unmuteCallsBeforeStop);
    expect(providers[0].dispose).toHaveBeenCalledOnce();
    expect(providers[1].dispose).toHaveBeenCalledOnce();
    expect(providers[2].dispose).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('supersedes an in-flight Resume connect on PAUSE and permits only a fresh committed provider', async () => {
    let releaseFirstConnect;
    const firstConnect = new Promise(resolve => { releaseFirstConnect = resolve; });
    const clients = [];
    const callbacks = [];
    const accepted = vi.fn();
    const { controller, track } = createMediaStreamHarness({
      providerId: 'openai',
      targetLanguage: 'en-US',
      controllerOptions: { onPlaybackAccepted: accepted },
      makeClient: clientCallbacks => {
        const index = clients.length;
        callbacks.push(clientCallbacks);
        const client = {
          setMediaGateOpen: vi.fn(() => true),
          connect: vi.fn(() => index === 0
            ? firstConnect
            : Promise.resolve().then(() => clientCallbacks.onSetupComplete())),
          dispose: vi.fn(async () => {}),
        };
        clients.push(client);
        return client;
      },
    });
    controller.prepare('resume-connect-race', 'openai', 'en-US', 0, { synchronizeMedia: true });
    await controller.consume('resume-connect-race', 'openai', 'stream-secret', 1);
    const session = controller.currentSession;
    expect(session.eventSequence).toBe(2);
    await expect(controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1))
      .resolves.toMatchObject({ success: true, paused: true, mediaSequence: 1 });

    const staleResume = controller.resumeMedia(session.sessionId, session.providerId,
      session.eventSequence, 2, 'rotation-2');
    await vi.waitFor(() => expect(clients[0]?.connect).toHaveBeenCalledOnce());
    expect(session.mediaAdmissionClosed).toBe(true);
    expect(clients[0].setMediaGateOpen).toHaveBeenCalledWith(false);

    const pause = controller.pauseMedia(session.sessionId, session.providerId,
      session.eventSequence, 3);
    expect(clients[0].dispose).toHaveBeenCalledOnce();
    releaseFirstConnect();
    await expect(staleResume).resolves.toMatchObject({ success: false, ignored: true });
    await expect(pause).resolves.toMatchObject({ success: true, paused: true, mediaSequence: 3 });
    callbacks[0].onSetupComplete();
    callbacks[0].onPlaybackAccepted({ accepted: true });
    callbacks[0].onAudio(new Uint8Array([1, 0]));
    callbacks[0].onTranslatedTranscript({ kind: 'translated', text: 'stale generation' });
    expect(session.mediaAdmissionClosed).toBe(true);
    expect(session.setupComplete).toBe(false);
    expect(accepted).not.toHaveBeenCalled();

    await expect(controller.resumeMedia(session.sessionId, session.providerId,
      session.eventSequence, 4, 'rotation-4'))
      .resolves.toMatchObject({ success: true, ready: true, mediaSequence: 4, rotationId: 'rotation-4' });
    expect(clients).toHaveLength(2);
    expect(clients[1].connect).toHaveBeenCalledOnce();
    expect(clients[1].setMediaGateOpen).toHaveBeenCalledWith(false);
    expect(clients[1].setMediaGateOpen).not.toHaveBeenCalledWith(true);
    await expect(controller.commitMedia(session.sessionId, session.providerId,
      session.eventSequence, 4, 'rotation-4'))
      .resolves.toMatchObject({ success: true, playing: true });
    expect(clients[1].setMediaGateOpen).toHaveBeenCalledWith(true);
    callbacks[1].onPlaybackAccepted({ accepted: true });
    expect(accepted).toHaveBeenCalledOnce();
    expect(track.stop).not.toHaveBeenCalled();
    await controller.dispose(session.sessionId, session.providerId);
    expect(clients[1].dispose).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('STOP fences a Resume whose provider connect resolves late', async () => {
    let releaseConnect;
    const pendingConnect = new Promise(resolve => { releaseConnect = resolve; });
    const accepted = vi.fn();
    const { controller, track, clients, callbacks } = createMediaStreamHarness({
      providerId: 'openai',
      targetLanguage: 'en-US',
      controllerOptions: { onPlaybackAccepted: accepted },
      makeClient: providerCallbacks => ({
        setMediaGateOpen: vi.fn(() => true),
        connect: vi.fn(() => pendingConnect),
        dispose: vi.fn(async () => {}),
        callbacks: providerCallbacks,
      }),
    });
    controller.prepare('stop-resume-connect', 'openai', 'en-US', 0, { synchronizeMedia: true });
    await controller.consume('stop-resume-connect', 'openai', 'stream-secret', 1);
    const session = controller.currentSession;
    await expect(controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1))
      .resolves.toMatchObject({ success: true, paused: true, mediaSequence: 1 });

    const resume = controller.resumeMedia(session.sessionId, session.providerId,
      session.eventSequence, 2, 'rotation-2');
    await vi.waitFor(() => expect(clients[0].connect).toHaveBeenCalledOnce());
    expect(session.mediaAdmissionClosed).toBe(true);
    expect(clients[0].setMediaGateOpen).toHaveBeenCalledWith(false);

    const stop = controller.dispose(session.sessionId, session.providerId);
    expect(track.stop).toHaveBeenCalledOnce();
    releaseConnect();
    await expect(resume).resolves.toMatchObject({ success: false, ignored: true });
    await expect(stop).resolves.toMatchObject({ success: true, disposed: true });
    callbacks().onSetupComplete();
    callbacks().onAudio(new Uint8Array([1, 0]));
    callbacks().onTranslatedTranscript({ kind: 'translated', text: 'late provider output' });
    callbacks().onOriginalTranscript({ kind: 'source', text: 'late source transcript' });
    callbacks().onPlaybackAccepted({ accepted: true });
    await Promise.resolve();

    expect(controller.currentSession).toBeNull();
    expect(controller.status('stop-resume-connect', 'openai').active).toBe(false);
    expect(clients[0].setMediaGateOpen).not.toHaveBeenCalledWith(true);
    expect(clients[0].dispose).toHaveBeenCalledOnce();
    expect(accepted).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(controller.commitMedia('stop-resume-connect', 'openai', session.eventSequence, 2, 'rotation-2'))
      .toMatchObject({ success: false, ignored: true });
  });

  it('keeps each OpenAI provider gate closed through offer/setup until COMMIT', async () => {
    const track = new FakeTrack();
    const stream = createStream(track);
    let factoryOptions;
    const gateCalls = [];
    const providers = [];
    let deferVolume = false;
    let releaseVolume;
    const deferredVolume = new Promise(resolve => { releaseVolume = resolve; });
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => stream) },
      providerRegistry: { getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.MEDIA_STREAM) },
      requestBootstrap: vi.fn(async () => ({ success: true, providerId: 'openai', targetLanguage: 'en-US', bootstrap: {} })),
      providerClientFactory: vi.fn(options => {
        factoryOptions = options;
        const provider = {
          setMediaGateOpen: vi.fn(open => { gateCalls.push([providers.length, open]); return true; }),
          setDubbedVolume: vi.fn(() => (deferVolume ? deferredVolume : Promise.resolve())),
          connect: vi.fn(async options => {
            expect(gateCalls.at(-1)).toEqual([providers.length, false]);
            expect(options.sourceStream).toBe(stream);
            factoryOptions.callbacks.onSetupComplete();
          }),
          dispose: vi.fn(async () => {}),
        };
        providers.push(provider);
        return provider;
      }),
    });
    controller.prepare('openai-rotation', 'openai', 'en-US', 0, { synchronizeMedia: true });
    await controller.consume('openai-rotation', 'openai', 'stream-secret', 1);
    const session = controller.currentSession;
    await controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1);
    await controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 2, 'openai-2');
    expect(gateCalls).toContainEqual([1, false]);
    expect(gateCalls).not.toContainEqual([1, true]);
    await controller.setDubbedVolume(session.sessionId, session.providerId, 0.35, session.eventSequence);
    deferVolume = true;
    const staleCommit = controller.commitMedia(
      session.sessionId, session.providerId, session.eventSequence, 2, 'openai-2',
    );
    await vi.waitFor(() => expect(providers[0].setDubbedVolume).toHaveBeenLastCalledWith(0.35));
    const supersedingPause = controller.pauseMedia(
      session.sessionId, session.providerId, session.eventSequence, 3,
    );
    const newerPause = controller.pauseMedia(
      session.sessionId, session.providerId, session.eventSequence, 4,
    );
    expect(newerPause).toBe(supersedingPause);
    await expect(supersedingPause).resolves.toMatchObject({ success: true, paused: true, mediaSequence: 4 });
    await expect(newerPause).resolves.toMatchObject({ success: true, paused: true, mediaSequence: 4 });
    releaseVolume();
    await expect(staleCommit).resolves.toMatchObject({ success: false, ignored: true });
    expect(gateCalls).not.toContainEqual([1, true]);

    deferVolume = false;
    await controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 5, 'openai-5');
    await controller.commitMedia(session.sessionId, session.providerId, session.eventSequence, 5, 'openai-5');
    expect(providers[1].setDubbedVolume).toHaveBeenLastCalledWith(0.35);
    expect(gateCalls).toContainEqual([2, true]);
    expect(track.stop).not.toHaveBeenCalled();
    await controller.dispose(session.sessionId, session.providerId);
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('keeps capture after resume setup and mint failures, then fails closed on a gate error', async () => {
    const track = new FakeTrack();
    let callbacks;
    const requestBootstrap = vi.fn()
      .mockResolvedValueOnce({ success: true, providerId: 'gemini', targetLanguage: 'fr', bootstrap: {} })
      .mockResolvedValueOnce({ success: false })
      .mockResolvedValueOnce({ success: true, providerId: 'gemini', targetLanguage: 'fr', bootstrap: {} })
      .mockResolvedValueOnce({ success: true, providerId: 'gemini', targetLanguage: 'fr', bootstrap: {} });
    const inputPipeline = {
      start: vi.fn(async () => {}), stop: vi.fn(async () => {}),
      pauseInput: vi.fn(async () => {}), resumeInput: vi.fn(async () => {}),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}), stop: vi.fn(async () => {}), clear: vi.fn(),
      setPlaybackMuted: vi.fn(muted => muted), setVolume: vi.fn(async () => {}),
      resetEpochAndWait: vi.fn(async epoch => epoch), enqueuePcm16: vi.fn(() => ({ accepted: true })),
    };
    const providers = [];
    const notify = vi.fn();
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      requestBootstrap,
      notify,
      inputPipelineFactory: vi.fn(options => { inputPipeline.onFrame = options.onFrame; return inputPipeline; }),
      outputPlayerFactory: vi.fn(() => outputPlayer),
      providerClientFactory: vi.fn(options => {
        callbacks = options.callbacks;
        const index = providers.length;
        const provider = {
          connect: vi.fn(async () => {
            if (index === 0) throw new Error('provider setup rejected');
            options.callbacks.onSetupComplete();
          }),
          sendAudio: vi.fn(() => true), dispose: vi.fn(async () => {}),
        };
        providers.push(provider);
        return provider;
      }),
    });
    controller.prepare('mint-retry', 'gemini', 'fr', 0, { synchronizeMedia: true });
    await controller.consume('mint-retry', 'gemini', 'stream-secret', 1);
    const session = controller.currentSession;
    await controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1);
    await expect(controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 2, 'retry-2'))
      .resolves.toMatchObject({ success: false, error: 'LIVE_DUBBING_MEDIA_RESUME_FAILED' });
    expect(controller.currentSession).toBe(session);
    expect(track.stop).not.toHaveBeenCalled();
    expect(controller.status(session.sessionId, session.providerId, session.eventSequence)).toMatchObject({
      active: true, mediaState: 'error', mediaSequence: 2, mediaError: 'LIVE_DUBBING_MEDIA_RESUME_FAILED',
    });
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({
      action: LIVE_DUBBING_ACTIONS.MEDIA_STATE_CHANGED,
      data: expect.objectContaining({ mediaState: 'error', mediaError: 'LIVE_DUBBING_MEDIA_RESUME_FAILED' }),
    }));
    expect(providers[0].dispose).toHaveBeenCalledOnce();

    await expect(controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 3, 'retry-3'))
      .resolves.toMatchObject({ success: false, error: 'LIVE_DUBBING_MEDIA_RESUME_FAILED' });
    expect(controller.currentSession).toBe(session);
    expect(track.stop).not.toHaveBeenCalled();
    expect(providers[1].dispose).toHaveBeenCalledOnce();
    await expect(controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 4, 'retry-4'))
      .resolves.toMatchObject({ success: true, ready: true, mediaSequence: 4 });
    await controller.commitMedia(session.sessionId, session.providerId, session.eventSequence, 4, 'retry-4');
    callbacks.onAudio(new Uint8Array([1]));
    await controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 5);
    outputPlayer.setPlaybackMuted.mockReturnValue(false);
    await expect(controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 6, 'retry-6'))
      .resolves.toMatchObject({ success: false, error: 'LIVE_DUBBING_MEDIA_ROTATION_FAILED' });
    expect(controller.currentSession).toBeNull();
    expect(providers[2].dispose).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('commits PCM playback with the real engine/player mute return contract', async () => {
    const track = new FakeTrack();
    const port = {
      onmessage: null,
      start: vi.fn(),
      close: vi.fn(),
      postMessage: vi.fn(message => {
        if (message.type === 'reset') {
          queueMicrotask(() => port.onmessage?.({ data: {
            type: 'reset-complete', epoch: message.epoch, resetGeneration: message.resetGeneration,
          } }));
        }
      }),
    };
    const gainNode = { connect: vi.fn(), disconnect: vi.fn(), gain: { value: 1 } };
    const outputNode = { connect: vi.fn(), disconnect: vi.fn(), port };
    const outputContext = {
      sampleRate: 24_000,
      destination: {},
      audioWorklet: { addModule: vi.fn(async () => {}) },
      createGain: vi.fn(() => gainNode),
      resume: vi.fn(async () => {}),
      close: vi.fn(async () => {}),
    };
    const inputPipeline = {
      inputPaused: false,
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      pauseInput: vi.fn(async () => { inputPipeline.inputPaused = true; return true; }),
      resumeInput: vi.fn(async () => { inputPipeline.inputPaused = false; return true; }),
    };
    const providers = [];
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      providerRegistry: { getAudioMode: vi.fn(() => LIVE_DUBBING_AUDIO_MODES.PCM) },
      requestBootstrap: vi.fn(async () => ({ success: true, providerId: 'gemini', targetLanguage: 'fr', bootstrap: {} })),
      audioContextFactory: vi.fn(async () => outputContext),
      inputPipelineFactory: vi.fn(options => { inputPipeline.onFrame = options.onFrame; return inputPipeline; }),
      outputPlayerOptions: { audioWorkletNodeFactory: vi.fn(() => outputNode) },
      providerClientFactory: vi.fn(options => {
        const provider = {
          connect: vi.fn(async () => options.callbacks.onSetupComplete()),
          sendAudio: vi.fn(() => true), dispose: vi.fn(async () => {}),
        };
        providers.push(provider);
        return provider;
      }),
    });
    controller.prepare('pcm-real-commit', 'gemini', 'fr', 0, { synchronizeMedia: true });
    await controller.consume('pcm-real-commit', 'gemini', 'stream-secret', 1);
    const session = controller.currentSession;
    expect(session.audioEngine.outputPlayer).toBeInstanceOf(PcmOutputPlayer);
    expect(controller.status(session.sessionId, session.providerId, session.eventSequence)).toMatchObject({
      status: LIVE_DUBBING_STATUS.RUNNING,
      setupComplete: false,
      captureReady: true,
      synchronizeMedia: true,
      mediaState: 'paused',
      mediaSequence: 0,
    });
    expect(session.audioEngine.outputPlayer.playbackMuted).toBe(true);
    expect(gainNode.gain.value).toBe(0);

    await controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1);
    await controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 2, 'pcm-real-2');
    await expect(controller.commitMedia(session.sessionId, session.providerId, session.eventSequence, 2, 'pcm-real-2'))
      .resolves.toMatchObject({ success: true, playing: true });
    expect(session.audioEngine.outputPlayer.playbackMuted).toBe(false);
    expect(gainNode.gain.value).toBe(session.dubbedVolume);
    inputPipeline.onFrame({ buffer: new ArrayBuffer(2), sampleCount: 1, sampleRate: 16_000 });
    expect(providers[0].sendAudio).toHaveBeenCalledOnce();
    expect(track.stop).not.toHaveBeenCalled();
    await controller.dispose(session.sessionId, session.providerId);
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('STOP joins a provider rotation blocked on a deferred bootstrap grant', async () => {
    let releaseBootstrap;
    const delayedGrant = new Promise(resolve => { releaseBootstrap = resolve; });
    const requestBootstrap = vi.fn()
      .mockResolvedValueOnce({ success: true, providerId: 'gemini', targetLanguage: 'fr', bootstrap: {} })
      .mockReturnValueOnce(delayedGrant);
    const { controller, track, clients } = createMediaStreamHarness({
      makeClient: callbacks => ({
        setMediaGateOpen: vi.fn(() => true),
        connect: vi.fn(async () => callbacks.onSetupComplete()),
        dispose: vi.fn(async () => {}),
      }),
      controllerOptions: { requestBootstrap },
    });
    controller.prepare('stop-during-mint', 'gemini', 'fr', 0, { synchronizeMedia: false });
    await controller.consume('stop-during-mint', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('stop-during-mint', 'gemini', 'fr', 2);
    const session = controller.currentSession;
    await controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1);
    const resume = controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 2, 'mint-2');
    await vi.waitFor(() => expect(requestBootstrap).toHaveBeenCalledTimes(2));
    const stop = controller.dispose(session.sessionId, session.providerId);
    releaseBootstrap({ success: true, providerId: 'gemini', targetLanguage: 'fr', bootstrap: {} });
    await expect(resume).resolves.toMatchObject({ success: false, ignored: true });
    await expect(stop).resolves.toMatchObject({ success: true, disposed: true });
    expect(clients).toHaveLength(2);
    expect(clients[0].dispose).toHaveBeenCalledOnce();
    expect(clients[1].dispose).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('STOP waits for a late factory client and disposes it before cleanup settles', async () => {
    let releaseFactory;
    const lateFactory = new Promise(resolve => { releaseFactory = resolve; });
    const clients = [];
    let factoryCalls = 0;
    const { controller, track } = createMediaStreamHarness({
      controllerOptions: {
        providerClientFactory: vi.fn(options => {
          factoryCalls += 1;
          const client = {
            setMediaGateOpen: vi.fn(() => true),
            connect: vi.fn(async () => options.callbacks.onSetupComplete()),
            dispose: vi.fn(async () => {}),
          };
          clients.push(client);
          return factoryCalls === 1 ? client : lateFactory;
        }),
      },
    });
    controller.prepare('stop-during-factory', 'gemini', 'fr', 0, { synchronizeMedia: false });
    await controller.consume('stop-during-factory', 'gemini', 'stream-secret', 1);
    await controller.connectProvider('stop-during-factory', 'gemini', 'fr', 2);
    const session = controller.currentSession;
    await controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1);
    const resume = controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 2, 'factory-2');
    await vi.waitFor(() => expect(factoryCalls).toBe(2));
    const stop = controller.dispose(session.sessionId, session.providerId);
    const lateClient = {
      setMediaGateOpen: vi.fn(() => true),
      connect: vi.fn(async () => {}), dispose: vi.fn(async () => {}),
    };
    clients.push(lateClient);
    releaseFactory(lateClient);
    await expect(resume).resolves.toMatchObject({ success: false, ignored: true });
    await expect(stop).resolves.toMatchObject({ success: true, disposed: true });
    expect(lateClient.dispose).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('coalesces PAUSE while an OpenAI replacement factory is unresolved', async () => {
    let releaseFactory;
    const deferredClient = new Promise(resolve => { releaseFactory = resolve; });
    const clients = [];
    const gateCalls = [];
    let factoryCalls = 0;
    const { controller, track } = createMediaStreamHarness({
      providerId: 'openai',
      targetLanguage: 'en-US',
      controllerOptions: {
        providerClientFactory: vi.fn(options => {
          factoryCalls += 1;
          if (factoryCalls === 2) return deferredClient;
          const client = {
            setMediaGateOpen: vi.fn(open => { gateCalls.push(open); return true; }),
            connect: vi.fn(async () => options.callbacks.onSetupComplete()),
            dispose: vi.fn(async () => {}),
          };
          clients.push(client);
          return client;
        }),
      },
    });
    controller.prepare('pause-during-openai-factory', 'openai', 'en-US', 0, { synchronizeMedia: false });
    await controller.consume('pause-during-openai-factory', 'openai', 'stream-secret', 1);
    await controller.connectProvider('pause-during-openai-factory', 'openai', 'en-US', 2);
    const session = controller.currentSession;
    await controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1);
    const resume = controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 2, 'factory-2');
    await vi.waitFor(() => expect(factoryCalls).toBe(2));
    const pauseOne = controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 3);
    const pauseTwo = controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 4);
    expect(pauseTwo).toBe(pauseOne);
    const lateClient = {
      setMediaGateOpen: vi.fn(open => { gateCalls.push(open); return true; }),
      connect: vi.fn(async () => {}), dispose: vi.fn(async () => {}),
    };
    releaseFactory(lateClient);
    await expect(resume).resolves.toMatchObject({ success: false, ignored: true });
    await expect(pauseOne).resolves.toMatchObject({ success: true, paused: true, mediaSequence: 4 });
    await expect(pauseTwo).resolves.toMatchObject({ success: true, paused: true, mediaSequence: 4 });
    expect(session.terminalRequested).toBe(false);
    expect(controller.currentSession).toBe(session);
    expect(track.stop).not.toHaveBeenCalled();
    expect(lateClient.connect).not.toHaveBeenCalled();
    expect(lateClient.setMediaGateOpen).not.toHaveBeenCalledWith(true);
    expect(lateClient.dispose).toHaveBeenCalledOnce();
    expect(gateCalls).not.toContain(true);
    await controller.dispose(session.sessionId, session.providerId);
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('ignores stale resume capture failures after coalesced higher PAUSEs', async () => {
    const track = new FakeTrack();
    let pauseCalls = 0;
    let rejectCapture;
    const captureAck = new Promise((_, reject) => { rejectCapture = reject; });
    const inputPipeline = {
      start: vi.fn(async () => { inputPipeline.inputPaused = false; }), stop: vi.fn(async () => {}),
       pauseInput: vi.fn(() => {
         inputPipeline.inputPaused = true;
          return ++pauseCalls === 2 ? captureAck : Promise.resolve();
      }),
      resumeInput: vi.fn(async () => { inputPipeline.inputPaused = false; }),
    };
    const outputPlayer = {
      start: vi.fn(async () => {}), stop: vi.fn(async () => {}), clear: vi.fn(),
      setPlaybackMuted: vi.fn(muted => muted), setVolume: vi.fn(async () => {}),
      resetEpochAndWait: vi.fn(async epoch => epoch), enqueuePcm16: vi.fn(() => ({ accepted: true })),
    };
    const providers = [];
    const controller = new LiveDubbingController({
      mediaDevices: { getUserMedia: vi.fn(async () => createStream(track)) },
      requestBootstrap: vi.fn(async () => ({ success: true, providerId: 'gemini', targetLanguage: 'fr', bootstrap: {} })),
      inputPipelineFactory: vi.fn(options => { inputPipeline.onFrame = options.onFrame; return inputPipeline; }),
      outputPlayerFactory: vi.fn(() => outputPlayer),
      providerClientFactory: vi.fn(options => {
        const provider = {
          connect: vi.fn(async () => options.callbacks.onSetupComplete()),
          sendAudio: vi.fn(() => true), dispose: vi.fn(async () => {}),
        };
        providers.push(provider);
        return provider;
      }),
    });
    controller.prepare('pause-during-resume', 'gemini', 'fr', 0, { synchronizeMedia: true });
    await controller.consume('pause-during-resume', 'gemini', 'stream-secret', 1);
    const session = controller.currentSession;
    await controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 1);
    inputPipeline.inputPaused = false;
    const resume = controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 2, 'resume-2');
    await vi.waitFor(() => expect(inputPipeline.pauseInput).toHaveBeenCalledTimes(2));
    const resetsBeforePause = outputPlayer.resetEpochAndWait.mock.calls.length;
    const firstPause = controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 3);
    const newerPause = controller.pauseMedia(session.sessionId, session.providerId, session.eventSequence, 4);
    expect(newerPause).toBe(firstPause);
    expect(inputPipeline.pauseInput).toHaveBeenCalledTimes(3);
    expect(outputPlayer.resetEpochAndWait).toHaveBeenCalledTimes(resetsBeforePause + 1);
    expect(track.stop).not.toHaveBeenCalled();
    rejectCapture(new Error('superseded capture acknowledgement'));
    await expect(firstPause).resolves.toMatchObject({ success: true, paused: true, mediaSequence: 4 });
    await expect(newerPause).resolves.toMatchObject({ success: true, paused: true, mediaSequence: 4 });
    await expect(resume).resolves.toMatchObject({ success: false, ignored: true });
    expect(session.terminalRequested).toBe(false);
    await expect(controller.resumeMedia(session.sessionId, session.providerId, session.eventSequence, 5, 'resume-5'))
      .resolves.toMatchObject({ success: true, ready: true, mediaSequence: 5 });
    expect(controller.currentSession).toBe(session);
    expect(track.stop).not.toHaveBeenCalled();
    await controller.dispose(session.sessionId, session.providerId);
    expect(providers[0].dispose).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('keeps provider shutdown promises bound to their exact client identity', async () => {
    const controller = new LiveDubbingController();
    const stale = { dispose: vi.fn(async () => {}) };
    const replacement = { dispose: vi.fn(async () => {}) };
    const session = {
      providerClient: replacement,
      mediaShutdownClient: replacement,
      providerShutdownPromise: null,
      providerShutdownPromises: new WeakMap(),
      pendingProviderShutdowns: new Set(),
    };
    const staleClose = controller._shutdownProvider(session, stale);
    const replacementClose = controller._shutdownProvider(session, replacement);
    expect(controller._shutdownProvider(session, stale)).toBe(staleClose);
    expect(session.mediaShutdownClient).toBe(replacement);
    expect(session.providerShutdownPromise).toBe(replacementClose);
    await Promise.all([staleClose, replacementClose]);
    expect(stale.dispose).toHaveBeenCalledOnce();
    expect(replacement.dispose).toHaveBeenCalledOnce();
    expect(session.providerShutdownPromises).toBeInstanceOf(WeakMap);
    expect(session.pendingProviderShutdowns.size).toBe(0);
  });
});
