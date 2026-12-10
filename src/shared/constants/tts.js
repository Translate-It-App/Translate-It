/**
 * TTS (Text-to-Speech) constants
 * Available audio engines
 */

// ===== TTS SYSTEM CONSTANTS =====
export const TTS_ENGINES = {
  GOOGLE: 'google',
  EDGE: 'edge'
};

export const normalizeTTSSpeechRate = (value) => {
  if (typeof value === 'string') {
    if (!value.trim()) return 1;
    value = Number(value);
  } else if (typeof value !== 'number') {
    return 1;
  }

  const rate = value;
  return Number.isFinite(rate) ? Math.min(2, Math.max(0.5, rate)) : 1;
};
