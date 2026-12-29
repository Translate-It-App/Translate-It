/**
 * Offline Blinded Semantic Quality Evaluation Tool — Main Controller
 *
 * Security & Blinding Guarantees:
 * - Zero innerHTML / outerHTML / insertAdjacentHTML / document.write usage.
 * - All source and translated text rendered exclusively via document.createTextNode().
 * - Allowlisted formatting elements only; links rendered inert without href.
 * - Default dataset answer key (./data/answer-key.json) is NOT fetched until the
 *   reviewer explicitly completes the session and confirms reveal.
 * - Imported datasets split immediately into separate storage keys; the
 *   answer key is never read during blind evaluation.
 * - Zero external network requests, CDNs, or analytics.
 */
import {
  CRITERIA,
  ISSUE_TAGS,
  MAX_NOTE_LENGTH,
  VOTE_OPTIONS,
  createEmptyResponse,
  cryptoRandomInt,
  cryptoShuffle,
  formatPairLabel,
  formatPairShort,
  generateSessionId,
  getLangDir,
  getLangLabel,
  splitImportedMatchedPairsDataset,
  validateAnswerKey,
  validateBlindDataset,
  validateProgressExport,
  validateSessionObject,
} from './schema.js';
import { computeRevealedReport, formatReportCsv, formatRatio } from './stats.js';

const STORAGE = {
  theme: 'ti_eval_theme',
  activeDatasetId: 'ti_eval_active_dataset_id',
  activeDatasetRef: 'ti_eval_active_dataset_ref',
  datasetPrefix: 'ti_eval_dataset:',
  keyPrefix: 'ti_eval_key:',
  sessionPrefix: 'ti_eval_session:',
};

const DEFAULT_BLIND_URL = './data/blind-cases.json';
const DEFAULT_KEY_URL = './data/answer-key.json';

const TAG_CLASS_MAP = {
  div: 'fmt-group',
  p: 'fmt-block',
  span: 'fmt-span',
  strong: 'fmt-strong',
  b: 'fmt-strong',
  em: 'fmt-em',
  i: 'fmt-em',
  a: 'fmt-link',
};

const OUTCOME_LABELS = {
  candidate: 'Candidate',
  baseline: 'Baseline',
  tie: 'تفاوت محسوسی ندارند',
  both_unacceptable: 'هر دو نامناسب',
  unable: 'قادر به ارزیابی نیستم',
  skipped: 'رد شده / بدون پاسخ',
};

const EVIDENCE_LABELS = {
  'previously-observed': 'شواهد قبلاً مشاهده‌شده (Previously Observed)',
  unseen: 'مجموعه دیده‌نشده (Unseen)',
  'synthetic-example': 'داده مصنوعی نمونه (Synthetic Example)',
  'custom-imported': 'مجموعه واردشده سفارشی',
};

const state = {
  blindDataset: null,
  datasetSource: 'default', // 'default' | 'custom'
  datasetStorageId: null, // datasetId for default, `${datasetId}@${datasetHash}` for custom
  session: null,
  sessionRevision: null,
  sessionGeneration: 0,
  sessionConflict: null, // null | { reason, storageId }
  setupKnownSession: null, // null | { corrupt: true } | { sessionId, revision }
  pendingNotes: new Map(), // caseId -> latest unsaved draft note
  view: 'setup', // 'setup' | 'evaluate' | 'results'
  revealedReport: null,
  selectedPairsDraft: new Set(),
  modalOpen: false,
  modalToken: 0,
  modalPreviousFocus: null,
  saveQueue: Promise.resolve(),
};

const headerEl = document.querySelector('.app-header');
const rootEl = document.getElementById('app-root');
const toastRegion = document.getElementById('toast-region');
const modalRoot = document.getElementById('modal-root');
const themeToggleBtn = document.getElementById('theme-toggle');
const themeLabelEl = document.getElementById('theme-label');
const importProgressInput = document.getElementById('import-progress-input');
const importDatasetInput = document.getElementById('import-dataset-input');

/* ---------------- Safe DOM helpers (no HTML string injection) ---------------- */

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'className') {
      node.className = v;
    } else if (k === 'text') {
      node.appendChild(document.createTextNode(String(v)));
    } else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v === true) {
      node.setAttribute(k, '');
    } else {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    if (child instanceof Node) {
      node.appendChild(child);
    } else {
      node.appendChild(document.createTextNode(String(child)));
    }
  }
  return node;
}

function clearNode(node) {
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}

function renderAstToFragment(template, slotValues, lang) {
  const dir = getLangDir(lang);
  const frag = document.createDocumentFragment();

  function buildNode(astNode) {
    if (astNode.t === 'slot') {
      const value = slotValues[astNode.index] ?? '';
      return document.createTextNode(String(value));
    }
    const tagLower = astNode.tag.toLowerCase();
    // Render links inertly as styled <span> without href navigation or tooltip leaks.
    const safeTag = tagLower === 'a' ? 'span' : tagLower;
    const domEl = document.createElement(safeTag);
    if (TAG_CLASS_MAP[tagLower]) {
      domEl.className = TAG_CLASS_MAP[tagLower];
    }
    if (tagLower === 'a') {
      domEl.setAttribute('role', 'link');
      domEl.setAttribute('aria-disabled', 'true');
    }
    if (tagLower === 'p') {
      domEl.setAttribute('dir', dir);
      domEl.setAttribute('lang', lang);
    }
    for (const child of astNode.children) {
      domEl.appendChild(buildNode(child));
    }
    return domEl;
  }

  for (const node of template) {
    frag.appendChild(buildNode(node));
  }
  return frag;
}

function createTextBox(template, slotValues, lang) {
  const box = el('div', {
    className: 'text-render-box',
    dir: getLangDir(lang),
    lang,
  });
  box.appendChild(renderAstToFragment(template, slotValues, lang));
  return box;
}

/* ---------------- Toast & Confirmation Modal ---------------- */

function showToast(message, kind = 'info', durationMs = 4200) {
  const toast = el('div', {
    className: `toast ${kind === 'error' ? 'toast-error' : kind === 'success' ? 'toast-success' : ''}`,
    role: kind === 'error' ? 'alert' : 'status',
    text: message,
  });
  toastRegion.appendChild(toast);
  window.setTimeout(() => {
    toast.remove();
  }, durationMs);
}

function setBackgroundInert(isInert) {
  for (const elNode of [headerEl, rootEl]) {
    if (!elNode) continue;
    elNode.inert = isInert;
    if (isInert) elNode.setAttribute('aria-hidden', 'true');
    else elNode.removeAttribute('aria-hidden');
  }
}

function getModalFocusableElements() {
  return Array.from(
    modalRoot.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((node) => node instanceof HTMLElement && node.offsetParent !== null);
}

function closeModal({ restoreFocus = true } = {}) {
  const prev = state.modalPreviousFocus;
  state.modalOpen = false;
  state.modalPreviousFocus = null;
  modalRoot.classList.add('hidden');
  modalRoot.removeAttribute('aria-labelledby');
  modalRoot.removeAttribute('aria-describedby');
  clearNode(modalRoot);
  setBackgroundInert(false);
  if (
    restoreFocus &&
    prev &&
    prev instanceof HTMLElement &&
    prev.isConnected &&
    !prev.hasAttribute('disabled')
  ) {
    prev.focus();
  }
}

function openConfirmModal({
  title,
  bodyLines,
  confirmLabel,
  confirmClass = 'btn-primary',
  secondaryLabel = null,
  onSecondary = null,
  onConfirm,
}) {
  if (!state.modalOpen) {
    state.modalPreviousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  clearNode(modalRoot);
  state.modalOpen = true;
  state.modalToken += 1;
  const myToken = state.modalToken;
  setBackgroundInert(true);

  const titleId = 'modal-dialog-title';
  const descId = 'modal-dialog-desc';
  modalRoot.setAttribute('aria-labelledby', titleId);
  modalRoot.setAttribute('aria-describedby', descId);

  const cancelBtn = el('button', {
    type: 'button',
    className: 'btn',
    text: 'انصراف',
    onClick: () => closeModal({ restoreFocus: true }),
  });

  const secondaryBtn =
    secondaryLabel && typeof onSecondary === 'function'
      ? el('button', {
          type: 'button',
          className: 'btn',
          text: secondaryLabel,
          onClick: async () => {
            secondaryBtn.disabled = true;
            try {
              await onSecondary();
            } finally {
              if (state.modalToken === myToken) {
                closeModal({ restoreFocus: false });
              }
            }
          },
        })
      : null;

  const confirmBtn = el('button', {
    type: 'button',
    className: `btn ${confirmClass}`,
    text: confirmLabel,
    onClick: async () => {
      confirmBtn.disabled = true;
      try {
        await onConfirm();
      } finally {
        if (state.modalToken === myToken) {
          closeModal({ restoreFocus: false });
        }
      }
    },
  });

  const card = el(
    'div',
    { className: 'modal-card', role: 'document' },
    el('h2', { id: titleId, className: 'section-title', text: title }),
    el(
      'div',
      { id: descId, className: 'stack' },
      ...bodyLines.map((line) => el('p', { className: 'section-desc', text: line })),
    ),
    el('div', { className: 'modal-actions' }, cancelBtn, secondaryBtn, confirmBtn),
  );

  modalRoot.appendChild(card);
  modalRoot.classList.remove('hidden');
  cancelBtn.focus();
}

modalRoot.addEventListener('click', (e) => {
  if (e.target === modalRoot) closeModal({ restoreFocus: true });
});

document.addEventListener('keydown', (e) => {
  if (!state.modalOpen) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    closeModal({ restoreFocus: true });
    return;
  }
  if (e.key === 'Tab') {
    const focusables = getModalFocusableElements();
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (!modalRoot.contains(active)) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
      return;
    }
    if (e.shiftKey && active === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && active === last) {
      e.preventDefault();
      first.focus();
    }
  }
});

/* ---------------- Theme ---------------- */

function applyTheme(theme) {
  const valid = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', valid);
  themeLabelEl.textContent = valid === 'dark' ? 'روشن' : 'تاریک';
  try {
    localStorage.setItem(STORAGE.theme, valid);
  } catch {
    // ignore storage errors
  }
}

function initTheme() {
  let saved = null;
  try {
    saved = localStorage.getItem(STORAGE.theme);
  } catch {
    // ignore
  }
  if (saved === 'dark' || saved === 'light') {
    applyTheme(saved);
  } else {
    const prefersDark =
      window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    applyTheme(prefersDark ? 'dark' : 'light');
  }
  themeToggleBtn.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  });
}

/* ---------------- Persistence ---------------- */

function customStorageIdFor(blindDataset) {
  return `${blindDataset.datasetId}@${blindDataset.datasetHash}`;
}

function getCurrentStorageId() {
  if (state.datasetStorageId) return state.datasetStorageId;
  if (!state.blindDataset) return '';
  return state.datasetSource === 'custom'
    ? customStorageIdFor(state.blindDataset)
    : state.blindDataset.datasetId;
}

function storageSessionKey(storageId) {
  return `${STORAGE.sessionPrefix}${storageId}`;
}

function runWithSessionLock(storageId, task) {
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(`ti_eval_lock:${storageId}`, () => task());
  }
  return Promise.resolve().then(task);
}

function readStoredSessionState(key) {
  let rawCurrent = null;
  try {
    rawCurrent = localStorage.getItem(key);
  } catch (err) {
    return { exists: false, readError: err };
  }
  if (rawCurrent === null) return { exists: false };
  try {
    const parsed = JSON.parse(rawCurrent);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.sessionId !== 'string') {
      return { exists: true, corrupt: true, raw: rawCurrent };
    }
    return { exists: true, corrupt: false, session: parsed, raw: rawCurrent };
  } catch {
    return { exists: true, corrupt: true, raw: rawCurrent };
  }
}

function checkSessionPrecondition(stored, expected) {
  if (stored.readError) {
    return { ok: false, reason: 'storage-error', error: stored.readError };
  }
  if (expected.mode === 'absent') {
    if (stored.exists) {
      return { ok: false, reason: stored.corrupt ? 'session-corrupt' : 'session-exists' };
    }
    return { ok: true };
  }
  if (expected.mode === 'corrupt-or-absent') {
    if (stored.exists && !stored.corrupt) {
      return { ok: false, reason: 'session-exists' };
    }
    return { ok: true };
  }
  if (expected.mode === 'match') {
    if (!stored.exists) return { ok: false, reason: 'session-deleted' };
    if (stored.corrupt) return { ok: false, reason: 'session-corrupt' };
    if (stored.session.sessionId !== expected.sessionId) {
      return { ok: false, reason: 'session-replaced' };
    }
    const currentRev = Number.isInteger(stored.session.revision) ? stored.session.revision : 1;
    if (currentRev !== expected.revision) {
      return { ok: false, reason: 'stale-revision' };
    }
    return { ok: true };
  }
  return { ok: false, reason: 'invalid-precondition' };
}

function writeSessionAtomic(key, datasetId, record) {
  let prevSessionRaw = null;
  let prevActiveId = null;
  try {
    prevSessionRaw = localStorage.getItem(key);
    prevActiveId = localStorage.getItem(STORAGE.activeDatasetId);
    localStorage.setItem(key, JSON.stringify(record));
    localStorage.setItem(STORAGE.activeDatasetId, datasetId);
    return { ok: true };
  } catch (err) {
    try {
      if (prevSessionRaw === null) localStorage.removeItem(key);
      else localStorage.setItem(key, prevSessionRaw);
    } catch {
      // ignore rollback errors
    }
    try {
      if (prevActiveId === null) localStorage.removeItem(STORAGE.activeDatasetId);
      else localStorage.setItem(STORAGE.activeDatasetId, prevActiveId);
    } catch {
      // ignore rollback errors
    }
    return { ok: false, error: err };
  }
}

function enqueueSessionOp(fn) {
  const promise = state.saveQueue.then(fn, fn);
  state.saveQueue = promise.then(
    () => undefined,
    () => undefined,
  );
  return promise;
}

function notifySessionConflict(reason, storageId) {
  state.sessionConflict = { reason, storageId };
  const msg =
    reason === 'session-deleted'
      ? 'این جلسه در تب دیگری حذف یا بازنشانی شده است. برای جلوگیری از بازنویسی ناخواسته، تغییرات این تب ذخیره نشدند.'
      : reason === 'session-replaced'
        ? 'جلسه دیگری در تب دیگر جایگزین این جلسه شده است. تغییرات این تب روی نسخه جدیدتر بازنویسی نشدند.'
        : reason === 'session-corrupt'
          ? 'رکورد جلسه ذخیره‌شده خراب است و بازنویسی خودکار انجام نشد.'
          : 'این جلسه در تب دیگری تغییر کرده است (تعارض هم‌زمانی). تغییرات این تب روی نسخه جدیدتر بازنویسی نشدند.';
  showToast(msg, 'error', 7000);
  if (state.view === 'evaluate') {
    rerenderPreservingFocus();
  } else {
    render();
  }
}

function queueSessionMutation(
  mutator,
  {
    onCommitted = null,
    renderAfter = true,
    focusId = null,
    onError = null,
    expectedIndex = null,
    expectedCaseId = null,
    clearPendingNoteCaseId = null,
  } = {},
) {
  if (!state.session) return Promise.resolve({ ok: false, reason: 'no-session' });
  const expectedGen = state.sessionGeneration;
  const storageId = getCurrentStorageId();
  const key = storageSessionKey(storageId);

  return enqueueSessionOp(() =>
    runWithSessionLock(storageId, () => {
      if (expectedGen !== state.sessionGeneration || !state.session || state.sessionConflict) {
        return { ok: false, reason: 'superseded' };
      }
      const stored = readStoredSessionState(key);
      const check = checkSessionPrecondition(stored, {
        mode: 'match',
        sessionId: state.session.sessionId,
        revision: state.sessionRevision,
      });
      if (!check.ok) {
        if (check.reason === 'storage-error') {
          showToast('خطا در خواندن حافظه محلی: ' + check.error.message, 'error');
          onError?.(check.error);
          return check;
        }
        notifySessionConflict(check.reason, storageId);
        return check;
      }

      if (
        expectedIndex !== null &&
        (stored.session.currentIndex !== expectedIndex ||
          (expectedCaseId !== null &&
            stored.session.order[stored.session.currentIndex] !== expectedCaseId))
      ) {
        return { ok: false, reason: 'stale-navigation' };
      }

      const next = structuredClone(stored.session);
      // Reconcile any unsaved draft notes from prior failed writes before applying the mutation
      // so subsequent successful writes never silently discard retained user text.
      const reconciledNotes = [];
      const clearedDraftValue =
        clearPendingNoteCaseId !== null && state.pendingNotes.has(clearPendingNoteCaseId)
          ? state.pendingNotes.get(clearPendingNoteCaseId)
          : undefined;
      for (const [cid, noteVal] of state.pendingNotes.entries()) {
        if (cid === clearPendingNoteCaseId) continue;
        const targetResp = next.responses[cid] || createEmptyResponse();
        targetResp.notes = noteVal;
        next.responses[cid] = targetResp;
        reconciledNotes.push([cid, noteVal]);
      }

      if (mutator(next, stored.session) === false && reconciledNotes.length === 0) {
        return { ok: true, session: state.session, unchanged: true };
      }
      next.revision = (Number.isInteger(stored.session.revision) ? stored.session.revision : 1) + 1;
      next.updatedAt = new Date().toISOString();

      const writeRes = writeSessionAtomic(key, next.datasetId, next);
      if (!writeRes.ok) {
        showToast('ذخیره‌سازی محلی با خطا مواجه شد: ' + writeRes.error.message, 'error');
        onError?.(writeRes.error);
        return { ok: false, reason: 'storage-error', error: writeRes.error };
      }

      // Clear only the exact pending drafts that are actually present in the committed record.
      for (const [cid, noteVal] of reconciledNotes) {
        if (
          state.pendingNotes.get(cid) === noteVal &&
          (next.responses[cid]?.notes ?? '') === noteVal
        ) {
          state.pendingNotes.delete(cid);
        }
      }
      if (
        clearPendingNoteCaseId !== null &&
        clearedDraftValue !== undefined &&
        state.pendingNotes.get(clearPendingNoteCaseId) === clearedDraftValue
      ) {
        state.pendingNotes.delete(clearPendingNoteCaseId);
      }

      state.session = next;
      state.sessionRevision = next.revision;
      if (onCommitted) {
        onCommitted(next);
      } else if (renderAfter) {
        if (focusId) rerenderPreservingFocus(focusId);
        else render();
      }
      return { ok: true, session: next };
    }),
  );
}

function writeSessionWithPrecondition({ storageId, datasetId, session, expected }) {
  const key = storageSessionKey(storageId);
  return enqueueSessionOp(() =>
    runWithSessionLock(storageId, () => {
      const stored = readStoredSessionState(key);
      const check = checkSessionPrecondition(stored, expected);
      if (!check.ok) {
        return { ok: false, reason: check.reason, stored, error: check.error };
      }
      const nextRevision =
        stored.exists && !stored.corrupt
          ? (Number.isInteger(stored.session.revision) ? stored.session.revision : 1) + 1
          : 1;
      const record = {
        ...structuredClone(session),
        revision: nextRevision,
        updatedAt: new Date().toISOString(),
      };
      const writeRes = writeSessionAtomic(key, datasetId, record);
      if (!writeRes.ok) {
        return { ok: false, reason: 'storage-error', error: writeRes.error };
      }
      return { ok: true, session: record };
    }),
  );
}

function deleteSessionWithPrecondition({ storageId, expected }) {
  const key = storageSessionKey(storageId);
  return enqueueSessionOp(() =>
    runWithSessionLock(storageId, () => {
      const stored = readStoredSessionState(key);
      const check = checkSessionPrecondition(stored, expected);
      if (!check.ok) {
        return { ok: false, reason: check.reason, stored, error: check.error };
      }
      try {
        localStorage.removeItem(key);
        return { ok: true };
      } catch (err) {
        return { ok: false, reason: 'storage-error', error: err };
      }
    }),
  );
}

function loadSavedSessionMeta(blindDataset, storageId = getCurrentStorageId()) {
  const key = storageSessionKey(storageId);
  const rawState = readStoredSessionState(key);
  if (!rawState.exists) return { session: null, known: null };
  if (rawState.corrupt) {
    showToast('جلسه ذخیره‌شده محلی نامعتبر بود و نادیده گرفته شد.', 'error', 5000);
    return { session: null, known: { corrupt: true } };
  }
  try {
    const valid = validateSessionObject(rawState.session, blindDataset);
    return { session: valid, known: { sessionId: valid.sessionId, revision: valid.revision ?? 1 } };
  } catch {
    showToast('جلسه ذخیره‌شده محلی نامعتبر بود و نادیده گرفته شد.', 'error', 5000);
    return { session: null, known: { corrupt: true } };
  }
}

function saveCustomDatasetAndKey(blindDataset, answerKey) {
  const storageId = customStorageIdFor(blindDataset);
  const datasetKey = `${STORAGE.datasetPrefix}${storageId}`;
  const keyKey = `${STORAGE.keyPrefix}${storageId}`;
  const prevRef = localStorage.getItem(STORAGE.activeDatasetRef);
  const prevActiveId = localStorage.getItem(STORAGE.activeDatasetId);
  const createdKeys = [];

  try {
    // Write complete new versioned pair before switching active pointers.
    if (localStorage.getItem(datasetKey) === null) {
      localStorage.setItem(datasetKey, JSON.stringify(blindDataset));
      createdKeys.push(datasetKey);
    } else {
      const existingDs = validateBlindDataset(JSON.parse(localStorage.getItem(datasetKey)));
      if (existingDs.datasetHash !== blindDataset.datasetHash) {
        localStorage.setItem(datasetKey, JSON.stringify(blindDataset));
        createdKeys.push(datasetKey);
      }
    }

    if (localStorage.getItem(keyKey) === null) {
      localStorage.setItem(keyKey, JSON.stringify(answerKey));
      createdKeys.push(keyKey);
    } else {
      validateAnswerKey(JSON.parse(localStorage.getItem(keyKey)), blindDataset);
    }

    const activeRef = {
      source: 'custom',
      datasetId: blindDataset.datasetId,
      datasetHash: blindDataset.datasetHash,
      storageId,
    };
    localStorage.setItem(STORAGE.activeDatasetRef, JSON.stringify(activeRef));
    localStorage.setItem(STORAGE.activeDatasetId, blindDataset.datasetId);
    return storageId;
  } catch (err) {
    // Roll back every write made during this failed import so prior state stays intact.
    for (const k of createdKeys.reverse()) {
      try {
        localStorage.removeItem(k);
      } catch {
        // ignore rollback cleanup errors
      }
    }
    try {
      if (prevRef === null) localStorage.removeItem(STORAGE.activeDatasetRef);
      else localStorage.setItem(STORAGE.activeDatasetRef, prevRef);
      if (prevActiveId === null) localStorage.removeItem(STORAGE.activeDatasetId);
      else localStorage.setItem(STORAGE.activeDatasetId, prevActiveId);
    } catch {
      // ignore rollback cleanup errors
    }
    throw err;
  }
}

function loadCustomDatasetByStorageId(storageId) {
  try {
    const raw = localStorage.getItem(`${STORAGE.datasetPrefix}${storageId}`);
    if (!raw) return null;
    const ds = validateBlindDataset(JSON.parse(raw));
    // Verify paired answer key exists and matches before activating
    const rawKey = localStorage.getItem(`${STORAGE.keyPrefix}${storageId}`);
    if (!rawKey) return null;
    validateAnswerKey(JSON.parse(rawKey), ds);
    return ds;
  } catch {
    return null;
  }
}

async function fetchAnswerKeyForReveal() {
  if (state.datasetSource === 'custom') {
    const storageId = getCurrentStorageId();
    const raw =
      localStorage.getItem(`${STORAGE.keyPrefix}${storageId}`) ??
      localStorage.getItem(`${STORAGE.keyPrefix}${state.blindDataset.datasetId}`);
    if (!raw) {
      throw new Error('کلید پاسخ مربوط به مجموعه داده واردشده در حافظه محلی یافت نشد.');
    }
    return validateAnswerKey(JSON.parse(raw), state.blindDataset);
  }

  const res = await fetch(DEFAULT_KEY_URL, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`بارگذاری کلید پاسخ ناموفق بود (HTTP ${res.status}).`);
  }
  const keyData = await res.json();
  return validateAnswerKey(keyData, state.blindDataset);
}

window.addEventListener('storage', (e) => {
  if (!state.session || !state.blindDataset) return;
  const expectedKey = storageSessionKey(getCurrentStorageId());
  if (e.key !== expectedKey) return;
  if (state.sessionConflict) return;
  if (e.newValue === null) {
    notifySessionConflict('session-deleted', getCurrentStorageId());
    return;
  }
  try {
    const incoming = JSON.parse(e.newValue);
    if (incoming.sessionId !== state.session.sessionId) {
      notifySessionConflict('session-replaced', getCurrentStorageId());
    } else if (
      Number.isInteger(incoming.revision) &&
      state.sessionRevision !== null &&
      incoming.revision > state.sessionRevision
    ) {
      notifySessionConflict('stale-revision', getCurrentStorageId());
    }
  } catch {
    // ignore unrelated corrupt values
  }
});

/* ---------------- Downloads ---------------- */

function downloadTextFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportProgressJson() {
  if (!state.session) return;
  const exportSession = structuredClone(state.session);
  for (const [cid, noteVal] of state.pendingNotes.entries()) {
    if (!exportSession.responses[cid]) exportSession.responses[cid] = createEmptyResponse();
    exportSession.responses[cid].notes = noteVal;
  }
  const payload = {
    type: 'ti-inline-eval-progress',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    session: exportSession,
  };
  const name = `ti-eval-progress-${exportSession.datasetId}-${exportSession.sessionId}.json`;
  downloadTextFile(name, JSON.stringify(payload, null, 2) + '\n', 'application/json;charset=utf-8');
  showToast('فایل پیشرفت ارزیابی (بدون افشای استراتژی) دریافت شد.', 'success');
}

function exportReportJson() {
  if (!state.revealedReport) return;
  const r = state.revealedReport;
  const name = `ti-eval-report-${r.dataset.datasetId}-${r.session.sessionId}.json`;
  downloadTextFile(name, JSON.stringify(r, null, 2) + '\n', 'application/json;charset=utf-8');
  showToast('گزارش JSON دریافت شد.', 'success');
}

function exportReportCsv() {
  if (!state.revealedReport) return;
  const r = state.revealedReport;
  const name = `ti-eval-report-${r.dataset.datasetId}-${r.session.sessionId}.csv`;
  downloadTextFile(name, formatReportCsv(r), 'text/csv;charset=utf-8');
  showToast('گزارش CSV دریافت شد.', 'success');
}

/* ---------------- Session Logic ---------------- */

function getAvailablePairs(blindDataset) {
  const counts = new Map();
  for (const c of blindDataset.cases) {
    counts.set(c.pair, (counts.get(c.pair) || 0) + 1);
  }
  return Array.from(counts.entries()).map(([pair, count]) => ({ pair, count }));
}

function getResponse(caseId) {
  const existing = state.session.responses[caseId];
  if (!existing || typeof existing !== 'object') {
    state.session.responses[caseId] = createEmptyResponse();
    return state.session.responses[caseId];
  }
  const defaults = createEmptyResponse();
  if (!existing.votes || typeof existing.votes !== 'object' || Array.isArray(existing.votes)) {
    existing.votes = defaults.votes;
  }
  if (!existing.issues || typeof existing.issues !== 'object' || Array.isArray(existing.issues)) {
    existing.issues = defaults.issues;
  }
  if (typeof existing.notes !== 'string') {
    existing.notes = defaults.notes;
  }
  if (typeof existing.skipped !== 'boolean') {
    existing.skipped = defaults.skipped;
  }
  return existing;
}

function getCaseStatus(caseId) {
  const resp = state.session.responses[caseId];
  if (!resp) return 'empty';
  if (resp.skipped) return 'skipped';
  const votedCount = CRITERIA.filter((c) => Boolean(resp.votes && resp.votes[c.id])).length;
  if (votedCount === CRITERIA.length) return 'complete';
  if (
    votedCount > 0 ||
    (resp.issues && Object.keys(resp.issues).length > 0) ||
    (resp.notes && resp.notes.trim())
  ) {
    return 'partial';
  }
  return 'empty';
}

function getProgressCounts() {
  let complete = 0;
  let partial = 0;
  let skipped = 0;
  let empty = 0;
  for (const caseId of state.session.order) {
    const st = getCaseStatus(caseId);
    if (st === 'complete') complete += 1;
    else if (st === 'partial') partial += 1;
    else if (st === 'skipped') skipped += 1;
    else empty += 1;
  }
  return { total: state.session.order.length, complete, partial, skipped, empty };
}

function currentSessionPrecondition() {
  if (state.session && state.sessionRevision !== null) {
    return {
      mode: 'match',
      sessionId: state.session.sessionId,
      revision: state.sessionRevision,
    };
  }
  if (state.setupKnownSession?.sessionId) {
    return {
      mode: 'match',
      sessionId: state.setupKnownSession.sessionId,
      revision: state.setupKnownSession.revision,
    };
  }
  if (state.setupKnownSession?.corrupt) {
    return { mode: 'corrupt-or-absent' };
  }
  return { mode: 'absent' };
}

function preconditionFromStored(stored) {
  if (!stored || !stored.exists) return { mode: 'absent' };
  if (stored.corrupt) return { mode: 'corrupt-or-absent' };
  return {
    mode: 'match',
    sessionId: stored.session.sessionId,
    revision: Number.isInteger(stored.session.revision) ? stored.session.revision : 1,
  };
}

function activateCommittedSession(record, view) {
  state.sessionGeneration += 1;
  state.session = record;
  state.sessionRevision = record.revision;
  state.sessionConflict = null;
  state.setupKnownSession = { sessionId: record.sessionId, revision: record.revision };
  state.pendingNotes.clear();
  state.revealedReport = null;
  state.view = view;
  render();
}

function reloadLatestIntoState() {
  const { session: latest, known } = loadSavedSessionMeta(state.blindDataset, getCurrentStorageId());
  state.sessionGeneration += 1;
  state.sessionConflict = null;
  state.pendingNotes.clear();
  state.setupKnownSession = known;
  state.revealedReport = null;
  if (!latest) {
    state.session = null;
    state.sessionRevision = null;
    state.view = 'setup';
  } else if (latest.completed) {
    state.session = latest;
    state.sessionRevision = latest.revision ?? 1;
    state.view = 'setup';
  } else {
    state.session = latest;
    state.sessionRevision = latest.revision ?? 1;
    state.view = 'evaluate';
  }
  render();
}

async function startNewSession(selectedPairs, explicitPrecondition = null) {
  const pairSet = new Set(selectedPairs);
  const matchingCases = state.blindDataset.cases.filter((c) => pairSet.has(c.pair));
  if (matchingCases.length === 0) {
    showToast('لطفاً حداقل یک جفت زبان را انتخاب کنید.', 'error');
    return;
  }

  const order = cryptoShuffle(matchingCases.map((c) => c.caseId));
  const abMap = {};
  for (const caseId of order) {
    const aIsV1 = cryptoRandomInt(2) === 1;
    abMap[caseId] = aIsV1 ? { A: 'v1', B: 'v2' } : { A: 'v2', B: 'v1' };
  }

  const nextSession = {
    sessionId: generateSessionId(),
    datasetId: state.blindDataset.datasetId,
    datasetHash: state.blindDataset.datasetHash,
    revision: 1,
    selectedPairs: Array.from(pairSet),
    order,
    abMap,
    currentIndex: 0,
    responses: {},
    completed: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    completedAt: null,
  };

  const storageId = getCurrentStorageId();
  const expected = explicitPrecondition || currentSessionPrecondition();
  const res = await writeSessionWithPrecondition({
    storageId,
    datasetId: nextSession.datasetId,
    session: nextSession,
    expected,
  });

  if (res.ok) {
    activateCommittedSession(res.session, 'evaluate');
    showToast('جلسه ارزیابی جدید با ترتیب و برچسب‌گذاری تصادفی ایجاد شد.', 'success');
    return;
  }

  if (res.reason === 'storage-error') {
    showToast('ایجاد جلسه جدید ناموفق بود: ' + res.error.message, 'error', 6000);
    return;
  }

  // Conflict: another tab created, updated, or replaced a session. Require explicit informed confirmation.
  const nextExpected = preconditionFromStored(res.stored);
  openConfirmModal({
    title: 'جلسه دیگری در حافظه مرورگر وجود دارد',
    bodyLines: [
      'پیش از شروع این جلسه، یک جلسه دیگر در تب دیگری ایجاد یا تغییر داده شده است.',
      'برای جلوگیری از از دست رفتن پیشرفت، هیچ داده‌ای به‌صورت خودکار بازنویسی نشد.',
    ],
    secondaryLabel: 'بارگذاری جلسه موجود',
    confirmLabel: 'جایگزینی و شروع جلسه جدید',
    confirmClass: 'btn-danger',
    onSecondary: () => reloadLatestIntoState(),
    onConfirm: async () => {
      await startNewSession(selectedPairs, nextExpected);
    },
  });
}

async function revealResultsNow() {
  const answerKey = await fetchAnswerKeyForReveal();
  let activeSession = state.session;
  if (!activeSession.completed) {
    const res = await queueSessionMutation(
      (draft) => {
        draft.completed = true;
        draft.completedAt = new Date().toISOString();
      },
      { renderAfter: false },
    );
    if (!res.ok) {
      return;
    }
    activeSession = res.session;
  }
  state.revealedReport = computeRevealedReport({
    blindDataset: state.blindDataset,
    answerKey,
    session: activeSession,
  });
  state.view = 'results';
  render();
  window.scrollTo({ top: 0, behavior: 'auto' });
}

function promptFinishAndReveal() {
  const counts = getProgressCounts();
  const incomplete = counts.total - counts.complete;
  const lines = [
    'با تأیید این مرحله، هویت واقعی استراتژی‌ها (Candidate / Baseline) آشکار می‌شود و گزارش نهایی تولید خواهد شد.',
  ];
  if (incomplete > 0) {
    lines.push(
      `توجه: ${incomplete} مورد از ${counts.total} مورد هنوز کاملاً ارزیابی نشده است (${counts.partial} ناقص، ${counts.skipped} ردشده، ${counts.empty} بدون پاسخ). این موارد به‌صورت جداگانه در گزارش ثبت می‌شوند.`,
    );
  }
  openConfirmModal({
    title: 'پایان ارزیابی و نمایش نتایج واقعی',
    bodyLines: lines,
    confirmLabel: 'تأیید و نمایش نتایج',
    confirmClass: 'btn-primary',
    onConfirm: async () => {
      try {
        await revealResultsNow();
      } catch (err) {
        showToast('خطا در آشکارسازی نتایج: ' + err.message, 'error');
      }
    },
  });
}

function promptResetSession(targetSession = null, customMessage = null) {
  const storageId = getCurrentStorageId();
  const expected = targetSession
    ? {
        mode: 'match',
        sessionId: targetSession.sessionId,
        revision: targetSession.revision ?? 1,
      }
    : state.session && state.sessionRevision !== null
      ? {
          mode: 'match',
          sessionId: state.session.sessionId,
          revision: state.sessionRevision,
        }
      : { mode: 'corrupt-or-absent' };

  openConfirmModal({
    title: customMessage ? 'تعارض در حذف جلسه' : 'شروع مجدد و پاک‌کردن جلسه فعلی',
    bodyLines: customMessage
      ? [customMessage, 'آیا مطمئن هستید که می‌خواهید نسخه جدیدتر را حذف کنید؟']
      : [
          'آیا مطمئن هستید که می‌خواهید پیشرفت جلسه فعلی را پاک کنید؟',
          'در صورت نیاز، پیش از بازنشانی می‌توانید از دکمه «خروجی پیشرفت» نسخه پشتیبان بگیرید.',
        ],
    secondaryLabel: customMessage ? 'بارگذاری آخرین نسخه' : null,
    onSecondary: customMessage ? () => reloadLatestIntoState() : null,
    confirmLabel: 'بله، پاک شود',
    confirmClass: 'btn-danger',
    onConfirm: async () => {
      const res = await deleteSessionWithPrecondition({ storageId, expected });
      if (res.ok) {
        state.sessionGeneration += 1;
        state.session = null;
        state.sessionRevision = null;
        state.sessionConflict = null;
        state.setupKnownSession = null;
        state.pendingNotes.clear();
        state.revealedReport = null;
        state.selectedPairsDraft = new Set(getAvailablePairs(state.blindDataset).map((p) => p.pair));
        state.view = 'setup';
        render();
        showToast('جلسه فعلی بازنشانی شد.', 'info');
        return;
      }
      if (res.reason === 'storage-error') {
        showToast('حذف جلسه ناموفق بود: ' + res.error.message, 'error', 6000);
        return;
      }
      if (res.reason === 'session-deleted') {
        state.sessionGeneration += 1;
        state.session = null;
        state.sessionRevision = null;
        state.sessionConflict = null;
        state.setupKnownSession = null;
        state.pendingNotes.clear();
        state.revealedReport = null;
        state.view = 'setup';
        render();
        showToast('این جلسه پیش‌تر در تب دیگری حذف شده بود.', 'info', 5000);
        return;
      }
      const nextTarget =
        res.stored && !res.stored.corrupt
          ? {
              sessionId: res.stored.session.sessionId,
              revision: res.stored.session.revision ?? 1,
            }
          : null;
      showToast('جلسه در تب دیگری تغییر کرده یا جایگزین شده است و حذف نشد.', 'error', 6000);
      promptResetSession(
        nextTarget,
        'پیش از تأیید شما، این جلسه در تب دیگری تغییر یا جایگزین شده است. حذف قبلی برای محافظت از داده‌های جدیدتر لغو شد.',
      );
    },
  });
}

/* ---------------- File Imports ---------------- */

async function commitImportedSession(validSession, { revealAfter = false, expected = null, blindView = 'evaluate' } = {}) {
  const storageId = getCurrentStorageId();
  const effectiveExpected = expected || currentSessionPrecondition();

  let answerKey = null;
  if (revealAfter) {
    // Validate key availability before modifying storage so failed reveal leaves prior state intact.
    answerKey = await fetchAnswerKeyForReveal();
  }

  const res = await writeSessionWithPrecondition({
    storageId,
    datasetId: validSession.datasetId,
    session: validSession,
    expected: effectiveExpected,
  });

  if (res.ok) {
    activateCommittedSession(res.session, blindView);
    if (revealAfter) {
      state.revealedReport = computeRevealedReport({
        blindDataset: state.blindDataset,
        answerKey,
        session: res.session,
      });
      state.view = 'results';
      render();
      showToast('پیشرفت بازیابی شد و نتایج با تأیید شما نمایش داده شدند.', 'success', 5000);
    } else if (blindView === 'setup') {
      showToast('پیشرفت تکمیل‌شده بدون افشای استراتژی‌ها ذخیره شد.', 'success', 5000);
    } else {
      showToast('پیشرفت ارزیابی با موفقیت بازیابی شد.', 'success');
    }
    return;
  }

  if (res.reason === 'storage-error') {
    showToast('ذخیره پیشرفت واردشده ناموفق بود: ' + res.error.message, 'error', 6000);
    return;
  }

  const nextExpected = preconditionFromStored(res.stored);
  openConfirmModal({
    title: 'تعارض هنگام واردکردن پیشرفت',
    bodyLines: [
      'در تب دیگری یک جلسه ایجاد، تغییر یا جایگزین شده است.',
      'فایل واردشده روی نسخه ذخیره‌شده فعلی بازنویسی نشد. آیا می‌خواهید نسخه فعلی را با این فایل جایگزین کنید؟',
    ],
    secondaryLabel: 'بارگذاری آخرین نسخه',
    onSecondary: () => reloadLatestIntoState(),
    confirmLabel: 'جایگزینی با فایل واردشده',
    confirmClass: 'btn-danger',
    onConfirm: async () => {
      try {
        await commitImportedSession(validSession, { revealAfter, expected: nextExpected, blindView });
      } catch (err) {
        showToast('خطا در آشکارسازی نتایج: ' + err.message, 'error', 6000);
      }
    },
  });
}

function bindFileInputs() {
  importProgressInput.addEventListener('change', async () => {
    const file = importProgressInput.files?.[0];
    importProgressInput.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const validSession = validateProgressExport(parsed, state.blindDataset);
      if (validSession.completed) {
        openConfirmModal({
          title: 'واردکردن پیشرفت تکمیل‌شده',
          bodyLines: [
            `این فایل پیشرفت با ${validSession.order.length} مورد به عنوان جلسه تکمیل‌شده علامت‌گذاری شده است.`,
            'برای حفظ بی‌طرفی، تا پیش از تأیید صریح شما هیچ کلید پاسخی بارگذاری نمی‌شود و هویت استراتژی‌ها آشکار نخواهد شد.',
          ],
          secondaryLabel: 'ذخیره در حالت کور',
          confirmLabel: 'تأیید و نمایش نتایج واقعی',
          confirmClass: 'btn-primary',
          onSecondary: async () => {
            try {
              await commitImportedSession(validSession, { revealAfter: false, blindView: 'setup' });
            } catch (err) {
              showToast('خطا در ذخیره پیشرفت: ' + err.message, 'error', 6000);
            }
          },
          onConfirm: async () => {
            try {
              await commitImportedSession(validSession, { revealAfter: true, blindView: 'results' });
            } catch (err) {
              showToast('خطا در آشکارسازی نتایج: ' + err.message, 'error', 6000);
            }
          },
        });
      } else {
        await commitImportedSession(validSession, { revealAfter: false, blindView: 'evaluate' });
      }
    } catch (err) {
      showToast('فایل پیشرفت نامعتبر است: ' + err.message, 'error', 6000);
    }
  });

  importDatasetInput.addEventListener('change', async () => {
    const file = importDatasetInput.files?.[0];
    importDatasetInput.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const { blindDataset, answerKey } = await splitImportedMatchedPairsDataset(
        parsed,
        file.name.replace(/\.json$/i, ''),
      );
      const storageId = saveCustomDatasetAndKey(blindDataset, answerKey);
      state.blindDataset = blindDataset;
      state.datasetSource = 'custom';
      state.datasetStorageId = storageId;
      state.sessionGeneration += 1;
      state.pendingNotes.clear();
      const { session: existingForVersion, known } = loadSavedSessionMeta(blindDataset, storageId);
      state.setupKnownSession = known;
      state.session = existingForVersion && !existingForVersion.completed ? existingForVersion : null;
      state.sessionRevision = state.session ? state.session.revision : null;
      state.sessionConflict = null;
      state.revealedReport = null;
      state.selectedPairsDraft = new Set(getAvailablePairs(blindDataset).map((p) => p.pair));
      state.view = 'setup';
      render();
      showToast(
        `مجموعه داده جدید با ${blindDataset.caseCount} مورد وارد شد و کلید پاسخ به‌صورت مجزا ذخیره گردید.`,
        'success',
        5500,
      );
    } catch (err) {
      showToast('واردکردن مجموعه داده ناموفق بود: ' + err.message, 'error', 6500);
    }
  });
}

/* ---------------- Views ---------------- */

function renderSetupView() {
  const ds = state.blindDataset;
  const pairs = getAvailablePairs(ds);
  const { session: existing, known } = loadSavedSessionMeta(ds, getCurrentStorageId());
  state.setupKnownSession = known;

  const evidenceClass =
    ds.evidenceStatus === 'previously-observed'
      ? 'badge-warning'
      : ds.evidenceStatus === 'unseen'
        ? 'badge-success'
        : 'badge-neutral';

  const startBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    disabled: state.selectedPairsDraft.size === 0,
    text: 'شروع جلسه ارزیابی جدید',
    onClick: () => startNewSession(Array.from(state.selectedPairsDraft)),
  });

  const pairGrid = el('div', { className: 'pair-filter-grid' });
  for (const { pair, count } of pairs) {
    const checkbox = el('input', {
      type: 'checkbox',
      checked: state.selectedPairsDraft.has(pair),
      onChange: (e) => {
        if (e.target.checked) state.selectedPairsDraft.add(pair);
        else state.selectedPairsDraft.delete(pair);
        startBtn.disabled = state.selectedPairsDraft.size === 0;
      },
    });
    const box = el(
      'span',
      { className: 'pair-option-box' },
      el('span', { text: formatPairLabel(pair) }),
      el('span', { className: 'badge badge-neutral tabular', text: `${count} مورد` }),
    );
    pairGrid.appendChild(el('label', { className: 'pair-option' }, checkbox, box));
  }

  const leftCard = el(
    'section',
    { className: 'surface' },
    el('h2', { className: 'section-title', text: ds.datasetLabel }),
    el(
      'div',
      { className: 'setup-meta-row' },
      el('span', {
        className: `badge ${evidenceClass}`,
        text: EVIDENCE_LABELS[ds.evidenceStatus] || ds.evidenceStatus,
      }),
      el('span', { className: 'badge badge-neutral tabular', text: `${ds.caseCount} مورد تطبیق‌یافته` }),
      el('span', {
        className: 'badge badge-neutral ltr-inline',
        text: `ID: ${ds.datasetId}`,
      }),
    ),
    ds.evidenceNote
      ? el(
          'div',
          { className: 'banner banner-warning mt-14' },
          el('span', { className: 'banner-title', text: 'یادداشت وضعیت شواهد' }),
          ds.evidenceNote,
        )
      : null,
    el('hr', { className: 'divider' }),
    el('h3', { className: 'section-title', text: 'فیلتر جفت زبان پیش از شروع' }),
    el('p', {
      className: 'section-desc',
      text: 'می‌توانید همه جفت زبان‌ها را با هم یا فقط زیرمجموعه دلخواه را ارزیابی کنید.',
    }),
    pairGrid,
    el(
      'div',
      { className: 'pair-filter-actions' },
      el('button', {
        type: 'button',
        className: 'btn btn-sm',
        text: 'انتخاب همه',
        onClick: () => {
          state.selectedPairsDraft = new Set(pairs.map((p) => p.pair));
          render();
        },
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-sm',
        text: 'پاک‌کردن انتخاب‌ها',
        onClick: () => {
          state.selectedPairsDraft = new Set();
          render();
        },
      }),
    ),
    el(
      'div',
      { className: 'setup-actions' },
      startBtn,
      el('button', {
        type: 'button',
        className: 'btn',
        text: 'بازیابی پیشرفت (JSON)',
        onClick: () => importProgressInput.click(),
      }),
      el('button', {
        type: 'button',
        className: 'btn',
        text: 'بارگذاری مجموعه داده جدید (JSON)',
        onClick: () => importDatasetInput.click(),
      }),
      state.datasetSource === 'custom'
        ? el('button', {
            type: 'button',
            className: 'btn btn-ghost',
            text: 'بازگشت به مجموعه پیش‌فرض',
            onClick: () => loadDefaultDataset({ ignoreSavedActive: true }),
          })
        : null,
    ),
  );

  const resumeBox = existing
    ? el(
        'section',
        { className: 'surface' },
        el('h2', { className: 'section-title', text: 'جلسه ذخیره‌شده موجود است' }),
        el('p', {
          className: 'section-desc',
          text: existing.completed
            ? `یک جلسه تکمیل‌شده با ${existing.order.length} مورد برای این مجموعه داده ذخیره شده است.`
            : `یک جلسه ناتمام با ${existing.order.length} مورد ذخیره شده است و می‌توانید از همان‌جا ادامه دهید.`,
        }),
        el(
          'div',
          { className: 'setup-actions' },
          el('button', {
            type: 'button',
            className: 'btn btn-primary',
            text: existing.completed ? 'مشاهده نتایج ذخیره‌شده' : 'ادامه ارزیابی قبلی',
            onClick: async () => {
              state.session = existing;
              state.sessionRevision = existing.revision ?? 1;
              state.sessionConflict = null;
              if (existing.completed) {
                try {
                  await revealResultsNow();
                } catch (err) {
                  showToast('خطا در بارگذاری نتایج: ' + err.message, 'error');
                }
              } else {
                state.view = 'evaluate';
                render();
              }
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-danger',
            text: 'حذف جلسه قبلی',
            onClick: () => promptResetSession(existing),
          }),
        ),
      )
    : null;

  const infoCard = el(
    'section',
    { className: 'surface' },
    el('h2', { className: 'section-title', text: 'قواعد ارزیابی کور' }),
    el(
      'ul',
      { className: 'checklist' },
      el('li', { text: 'ترتیب موارد و تخصیص A/B در هر جلسه به‌صورت مستقل و تصادفی تعیین و تثبیت می‌شود.' }),
      el('li', {
        text: 'در طول ارزیابی هیچ نشانه‌ای از نام استراتژی، نشانگرها، تعداد واحدها یا متادیتای فنی نمایش داده نمی‌شود.',
      }),
      el('li', { text: 'کلید پاسخ تنها پس از پایان ارزیابی و تأیید صریح شما بارگذاری و نمایش داده می‌شود.' }),
      el('li', { text: 'تمام متون مبدأ و ترجمه عیناً بدون تغییر یا نرمال‌سازی و با گره‌های متنی ایمن رندر می‌شوند.' }),
      el('li', { text: 'پیشرفت شما به‌صورت خودکار در مرورگر ذخیره می‌شود و می‌توانید هر زمان آن را از سر بگیرید.' }),
    ),
  );

  const rightCol = el('div', { className: 'stack' }, resumeBox, infoCard);
  const grid = el('div', { className: 'setup-grid' }, leftCard, rightCol);
  rootEl.appendChild(grid);
}

function renderEvaluateView() {
  const ds = state.blindDataset;
  const session = state.session;
  const caseById = new Map(ds.cases.map((c) => [c.caseId, c]));
  const currentCaseId = session.order[session.currentIndex];
  const currentCase = caseById.get(currentCaseId);
  const ab = session.abMap[currentCaseId];
  const resp = getResponse(currentCaseId);
  const counts = getProgressCounts();
  const pct = counts.total > 0 ? Math.round((counts.complete / counts.total) * 100) : 0;

  const chipStrip = el('div', {
    className: 'case-strip',
    role: 'navigation',
    'aria-label': 'فهرست موارد ارزیابی',
  });
  session.order.forEach((cid, idx) => {
    const st = getCaseStatus(cid);
    const cls = [
      'case-chip',
      st === 'complete'
        ? 'is-complete'
        : st === 'partial'
          ? 'is-partial'
          : st === 'skipped'
            ? 'is-skipped'
            : '',
      idx === session.currentIndex ? 'is-current' : '',
    ]
      .filter(Boolean)
      .join(' ');
    chipStrip.appendChild(
      el('button', {
        type: 'button',
        className: cls,
        text: String(idx + 1),
        'aria-label': `مورد ${idx + 1}`,
        onClick: () => {
          queueSessionMutation(
            (draft) => {
              draft.currentIndex = idx;
            },
            {
              onCommitted: () => {
                render();
                window.scrollTo({ top: 0, behavior: 'auto' });
              },
            },
          );
        },
      }),
    );
  });

  const progressFill = el('div', { className: 'progress-fill' });
  progressFill.style.width = `${pct}%`;

  const toolbar = el(
    'section',
    { className: 'surface eval-toolbar' },
    el(
      'div',
      { className: 'eval-toolbar-top' },
      el(
        'div',
        { className: 'progress-summary' },
        el('strong', {
          className: 'tabular',
          text: `مورد ${session.currentIndex + 1} از ${counts.total}`,
        }),
        el('span', { className: 'badge badge-accent', text: formatPairLabel(currentCase.pair) }),
        el('span', { className: 'badge badge-success tabular', text: `تکمیل: ${counts.complete}` }),
        counts.skipped > 0
          ? el('span', { className: 'badge badge-warning tabular', text: `ردشده: ${counts.skipped}` })
          : null,
        resp.skipped
          ? el('span', {
              className: 'badge badge-warning',
              text: 'رد شده — از امتیازدهی خارج است',
            })
          : null,
      ),
      el(
        'div',
        { className: 'nav-group' },
        el('button', {
          type: 'button',
          className: 'btn btn-sm',
          text: 'خروجی پیشرفت',
          onClick: exportProgressJson,
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-sm',
          text: 'بازیابی پیشرفت',
          onClick: () => importProgressInput.click(),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-sm btn-danger',
          text: 'بازنشانی',
          onClick: () => promptResetSession(),
        }),
      ),
    ),
    el(
      'div',
      {
        className: 'progress-track',
        role: 'progressbar',
        'aria-valuenow': pct,
        'aria-valuemin': 0,
        'aria-valuemax': 100,
      },
      progressFill,
    ),
    chipStrip,
  );

  const sourceCard = el(
    'section',
    { className: 'surface source-card' },
    el(
      'div',
      { className: 'card-label-row' },
      el('span', { className: 'card-label', text: 'متن مبدأ (با قالب‌بندی اصلی)' }),
      el('span', {
        className: 'badge badge-neutral',
        text: `زبان مبدأ: ${getLangLabel(currentCase.sourceLang)}`,
      }),
    ),
    createTextBox(currentCase.template, currentCase.sourceNodes, currentCase.sourceLang),
    el(
      'div',
      { className: 'fmt-legend' },
      el('span', {}, el('span', { className: 'fmt-strong', text: 'پررنگ' }), ' = strong/b'),
      el('span', {}, el('span', { className: 'fmt-em', text: 'مورب' }), ' = em/i'),
      el('span', {}, el('span', { className: 'fmt-link', text: 'لینک' }), ' = a (غیرفعال)'),
    ),
  );

  const makeAltCard = (slotLabel) => {
    const variantKey = ab[slotLabel];
    const nodes = currentCase.variants[variantKey];
    return el(
      'article',
      { className: 'alt-card', 'data-slot': slotLabel },
      el(
        'div',
        { className: 'alt-heading' },
        el('div', { className: 'card-label', text: `ترجمه ${slotLabel}` }),
        el('span', { className: 'alt-badge', text: slotLabel }),
      ),
      createTextBox(currentCase.template, nodes, currentCase.targetLang),
      el('div', { className: 'muted', text: `زبان مقصد: ${getLangLabel(currentCase.targetLang)}` }),
    );
  };

  const alternativesGrid = el(
    'section',
    { className: 'alternatives-grid', 'aria-label': 'مقایسه دو ترجمه A و B' },
    makeAltCard('A'),
    makeAltCard('B'),
  );

  const conflictBanner = state.sessionConflict
    ? el(
        'section',
        { className: 'surface banner conflict-banner', role: 'alert' },
        el(
          'div',
          {},
          el('span', { className: 'banner-title', text: 'تعارض هم‌زمانی با تب دیگر' }),
          el('span', {
            text:
              state.sessionConflict.reason === 'session-deleted'
                ? 'این جلسه در تب دیگری حذف یا بازنشانی شده است. تغییرات این تب روی حافظه بازنویسی نشدند.'
                : state.sessionConflict.reason === 'session-replaced'
                  ? 'یک جلسه جدید در تب دیگری جایگزین شده است. تغییرات این تب روی آن بازنویسی نشدند.'
                  : 'این جلسه در تب دیگری به‌روزرسانی شده است. برای جلوگیری از از دست رفتن پیشرفت، تغییرات این تب روی نسخه جدیدتر بازنویسی نشدند.',
          }),
        ),
        el(
          'div',
          { className: 'nav-group' },
          el('button', {
            type: 'button',
            className: 'btn btn-sm',
            text: 'خروجی پیشرفت فعلی (JSON)',
            onClick: exportProgressJson,
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-primary btn-sm',
            text: 'بارگذاری آخرین نسخه ذخیره‌شده',
            onClick: () => reloadLatestIntoState(),
          }),
        ),
      )
    : null;

  const criteriaList = el('div', { className: 'criteria-list' });
  for (const crit of CRITERIA) {
    const currentVote = resp.votes[crit.id] || null;
    const voteRow = el('div', { className: 'vote-row', role: 'group', 'aria-label': crit.titleFa });
    for (const opt of VOTE_OPTIONS) {
      const focusId = `vote:${crit.id}:${opt.value}`;
      const btn = el('button', {
        type: 'button',
        className: 'vote-btn',
        'data-focus-id': focusId,
        'aria-pressed': currentVote === opt.value ? 'true' : 'false',
        text: opt.label,
        onClick: () => {
          queueSessionMutation(
            (draft) => {
              const r = draft.responses[currentCaseId] || createEmptyResponse();
              if (!r.votes || typeof r.votes !== 'object') r.votes = {};
              const wasSkipped = Boolean(r.skipped);
              r.skipped = false;
              if (!wasSkipped && r.votes[crit.id] === opt.value) {
                delete r.votes[crit.id];
              } else {
                r.votes[crit.id] = opt.value;
              }
              r.updatedAt = new Date().toISOString();
              draft.responses[currentCaseId] = r;
            },
            { focusId },
          );
        },
      });
      voteRow.appendChild(btn);
    }

    criteriaList.appendChild(
      el(
        'div',
        { className: 'criterion-block' },
        el(
          'div',
          { className: 'criterion-header' },
          el(
            'h3',
            { className: 'criterion-title', text: crit.titleFa },
            ' ',
            el('span', { className: 'criterion-title-en', text: `(${crit.titleEn})` }),
          ),
          el('p', { className: 'muted m-0', text: crit.description }),
        ),
        voteRow,
      ),
    );
  }

  const issuesGrid = el('div', { className: 'issues-grid' });
  for (const issue of ISSUE_TAGS) {
    const side = resp.issues[issue.id] || null;
    const aActive = side === 'A' || side === 'both';
    const bActive = side === 'B' || side === 'both';

    const toggleSide = (clicked) => {
      queueSessionMutation(
        (draft) => {
          const r = draft.responses[currentCaseId] || createEmptyResponse();
          if (!r.issues || typeof r.issues !== 'object') r.issues = {};
          const curSide = r.issues[issue.id] || null;
          const curA = curSide === 'A' || curSide === 'both';
          const curB = curSide === 'B' || curSide === 'both';
          const wasSkipped = Boolean(r.skipped);
          r.skipped = false;
          const wasActive = clicked === 'A' ? curA : curB;
          const nextA = clicked === 'A' ? (wasSkipped && wasActive ? true : !curA) : curA;
          const nextB = clicked === 'B' ? (wasSkipped && wasActive ? true : !curB) : curB;
          if (nextA && nextB) r.issues[issue.id] = 'both';
          else if (nextA) r.issues[issue.id] = 'A';
          else if (nextB) r.issues[issue.id] = 'B';
          else delete r.issues[issue.id];
          r.updatedAt = new Date().toISOString();
          draft.responses[currentCaseId] = r;
        },
        { focusId: `issue:${issue.id}:${clicked}` },
      );
    };

    issuesGrid.appendChild(
      el(
        'div',
        { className: 'issue-item' },
        el(
          'div',
          { className: 'issue-labels' },
          el('span', { className: 'issue-fa', text: issue.labelFa }),
          el('span', { className: 'issue-en', text: issue.labelEn }),
        ),
        el(
          'div',
          { className: 'issue-sides' },
          el('button', {
            type: 'button',
            className: 'issue-side-btn',
            'data-focus-id': `issue:${issue.id}:A`,
            'aria-pressed': aActive ? 'true' : 'false',
            'aria-label': `${issue.labelFa} در ترجمه A`,
            text: 'A',
            onClick: () => {
              toggleSide('A');
            },
          }),
          el('button', {
            type: 'button',
            className: 'issue-side-btn',
            'data-focus-id': `issue:${issue.id}:B`,
            'aria-pressed': bActive ? 'true' : 'false',
            'aria-label': `${issue.labelFa} در ترجمه B`,
            text: 'B',
            onClick: () => {
              toggleSide('B');
            },
          }),
        ),
      ),
    );
  }

  const notesEl = el('textarea', {
    className: 'notes-input',
    maxLength: String(MAX_NOTE_LENGTH),
    placeholder: 'یادداشت اختیاری درباره معنا، روانی، ترتیب کلمات یا محل قالب‌بندی…',
    'aria-label': 'یادداشت اختیاری',
    onInput: (e) => {
      const value = e.target.value;
      state.pendingNotes.set(currentCaseId, value);
      queueSessionMutation(
        (draft, prevStored) => {
          if (state.pendingNotes.get(currentCaseId) !== value) return false;
          if ((prevStored.responses[currentCaseId]?.notes ?? '') === value) return false;
          const r = draft.responses[currentCaseId] || createEmptyResponse();
          r.notes = value;
          r.updatedAt = new Date().toISOString();
          draft.responses[currentCaseId] = r;
          return true;
        },
        {
          renderAfter: false,
        },
      );
    },
  });
  notesEl.value = state.pendingNotes.has(currentCaseId)
    ? state.pendingNotes.get(currentCaseId)
    : resp.notes || '';

  const skippedBanner = resp.skipped
    ? el(
        'div',
        { className: 'banner banner-warning skipped-resume-banner mt-10' },
        el(
          'div',
          {},
          el('span', { className: 'banner-title', text: 'این مورد فعلاً رد شده است' }),
          el('span', {
            text: 'تا زمان ادامه ارزیابی، این مورد از امتیازدهی نهایی کنار گذاشته می‌شود. رأی‌ها، برچسب‌های خطا و یادداشت‌های قبلی شما حفظ شده‌اند.',
          }),
        ),
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          'data-focus-id': 'resume-skipped',
          text: 'ادامه ارزیابی این مورد',
          onClick: () => {
            queueSessionMutation(
              (draft) => {
                const r = draft.responses[currentCaseId] || createEmptyResponse();
                r.skipped = false;
                r.updatedAt = new Date().toISOString();
                draft.responses[currentCaseId] = r;
              },
              {
                onCommitted: () => {
                  rerenderPreservingFocus(`vote:${CRITERIA[0].id}:${VOTE_OPTIONS[0].value}`);
                  showToast('این مورد دوباره در ارزیابی فعال شد.', 'success', 3000);
                },
              },
            );
          },
        }),
      )
    : null;

  const formCard = el(
    'section',
    { className: 'surface' },
    el('h2', { className: 'section-title', text: 'معیارهای ارزیابی' }),
    el('p', {
      className: 'section-desc',
      text: 'برای هر معیار به‌صورت مستقل رأی دهید. هیچ گزینه‌ای از پیش انتخاب نشده است.',
    }),
    skippedBanner,
    criteriaList,
    el('hr', { className: 'divider' }),
    el('h3', { className: 'section-title', text: 'برچسب‌های خطا (اختیاری)' }),
    el('p', {
      className: 'section-desc',
      text: 'در صورت مشاهده هر یک از خطاها، مشخص کنید در ترجمه A، ترجمه B یا هر دو وجود دارد.',
    }),
    issuesGrid,
    el('hr', { className: 'divider' }),
    el('h3', { className: 'section-title', text: 'یادداشت (اختیاری)' }),
    notesEl,
  );

  const originIndex = session.currentIndex;
  const isFirst = originIndex === 0;
  const isLast = originIndex === session.order.length - 1;

  const navBar = el(
    'section',
    { className: 'surface nav-bar' },
    el(
      'div',
      { className: 'nav-group' },
      el('button', {
        type: 'button',
        className: 'btn',
        disabled: isFirst,
        text: 'مورد قبلی',
        onClick: () => {
          queueSessionMutation(
            (draft) => {
              if (draft.currentIndex > 0) draft.currentIndex -= 1;
            },
            {
              expectedIndex: originIndex,
              expectedCaseId: currentCaseId,
              onCommitted: () => {
                render();
                window.scrollTo({ top: 0, behavior: 'auto' });
              },
            },
          );
        },
      }),
      el('button', {
        type: 'button',
        className: 'btn',
        text: 'رد کردن فعلاً',
        onClick: () => {
          queueSessionMutation(
            (draft) => {
              const r = draft.responses[currentCaseId] || createEmptyResponse();
              r.skipped = true;
              r.updatedAt = new Date().toISOString();
              draft.responses[currentCaseId] = r;
              if (draft.currentIndex < draft.order.length - 1) draft.currentIndex += 1;
            },
            {
              expectedIndex: originIndex,
              expectedCaseId: currentCaseId,
              onCommitted: () => {
                render();
                window.scrollTo({ top: 0, behavior: 'auto' });
              },
            },
          );
        },
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-ghost',
        text: 'پاک‌کردن پاسخ این مورد',
        onClick: () => {
          queueSessionMutation(
            (draft) => {
              draft.responses[currentCaseId] = createEmptyResponse();
            },
            {
              clearPendingNoteCaseId: currentCaseId,
            },
          );
        },
      }),
    ),
    el(
      'div',
      { className: 'nav-group' },
      !isLast
        ? el('button', {
            type: 'button',
            className: 'btn btn-primary',
            text: 'مورد بعدی',
            onClick: () => {
              queueSessionMutation(
                (draft) => {
                  if (draft.currentIndex < draft.order.length - 1) draft.currentIndex += 1;
                },
                {
                  expectedIndex: originIndex,
                  expectedCaseId: currentCaseId,
                  onCommitted: () => {
                    render();
                    window.scrollTo({ top: 0, behavior: 'auto' });
                  },
                },
              );
            },
          })
        : null,
      el('button', {
        type: 'button',
        className: isLast ? 'btn btn-primary' : 'btn',
        text: 'پایان و نمایش نتایج',
        onClick: promptFinishAndReveal,
      }),
    ),
  );

  rootEl.append(
    conflictBanner || document.createComment('no-conflict'),
    toolbar,
    sourceCard,
    alternativesGrid,
    formCard,
    navBar,
  );
}

function buildStatBar(bucket) {
  const bar = el('div', { className: 'stat-bar', 'aria-hidden': 'true' });
  const total = bucket.totalCases || 1;
  const parts = [
    ['bar-candidate', bucket.candidateWins],
    ['bar-baseline', bucket.baselineWins],
    ['bar-tie', bucket.ties],
    ['bar-both-bad', bucket.bothUnacceptable],
    ['bar-unable', bucket.unable],
  ];
  for (const [cls, count] of parts) {
    if (count > 0) {
      const seg = el('div', { className: cls });
      seg.style.width = `${(count / total) * 100}%`;
      bar.appendChild(seg);
    }
  }
  return bar;
}

function renderResultsView() {
  const report = state.revealedReport;
  if (!report) {
    state.view = 'setup';
    render();
    return;
  }

  const headerCard = el(
    'section',
    { className: 'surface' },
    el(
      'div',
      { className: 'eval-toolbar-top' },
      el(
        'div',
        {},
        el('h2', { className: 'section-title', text: 'نتایج نهایی ارزیابی (آشکارشده)' }),
        el('p', { className: 'section-desc', text: report.dataset.datasetLabel }),
      ),
      el(
        'div',
        { className: 'nav-group' },
        el('button', {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          text: 'خروجی JSON',
          onClick: exportReportJson,
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-sm',
          text: 'خروجی CSV',
          onClick: exportReportCsv,
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-sm btn-danger',
          text: 'جلسه جدید / بازنشانی',
          onClick: () => promptResetSession(),
        }),
      ),
    ),
    el(
      'div',
      { className: 'setup-meta-row' },
      el('span', {
        className: `badge ${report.dataset.evidenceStatus === 'previously-observed' ? 'badge-warning' : 'badge-neutral'}`,
        text: EVIDENCE_LABELS[report.dataset.evidenceStatus] || report.dataset.evidenceStatus,
      }),
      el('span', {
        className: 'badge badge-neutral tabular',
        text: `${report.session.evaluatedCaseCount} مورد در این جلسه`,
      }),
      el('span', {
        className: 'badge badge-neutral ltr-inline',
        text: report.dataset.datasetId,
      }),
    ),
    report.dataset.evidenceNote
      ? el(
          'div',
          { className: 'banner banner-warning mt-14' },
          el('span', { className: 'banner-title', text: 'توجه روش‌شناختی درباره مجموعه داده' }),
          report.dataset.evidenceNote,
        )
      : null,
    el(
      'div',
      { className: 'banner banner-info mt-10' },
      el('span', { className: 'banner-title', text: 'محدودیت تفسیر نتایج' }),
      el(
        'ul',
        { className: 'checklist mt-4' },
        ...report.methodologyNotes.map((n) => el('li', { text: n })),
      ),
    ),
  );

  const statsGrid = el('div', { className: 'stats-cards' });
  for (const crit of CRITERIA) {
    const b = report.summaryByCriterion[crit.id];
    statsGrid.appendChild(
      el(
        'div',
        { className: 'stat-card' },
        el(
          'div',
          {},
          el('h3', { className: 'criterion-title', text: crit.titleFa }),
          el('span', { className: 'criterion-title-en', text: crit.titleEn }),
        ),
        buildStatBar(b),
        el(
          'div',
          { className: 'stat-kv-list tabular' },
          el('div', { className: 'stat-kv' }, el('span', { text: 'برتری Candidate:' }), el('strong', { text: `${b.candidateWins}` })),
          el('div', { className: 'stat-kv' }, el('span', { text: 'برتری Baseline:' }), el('strong', { text: `${b.baselineWins}` })),
          el('div', { className: 'stat-kv' }, el('span', { text: 'تفاوت محسوسی ندارند:' }), el('strong', { text: `${b.ties}/${b.totalCases}` })),
          el('div', { className: 'stat-kv' }, el('span', { text: 'هر دو نامناسب:' }), el('strong', { text: `${b.bothUnacceptable}/${b.totalCases}` })),
          el('div', { className: 'stat-kv' }, el('span', { text: 'قادر به ارزیابی نیستم:' }), el('strong', { text: `${b.unable}/${b.totalCases}` })),
          el('div', { className: 'stat-kv' }, el('span', { text: 'رد شده / بدون پاسخ:' }), el('strong', { text: `${b.skipped}/${b.totalCases}` })),
          el('hr', { className: 'divider divider-tight' }),
          el('div', { className: 'stat-kv' }, el('span', { text: 'نرخ Candidate در آرای قطعی:' }), el('strong', { className: 'ltr-inline', text: formatRatio(b.rates.candidateAmongDecisive) })),
          el('div', { className: 'stat-kv' }, el('span', { text: 'نرخ Baseline در آرای قطعی:' }), el('strong', { className: 'ltr-inline', text: formatRatio(b.rates.baselineAmongDecisive) })),
          el('div', { className: 'stat-kv' }, el('span', { text: 'نرخ Candidate در کل موارد ارزیابی‌پذیر:' }), el('strong', { className: 'ltr-inline', text: formatRatio(b.rates.candidateAmongEvaluable) })),
          el('div', { className: 'stat-kv' }, el('span', { text: 'نرخ Candidate در کل جلسه:' }), el('strong', { className: 'ltr-inline', text: formatRatio(b.rates.candidateAmongAllCases) })),
        ),
      ),
    );
  }
  const summarySection = el(
    'section',
    { className: 'surface' },
    el('h2', { className: 'section-title', text: 'خلاصه آمار بر اساس معیار ارزیابی' }),
    statsGrid,
  );

  const makeBreakdownTable = (title, mapObj, labelFn) => {
    const thead = el(
      'thead',
      {},
      el(
        'tr',
        {},
        el('th', { text: 'گروه' }),
        el('th', { text: 'معیار' }),
        el('th', { text: 'Candidate' }),
        el('th', { text: 'Baseline' }),
        el('th', { text: 'مساوی' }),
        el('th', { text: 'هر دو نامناسب' }),
        el('th', { text: 'غیرقابل‌ارزیابی' }),
        el('th', { text: 'ردشده' }),
        el('th', { text: 'نرخ Candidate (قطعی)' }),
      ),
    );
    const tbody = el('tbody');
    for (const [key, critMap] of Object.entries(mapObj)) {
      for (const crit of CRITERIA) {
        const b = critMap[crit.id];
        tbody.appendChild(
          el(
            'tr',
            {},
            el('td', { text: labelFn(key) }),
            el('td', { text: crit.titleFa }),
            el('td', { className: 'tabular', text: `${b.candidateWins}` }),
            el('td', { className: 'tabular', text: `${b.baselineWins}` }),
            el('td', { className: 'tabular', text: `${b.ties}` }),
            el('td', { className: 'tabular', text: `${b.bothUnacceptable}` }),
            el('td', { className: 'tabular', text: `${b.unable}` }),
            el('td', { className: 'tabular', text: `${b.skipped}` }),
            el('td', { className: 'tabular ltr-inline', text: formatRatio(b.rates.candidateAmongDecisive) }),
          ),
        );
      }
    }
    return el(
      'section',
      { className: 'surface' },
      el('h2', { className: 'section-title', text: title }),
      el('div', { className: 'table-wrap' }, el('table', { className: 'data-table' }, thead, tbody)),
    );
  };

  const pairTable = makeBreakdownTable('تفکیک بر اساس جفت زبان', report.breakdownByLanguagePair, formatPairShort);
  const categoryTable = makeBreakdownTable('تفکیک بر اساس دسته فیکسچر', report.breakdownByCategory, (k) => k);

  const issueTbody = el('tbody');
  for (const row of report.breakdownByIssue) {
    issueTbody.appendChild(
      el(
        'tr',
        {},
        el('td', { text: row.labelFa }),
        el('td', { className: 'ltr-inline muted', text: row.labelEn }),
        el('td', { className: 'tabular', text: String(row.candidateCount) }),
        el('td', { className: 'tabular', text: String(row.baselineCount) }),
        el('td', { className: 'tabular', text: String(row.bothCount) }),
        el('td', { className: 'tabular', text: String(row.totalCasesFlagged) }),
      ),
    );
  }
  const issueSection = el(
    'section',
    { className: 'surface' },
    el('h2', { className: 'section-title', text: 'تفکیک بر اساس نوع خطا' }),
    el(
      'div',
      { className: 'table-wrap' },
      el(
        'table',
        { className: 'data-table' },
        el(
          'thead',
          {},
          el(
            'tr',
            {},
            el('th', { text: 'خطا' }),
            el('th', { text: 'شناسه' }),
            el('th', { text: 'Candidate (کل)' }),
            el('th', { text: 'Baseline (کل)' }),
            el('th', { text: 'هر دو (مشترک)' }),
            el('th', { text: 'موارد دارای برچسب' }),
          ),
        ),
        issueTbody,
      ),
    ),
  );

  let unmatchedSection = null;
  if (
    report.unmatchedOrFailed &&
    (report.unmatchedOrFailed.cases?.length || report.unmatchedOrFailed.firefoxStatus || report.unmatchedOrFailed.notes?.length)
  ) {
    const items = [];
    for (const u of report.unmatchedOrFailed.cases || []) {
      items.push(
        el('li', {
          text: `${u.fixture} (${u.browser}): Baseline = ${u.baselineClassification} (HTTP ${u.baselineStatus}), Candidate = ${u.candidateClassification} (HTTP ${u.candidateStatus}) — ${u.reason}`,
        }),
      );
    }
    if (report.unmatchedOrFailed.firefoxStatus) {
      const ff = report.unmatchedOrFailed.firefoxStatus;
      items.push(
        el('li', {
          text: `Firefox: آفلاین ${ff.offlineValidation}، ماتریس زنده ${ff.liveMatrixStatus}${ff.singleLiveProbe ? `، آخرین پروب زنده تک‌درخواستی: HTTP ${ff.singleLiveProbe.httpStatus}` : ''}`,
        }),
      );
    }
    for (const note of report.unmatchedOrFailed.notes || []) {
      items.push(el('li', { text: String(note) }));
    }
    unmatchedSection = el(
      'section',
      { className: 'surface' },
      el('h2', { className: 'section-title', text: 'موارد تطبیق‌نیافته، ناموفق یا معلق (خارج از امتیازدهی)' }),
      el('ul', { className: 'checklist' }, ...items),
    );
  }

  const casesWrap = el('div', { className: 'stack' });
  report.cases.forEach((item, idx) => {
    const voteChips = el('div', { className: 'result-vote-chips' });
    for (const crit of CRITERIA) {
      const v = item.votes[crit.id];
      const badgeCls =
        v.revealedOutcome === 'candidate'
          ? 'badge-accent'
          : v.revealedOutcome === 'baseline'
            ? 'badge-neutral'
            : v.revealedOutcome === 'tie'
              ? 'badge-success'
              : v.revealedOutcome === 'both_unacceptable'
                ? 'badge-danger'
                : 'badge-warning';
      voteChips.appendChild(
        el('span', {
          className: `badge ${badgeCls}`,
          text: `${crit.titleFa}: ${OUTCOME_LABELS[v.revealedOutcome] || v.revealedOutcome}`,
        }),
      );
    }

    const issueEntries = Object.entries(item.issues || {});
    const issueChips =
      issueEntries.length > 0
        ? el(
            'div',
            { className: 'result-vote-chips' },
            ...issueEntries.map(([issueId, info]) => {
              const tag = ISSUE_TAGS.find((t) => t.id === issueId);
              return el('span', {
                className: 'badge badge-warning',
                text: `${tag ? tag.labelFa : issueId}: ${info.revealedStrategy}`,
              });
            }),
          )
        : null;

    casesWrap.appendChild(
      el(
        'article',
        { className: 'result-case-card' },
        el(
          'div',
          { className: 'result-case-meta' },
          el('strong', { className: 'tabular', text: `#${idx + 1}` }),
          el('span', { className: 'badge badge-neutral ltr-inline', text: item.fixture }),
          el('span', { className: 'badge badge-neutral ltr-inline', text: item.category }),
          el('span', { className: 'badge badge-accent', text: formatPairShort(item.pair) }),
          el('span', {
            className: 'badge badge-neutral ltr-inline',
            text: `A = ${item.displayedAssignment.A} | B = ${item.displayedAssignment.B}`,
          }),
          el('span', {
            className: 'muted ltr-inline',
            text: `eff(B): ${item.effectiveLanguagePair?.baseline || '-'} / eff(C): ${item.effectiveLanguagePair?.candidate || '-'}`,
          }),
        ),
        el(
          'div',
          {},
          el('div', { className: 'muted', text: 'متن مبدأ:' }),
          createTextBox(item.template, item.sourceNodes, item.sourceLang),
        ),
        el(
          'div',
          { className: 'alternatives-grid' },
          el(
            'div',
            {},
            el('div', { className: 'card-label mb-6', text: 'Candidate' }),
            createTextBox(item.template, item.candidateNodes, item.targetLang),
          ),
          el(
            'div',
            {},
            el('div', { className: 'card-label mb-6', text: 'Baseline' }),
            createTextBox(item.template, item.baselineNodes, item.targetLang),
          ),
        ),
        voteChips,
        issueChips,
        item.notes ? el('div', { className: 'banner', text: `یادداشت: ${item.notes}` }) : null,
      ),
    );
  });

  const detailSection = el(
    'section',
    { className: 'surface' },
    el('h2', { className: 'section-title', text: 'جزئیات موردبه‌مورد' }),
    casesWrap,
  );

  rootEl.append(
    headerCard,
    summarySection,
    pairTable,
    categoryTable,
    issueSection,
    unmatchedSection || document.createComment('no-unmatched'),
    detailSection,
  );
}

function rerenderPreservingFocus(explicitFocusId = null) {
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;
  const focusId =
    explicitFocusId ||
    (document.activeElement instanceof HTMLElement
      ? document.activeElement.getAttribute('data-focus-id')
      : null);
  render();
  window.scrollTo({ left: scrollX, top: scrollY, behavior: 'auto' });
  if (focusId) {
    const target = rootEl.querySelector(`[data-focus-id="${focusId}"]`);
    if (target instanceof HTMLElement && !target.hasAttribute('disabled')) {
      target.focus({ preventScroll: true });
    }
  }
}

function render() {
  clearNode(rootEl);
  if (state.view === 'setup') renderSetupView();
  else if (state.view === 'evaluate') renderEvaluateView();
  else if (state.view === 'results') renderResultsView();
}

/* ---------------- Bootstrap ---------------- */

async function loadDefaultDataset({ ignoreSavedActive = false } = {}) {
  try {
    if (!ignoreSavedActive) {
      let activeRef = null;
      try {
        const rawRef = localStorage.getItem(STORAGE.activeDatasetRef);
        if (rawRef) activeRef = JSON.parse(rawRef);
      } catch {
        activeRef = null;
      }
      const candidateStorageId = activeRef?.source === 'custom' ? activeRef.storageId : null;
      const legacyId = !candidateStorageId ? localStorage.getItem(STORAGE.activeDatasetId) : null;
      const storageId = candidateStorageId || legacyId;
      if (storageId) {
        const custom = loadCustomDatasetByStorageId(storageId);
        if (custom) {
          state.blindDataset = custom;
          state.datasetSource = 'custom';
          state.datasetStorageId = storageId;
          state.selectedPairsDraft = new Set(getAvailablePairs(custom).map((p) => p.pair));
          state.sessionGeneration += 1;
          state.pendingNotes.clear();
          state.sessionConflict = null;
          const { session: saved, known } = loadSavedSessionMeta(custom, storageId);
          state.setupKnownSession = known;
          if (saved && !saved.completed) {
            state.session = saved;
            state.sessionRevision = saved.revision ?? 1;
            state.view = 'evaluate';
          } else {
            state.session = null;
            state.sessionRevision = null;
            state.view = 'setup';
          }
          render();
          return;
        }
      }
    }

    const res = await fetch(DEFAULT_BLIND_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = validateBlindDataset(await res.json());
    state.blindDataset = data;
    state.datasetSource = 'default';
    state.datasetStorageId = data.datasetId;
    state.sessionGeneration += 1;
    state.pendingNotes.clear();
    state.session = null;
    state.sessionRevision = null;
    state.sessionConflict = null;
    state.revealedReport = null;
    state.selectedPairsDraft = new Set(getAvailablePairs(data).map((p) => p.pair));
    try {
      localStorage.removeItem(STORAGE.activeDatasetRef);
      localStorage.setItem(STORAGE.activeDatasetId, data.datasetId);
    } catch {
      // ignore
    }

    const { session: saved, known } = loadSavedSessionMeta(data, data.datasetId);
    state.setupKnownSession = known;
    if (saved && !saved.completed) {
      state.session = saved;
      state.sessionRevision = saved.revision ?? 1;
      state.view = 'evaluate';
    } else {
      state.view = 'setup';
    }
    render();
  } catch (err) {
    clearNode(rootEl);
    rootEl.appendChild(
      el(
        'section',
        { className: 'surface' },
        el('h2', { className: 'section-title', text: 'بارگذاری خودکار مجموعه داده ممکن نشد' }),
        el('p', {
          className: 'section-desc',
          text:
            window.location.protocol === 'file:'
              ? 'باز کردن مستقیم با file:// ممکن است مانع خواندن فایل‌های JSON و ذخیره پایدار در مرورگر شود. لطفاً ابزار را با سرور محلی اجرا کنید:'
              : `خطا در خواندن مجموعه داده: ${err.message}`,
        }),
        el('pre', {
          className: 'text-render-box ltr-inline',
          dir: 'ltr',
          text: 'node scripts/dev/inline-translation-quality-benchmark/human-evaluation/serve.mjs',
        }),
        el(
          'div',
          { className: 'setup-actions' },
          el('button', {
            type: 'button',
            className: 'btn btn-primary',
            text: 'بارگذاری دستی مجموعه داده (JSON)',
            onClick: () => importDatasetInput.click(),
          }),
        ),
      ),
    );
  }
}

initTheme();
bindFileInputs();
loadDefaultDataset();
