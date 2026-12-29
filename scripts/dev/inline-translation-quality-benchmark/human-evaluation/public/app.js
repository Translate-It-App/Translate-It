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
  session: null,
  view: 'setup', // 'setup' | 'evaluate' | 'results'
  revealedReport: null,
  selectedPairsDraft: new Set(),
  modalOpen: false,
};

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

function closeModal() {
  state.modalOpen = false;
  modalRoot.classList.add('hidden');
  clearNode(modalRoot);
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
  clearNode(modalRoot);
  state.modalOpen = true;

  const cancelBtn = el('button', {
    type: 'button',
    className: 'btn',
    text: 'انصراف',
    onClick: closeModal,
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
              closeModal();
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
        closeModal();
      }
    },
  });

  const card = el(
    'div',
    { className: 'modal-card' },
    el('h2', { className: 'section-title', text: title }),
    ...bodyLines.map((line) => el('p', { className: 'section-desc', text: line })),
    el('div', { className: 'modal-actions' }, cancelBtn, secondaryBtn, confirmBtn),
  );

  modalRoot.appendChild(card);
  modalRoot.classList.remove('hidden');
  cancelBtn.focus();
}

modalRoot.addEventListener('click', (e) => {
  if (e.target === modalRoot) closeModal();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && state.modalOpen) {
    closeModal();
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

function storageSessionKey(datasetId) {
  return `${STORAGE.sessionPrefix}${datasetId}`;
}

function saveSession() {
  if (!state.session) return;
  state.session.updatedAt = new Date().toISOString();
  try {
    localStorage.setItem(storageSessionKey(state.session.datasetId), JSON.stringify(state.session));
    localStorage.setItem(STORAGE.activeDatasetId, state.session.datasetId);
  } catch (err) {
    showToast('ذخیره‌سازی محلی با خطا مواجه شد: ' + err.message, 'error');
  }
}

function loadSavedSession(blindDataset) {
  try {
    const raw = localStorage.getItem(storageSessionKey(blindDataset.datasetId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return validateSessionObject(parsed, blindDataset);
  } catch {
    showToast('جلسه ذخیره‌شده محلی نامعتبر بود و نادیده گرفته شد.', 'error', 5000);
    return null;
  }
}

function clearSavedSession(datasetId) {
  try {
    localStorage.removeItem(storageSessionKey(datasetId));
  } catch {
    // ignore
  }
}

function saveCustomDatasetAndKey(blindDataset, answerKey) {
  localStorage.setItem(
    `${STORAGE.datasetPrefix}${blindDataset.datasetId}`,
    JSON.stringify(blindDataset),
  );
  localStorage.setItem(`${STORAGE.keyPrefix}${blindDataset.datasetId}`, JSON.stringify(answerKey));
  localStorage.setItem(STORAGE.activeDatasetId, blindDataset.datasetId);
}

function loadCustomDataset(datasetId) {
  try {
    const raw = localStorage.getItem(`${STORAGE.datasetPrefix}${datasetId}`);
    if (!raw) return null;
    return validateBlindDataset(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function fetchAnswerKeyForReveal() {
  if (state.datasetSource === 'custom') {
    const raw = localStorage.getItem(`${STORAGE.keyPrefix}${state.blindDataset.datasetId}`);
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
  const payload = {
    type: 'ti-inline-eval-progress',
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    session: state.session,
  };
  const name = `ti-eval-progress-${state.session.datasetId}-${state.session.sessionId}.json`;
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

function startNewSession(selectedPairs) {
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

  state.session = {
    sessionId: generateSessionId(),
    datasetId: state.blindDataset.datasetId,
    datasetHash: state.blindDataset.datasetHash,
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
  state.revealedReport = null;
  saveSession();
  state.view = 'evaluate';
  render();
  showToast('جلسه ارزیابی جدید با ترتیب و برچسب‌گذاری تصادفی ایجاد شد.', 'success');
}

async function revealResultsNow() {
  const answerKey = await fetchAnswerKeyForReveal();
  if (!state.session.completed) {
    state.session.completed = true;
    state.session.completedAt = new Date().toISOString();
    saveSession();
  }
  state.revealedReport = computeRevealedReport({
    blindDataset: state.blindDataset,
    answerKey,
    session: state.session,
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

function promptResetSession() {
  openConfirmModal({
    title: 'شروع مجدد و پاک‌کردن جلسه فعلی',
    bodyLines: [
      'آیا مطمئن هستید که می‌خواهید پیشرفت جلسه فعلی را پاک کنید؟',
      'در صورت نیاز، پیش از بازنشانی می‌توانید از دکمه «خروجی پیشرفت» نسخه پشتیبان بگیرید.',
    ],
    confirmLabel: 'بله، پاک شود',
    confirmClass: 'btn-danger',
    onConfirm: () => {
      clearSavedSession(state.blindDataset.datasetId);
      state.session = null;
      state.revealedReport = null;
      state.selectedPairsDraft = new Set(getAvailablePairs(state.blindDataset).map((p) => p.pair));
      state.view = 'setup';
      render();
      showToast('جلسه فعلی بازنشانی شد.', 'info');
    },
  });
}

/* ---------------- File Imports ---------------- */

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
          onSecondary: () => {
            state.session = validSession;
            state.revealedReport = null;
            saveSession();
            state.view = 'setup';
            render();
            showToast('پیشرفت تکمیل‌شده بدون افشای استراتژی‌ها ذخیره شد.', 'success', 5000);
          },
          onConfirm: async () => {
            try {
              state.session = validSession;
              state.revealedReport = null;
              saveSession();
              await revealResultsNow();
              showToast('پیشرفت بازیابی شد و نتایج با تأیید شما نمایش داده شدند.', 'success', 5000);
            } catch (err) {
              showToast('خطا در آشکارسازی نتایج: ' + err.message, 'error', 6000);
            }
          },
        });
      } else {
        state.session = validSession;
        state.revealedReport = null;
        saveSession();
        state.view = 'evaluate';
        render();
        showToast('پیشرفت ارزیابی با موفقیت بازیابی شد.', 'success');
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
      saveCustomDatasetAndKey(blindDataset, answerKey);
      state.blindDataset = blindDataset;
      state.datasetSource = 'custom';
      state.session = null;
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
  const existing = loadSavedSession(ds);

  if (state.selectedPairsDraft.size === 0) {
    for (const p of pairs) state.selectedPairsDraft.add(p.pair);
  }

  const evidenceClass =
    ds.evidenceStatus === 'previously-observed'
      ? 'badge-warning'
      : ds.evidenceStatus === 'unseen'
        ? 'badge-success'
        : 'badge-neutral';

  const startBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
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
            onClick: promptResetSession,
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
          session.currentIndex = idx;
          saveSession();
          render();
          window.scrollTo({ top: 0, behavior: 'auto' });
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
          onClick: promptResetSession,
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

  const criteriaList = el('div', { className: 'criteria-list' });
  for (const crit of CRITERIA) {
    const currentVote = resp.votes[crit.id] || null;
    const voteRow = el('div', { className: 'vote-row', role: 'group', 'aria-label': crit.titleFa });
    for (const opt of VOTE_OPTIONS) {
      const btn = el('button', {
        type: 'button',
        className: 'vote-btn',
        'aria-pressed': currentVote === opt.value ? 'true' : 'false',
        text: opt.label,
        onClick: () => {
          const wasSkipped = resp.skipped;
          resp.skipped = false;
          if (!wasSkipped && resp.votes[crit.id] === opt.value) {
            delete resp.votes[crit.id];
          } else {
            resp.votes[crit.id] = opt.value;
          }
          resp.updatedAt = new Date().toISOString();
          saveSession();
          render();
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
      const wasSkipped = resp.skipped;
      resp.skipped = false;
      const wasActive = clicked === 'A' ? aActive : bActive;
      const nextA = clicked === 'A' ? (wasSkipped && wasActive ? true : !aActive) : aActive;
      const nextB = clicked === 'B' ? (wasSkipped && wasActive ? true : !bActive) : bActive;
      if (nextA && nextB) resp.issues[issue.id] = 'both';
      else if (nextA) resp.issues[issue.id] = 'A';
      else if (nextB) resp.issues[issue.id] = 'B';
      else delete resp.issues[issue.id];
      resp.updatedAt = new Date().toISOString();
      saveSession();
      render();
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
            'aria-pressed': aActive ? 'true' : 'false',
            'aria-label': `${issue.labelFa} در ترجمه A`,
            text: 'A',
            onClick: () => toggleSide('A'),
          }),
          el('button', {
            type: 'button',
            className: 'issue-side-btn',
            'aria-pressed': bActive ? 'true' : 'false',
            'aria-label': `${issue.labelFa} در ترجمه B`,
            text: 'B',
            onClick: () => toggleSide('B'),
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
      resp.notes = e.target.value;
      resp.updatedAt = new Date().toISOString();
      saveSession();
    },
  });
  notesEl.value = resp.notes || '';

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
          text: 'ادامه ارزیابی این مورد',
          onClick: () => {
            resp.skipped = false;
            resp.updatedAt = new Date().toISOString();
            saveSession();
            render();
            showToast('این مورد دوباره در ارزیابی فعال شد.', 'success', 3000);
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

  const isFirst = session.currentIndex === 0;
  const isLast = session.currentIndex === session.order.length - 1;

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
          session.currentIndex -= 1;
          saveSession();
          render();
          window.scrollTo({ top: 0, behavior: 'auto' });
        },
      }),
      el('button', {
        type: 'button',
        className: 'btn',
        text: 'رد کردن فعلاً',
        onClick: () => {
          resp.skipped = true;
          resp.updatedAt = new Date().toISOString();
          if (!isLast) session.currentIndex += 1;
          saveSession();
          render();
          window.scrollTo({ top: 0, behavior: 'auto' });
        },
      }),
      el('button', {
        type: 'button',
        className: 'btn btn-ghost',
        text: 'پاک‌کردن پاسخ این مورد',
        onClick: () => {
          session.responses[currentCaseId] = createEmptyResponse();
          saveSession();
          render();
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
              session.currentIndex += 1;
              saveSession();
              render();
              window.scrollTo({ top: 0, behavior: 'auto' });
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

  rootEl.append(toolbar, sourceCard, alternativesGrid, formCard, navBar);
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
          onClick: promptResetSession,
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
      const activeId = localStorage.getItem(STORAGE.activeDatasetId);
      if (activeId) {
        const custom = loadCustomDataset(activeId);
        if (custom) {
          state.blindDataset = custom;
          state.datasetSource = 'custom';
          state.selectedPairsDraft = new Set(getAvailablePairs(custom).map((p) => p.pair));
          const saved = loadSavedSession(custom);
          if (saved && !saved.completed) {
            state.session = saved;
            state.view = 'evaluate';
          } else {
            state.session = null;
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
    state.session = null;
    state.revealedReport = null;
    state.selectedPairsDraft = new Set(getAvailablePairs(data).map((p) => p.pair));
    try {
      localStorage.setItem(STORAGE.activeDatasetId, data.datasetId);
    } catch {
      // ignore
    }

    const saved = loadSavedSession(data);
    if (saved && !saved.completed) {
      state.session = saved;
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
