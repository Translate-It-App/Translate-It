export function normalizeSourceText(text) {
  return text
    ? text.replace(/[\u200b-\u200f\uFEFF\u0640\u2013\u2014]/g, '').replace(/\s+/g, ' ').trim()
    : '';
}

export function isSourceTextEquivalent(source, result) {
  return normalizeSourceText(source) === normalizeSourceText(result);
}
