import { computed, nextTick, onMounted, onUnmounted, ref, unref, watch } from 'vue'
import { useResourceTracker } from '@/composables/core/useResourceTracker.js'
import { pageEventBus } from '@/core/PageEventBus.js'
import { SELECTION_EVENTS } from '@/features/text-selection/events/SelectionEvents.js'
import { MessageActions } from '@/shared/messaging/core/MessageActions.js'
import { MessageContexts, MessageFormat } from '@/shared/messaging/core/MessagingCore.js'
import {
  TranslationMode,
  getEffectiveProviderAsync
} from '@/shared/config/config.js'
import { sendRegularMessage } from '@/shared/messaging/core/UnifiedMessaging.js'
import { getScopedLogger } from '@/shared/logging/logger.js'
import { LOG_COMPONENTS } from '@/shared/logging/logConstants.js'
import ExtensionContextManager from '@/core/extensionContext.js'
import { SimpleMarkdown, ExtractionStrategy } from '@/shared/utils/text/markdown.js'
import { loadPdfWindowLayout, savePdfWindowLayout, savePdfWindowPosition } from './usePdfWindowPersistence.js'
import { usePdfWindowDocking } from './usePdfWindowDocking.js'
import { usePdfWindowDrag } from './usePdfWindowDrag.js'
import { usePdfWindowPlacement } from './usePdfWindowPlacement.js'
import { AUTO_DETECT_VALUE } from '@/shared/constants/core.js'
import { getLanguageNameFromCode } from '@/shared/config/languageConstants.js'
import { toast } from 'vue-sonner'
import { buildPdfSelectionIconStyle, PDF_WINDOW_LAYOUT, getViewportSize } from '@/apps/pdf/utils/pdfWindowGeometry.js'
import {
  isTranslationDomainError,
  getPdfWindowsHostTranslationPresentation,
} from '@/apps/pdf/presentation/PdfWindowsHostErrorPresenter.js'

const logger = getScopedLogger(LOG_COMPONENTS.PDF, 'usePdfWindowsHost')
const PDF_CONTEXT_WARNING = 'Extension updated or reloaded. Please refresh the page to continue.'

function notifyPdfContextWarning() {
  toast.warning(PDF_CONTEXT_WARNING, { id: 'extension-update-warning' })
}

function handlePdfContextError(error) {
  if (!ExtensionContextManager.isContextError(error)) return

  ExtensionContextManager.handleContextError(error, 'pdf-selection-translation', { notifyUser: true })
  if (ExtensionContextManager.isPermanentContextInvalidation(error)) {
    notifyPdfContextWarning()
  }
}
function isPdfSelectionContext(context) {
  if (!context) return false

  if (typeof context === 'string') {
    return context === 'pdf-viewer' || context === 'pdf-translation'
  }

  return context.source === 'pdf-viewer' || context.isPdf === true
}

function isPrimaryPointerDismissEvent(event) {
  if (!event || typeof event !== 'object') {
    return false
  }

  if (event.isPrimary === false) {
    return false
  }

  if (typeof event.button === 'number' && event.button !== 0) {
    return false
  }

  if (typeof event.buttons === 'number' && event.buttons > 1) {
    return false
  }

  return true
}

function resolveLanguageDisplayName(code) {
  if (typeof code !== 'string') {
    return ''
  }

  const normalizedCode = code.trim()
  if (!normalizedCode || normalizedCode.toLowerCase() === AUTO_DETECT_VALUE) {
    return ''
  }

  const languageName = getLanguageNameFromCode(normalizedCode)
  if (!languageName) {
    return ''
  }

  const normalizedName = languageName.trim().toLowerCase()
  if (!normalizedName || normalizedName === normalizedCode.toLowerCase()) {
    return ''
  }

  return languageName.charAt(0).toUpperCase() + languageName.slice(1)
}

async function copyTextToClipboard(text) {
  if (!text) return false

  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text)
    return true
  }

  const textarea = document.createElement('textarea')
  textarea.value = text
  textarea.style.position = 'fixed'
  textarea.style.opacity = '0'
  textarea.style.pointerEvents = 'none'
  document.body.appendChild(textarea)
  textarea.select()

  const success = document.execCommand?.('copy')
  document.body.removeChild(textarea)
  return !!success
}

export function usePdfWindowsHost(options = {}) {
  const tracker = useResourceTracker('pdf-windows-host')
  const pdfFingerprintSource = options.pdfFingerprint ?? ref('')
  const pdfSourceLanguageRef = options.pdfSourceLanguage ?? ref(AUTO_DETECT_VALUE)
  const pdfTargetLanguageRef = options.pdfTargetLanguage ?? ref(AUTO_DETECT_VALUE)

  const hostRef = ref(null)
  const toolbarRef = ref(null)
  const selectionIconRef = ref(null)
  const isVisible = ref(false)
  const selectedText = ref('')
  const selectionPosition = ref(null)
  const translatedText = ref('')
  const translationError = ref('')
  const translationCanRetry = ref(false)
  const isTranslating = ref(false)
  const isCopying = ref(false)
  const selectedProvider = ref('')
  const isProviderReady = ref(false)
  const showOriginal = ref(false)
  const detectedSourceLanguage = ref('')
  const effectiveSourceLanguage = ref(AUTO_DETECT_VALUE)
  const sourceLanguageOverride = ref(null)
  const targetLanguageOverride = ref(null)
  const isIconVisible = ref(false)
  const isIconTransitionPending = ref(false)
  const translationMode = ref(TranslationMode.Selection)
  const translationTargetLanguage = ref(AUTO_DETECT_VALUE)
  const selectionSessionId = ref(0)
  const hostStyle = ref({})
  const pinnedLoadingMinHeight = ref(0)
  const viewportTick = ref(0)
  const isInternalHostInteraction = ref(false)

  const WINDOW_PHASE = Object.freeze({ LOADING: 'loading', READY: 'ready' })
  const windowPhase = ref(WINDOW_PHASE.LOADING)
  const loadingWindowStyle = computed(() => {
    const pos = selectionPosition.value
    if (!pos) return { display: 'none' }

    return {
      position: 'fixed',
      left: `${pos.x}px`,
      top: `${pos.y}px`,
      zIndex: PDF_WINDOW_LAYOUT.Z_INDEX
    }
  })

  const placement = usePdfWindowPlacement()
  const docking = usePdfWindowDocking({
    initialPinned: false,
    initialDockMode: 'none',
    initialDockedWidth: 420
  })

  let cleanupRegistered = false
  let activeRequestSessionId = 0
  let activeMessageId = null
  let listenerId = 0
  let internalHostInteractionResetTimerId = null

  const hasTranslatedResult = computed(() => !!translatedText.value)
  const hasError = computed(() => !!translationError.value)
  const speakableText = computed(() => (
    showOriginal.value
      ? selectedText.value
      : translatedText.value || selectedText.value
  ))
  const hasSpeakableText = computed(() => !!speakableText.value?.trim())
  const isDictionaryResult = computed(() => (
    translationMode.value === TranslationMode.Dictionary_Translation
    || translationMode.value === TranslationMode.LEGACY_DICTIONARY
  ))
  const detectedLanguageName = computed(() => {
    return resolveLanguageDisplayName(detectedSourceLanguage.value)
  })
  const targetLanguageName = computed(() => {
    return resolveLanguageDisplayName(translationTargetLanguage.value)
  })
  const requestedSourceLanguage = computed(() => sourceLanguageOverride.value ?? unref(pdfSourceLanguageRef) ?? AUTO_DETECT_VALUE)
  const requestedTargetLanguage = computed(() => targetLanguageOverride.value ?? unref(pdfTargetLanguageRef) ?? AUTO_DETECT_VALUE)
  const iconStyle = computed(() => (
    isIconVisible.value
      ? (viewportTick.value, buildPdfSelectionIconStyle(selectionPosition.value, getViewportSize()))
      : {}
  ))
  const translatedDisplayMetadata = computed(() => (
    hasTranslatedResult.value
      ? { mode: translationMode.value, targetLanguage: translationTargetLanguage.value }
      : null
  ))

  function resolvePdfFingerprint() {
    const fingerprint = unref(pdfFingerprintSource)
    return typeof fingerprint === 'string' ? fingerprint.trim() : ''
  }

  async function hydrateSelectedProvider() {
    const provider = await getEffectiveProviderAsync(TranslationMode.Selection)

    if (!selectedProvider.value && provider) {
      selectedProvider.value = provider
    }

    isProviderReady.value = true
    return selectedProvider.value || provider
  }

  function refreshHostStyle() {
    if (!isVisible.value) {
      hostStyle.value = {}
      return
    }

    placement.measureHostSize(hostRef.value)
    const nextStyle = placement.buildCurrentStyle({
      dockMode: docking.dockMode.value,
      dockedWidth: docking.dockedWidth.value
    })
    if (pinnedLoadingMinHeight.value > 0) {
      nextStyle.minHeight = `${pinnedLoadingMinHeight.value}px`
    }
    hostStyle.value = nextStyle
  }

  async function scheduleHostStyleRefresh() {
    await nextTick()
    refreshHostStyle()
  }

  function hideIconStage() {
    isIconVisible.value = false
  }

  function clearIconTransitionPending() {
    isIconTransitionPending.value = false
  }

  function clearInternalHostInteraction() {
    if (internalHostInteractionResetTimerId !== null) {
      tracker.clearTimer(internalHostInteractionResetTimerId)
      internalHostInteractionResetTimerId = null
    }

    isInternalHostInteraction.value = false
  }

  function markInternalHostInteraction() {
    if (internalHostInteractionResetTimerId !== null) {
      tracker.clearTimer(internalHostInteractionResetTimerId)
      internalHostInteractionResetTimerId = null
    }

    isInternalHostInteraction.value = true
  }

  function markDropdownInteraction() {
    markInternalHostInteraction()
    scheduleInternalHostInteractionClear()
  }

  function scheduleInternalHostInteractionClear() {
    if (!isInternalHostInteraction.value) {
      return
    }

    if (internalHostInteractionResetTimerId !== null) {
      tracker.clearTimer(internalHostInteractionResetTimerId)
    }

    internalHostInteractionResetTimerId = tracker.trackTimeout(() => {
      isInternalHostInteraction.value = false
      internalHostInteractionResetTimerId = null
    }, 0)
  }

  function handleIconPointerDown() {
    if (!isIconVisible.value) {
      return
    }

    isIconTransitionPending.value = true
  }

  function stopSelectionIconTTS() {
    return selectionIconRef.value?.stopSelectionTTS?.()
  }

  function stopWindowTTS() {
    return toolbarRef.value?.stopTTS?.()
  }

  function capturePinnedHostHeight() {
    if (!isVisible.value || !docking.isPinned.value) return

    const height = Math.round(hostRef.value?.getBoundingClientRect?.().height || 0)
    if (height <= 0) return

    pinnedLoadingMinHeight.value = height
  }

  function clearPinnedLoadingMinHeight() {
    if (pinnedLoadingMinHeight.value <= 0) return

    pinnedLoadingMinHeight.value = 0
    if (isVisible.value) {
      void scheduleHostStyleRefresh()
    }
  }

  function clearWindowContent() {
    translatedText.value = ''
    translationError.value = ''
    translationCanRetry.value = false
    detectedSourceLanguage.value = ''
    effectiveSourceLanguage.value = AUTO_DETECT_VALUE
    isTranslating.value = false
    isCopying.value = false
    showOriginal.value = false
    translationMode.value = TranslationMode.Selection
    translationTargetLanguage.value = AUTO_DETECT_VALUE
    activeRequestSessionId = 0
  }

  function hideWindowStage({ stopTTS = true } = {}) {
    if (stopTTS) {
      void stopWindowTTS()
    }
    isVisible.value = false
    clearPinnedLoadingMinHeight()
    clearWindowContent()
    hostStyle.value = {}
  }

  function resetVisibleState() {
    selectedText.value = ''
    selectionPosition.value = null
    hideIconStage()
    hideWindowStage()
    clearIconTransitionPending()
    clearInternalHostInteraction()
  }

  function cancelActiveTranslationRequest(reason) {
    clearPinnedLoadingMinHeight()
    const messageId = activeMessageId
    activeMessageId = null
    if (!messageId) return

    const cancelMessage = MessageFormat.create(
      MessageActions.CANCEL_TRANSLATION,
      { messageId, reason },
      MessageContexts.PDF_TRANSLATION
    )
    void sendRegularMessage(cancelMessage, { silent: true }).catch(() => {})
  }

  function toggleShowOriginal() {
    showOriginal.value = !showOriginal.value
  }

  async function handleProviderChange(nextProvider) {
    const normalizedProvider = typeof nextProvider === 'string' ? nextProvider.trim() : ''
    if (!normalizedProvider || normalizedProvider === selectedProvider.value) {
      return
    }

    cancelActiveTranslationRequest('provider-changed')
    markDropdownInteraction()
    selectedProvider.value = normalizedProvider
    selectionSessionId.value += 1
    activeRequestSessionId = 0
    translatedText.value = ''
    translationError.value = ''
    translationCanRetry.value = false
    detectedSourceLanguage.value = ''
    effectiveSourceLanguage.value = requestedSourceLanguage.value
    isTranslating.value = false
    translationMode.value = TranslationMode.Selection
    translationTargetLanguage.value = requestedTargetLanguage.value

    if (isVisible.value && selectedText.value) {
      await translateSelection()
    }
  }

  async function handleLanguagePairSubmit(pair) {
    const sourceLanguage = typeof pair?.sourceLanguage === 'string' ? pair.sourceLanguage : ''
    const targetLanguage = typeof pair?.targetLanguage === 'string' ? pair.targetLanguage : ''
    if (!sourceLanguage || !targetLanguage || !selectedText.value) return false

    cancelActiveTranslationRequest('language-pair-changed')
    selectionSessionId.value += 1
    activeRequestSessionId = 0
    isTranslating.value = false
    sourceLanguageOverride.value = sourceLanguage
    targetLanguageOverride.value = targetLanguage
    return translateSelection()
  }

  function shouldTranslateDirectlyOnSelection() {
    return isVisible.value && (docking.isDocked.value || docking.isPinned.value)
  }

  function showIconForSelection(position) {
    hideWindowStage({ stopTTS: false })
    isIconVisible.value = true
    placement.setSelectionPosition(position, { followSelection: true })
  }

  async function showWindowForSelection(position, {
    translateImmediately = false,
    anchorToSelection = false,
    preservePinnedHeight = false
  } = {}) {
    const wasAlreadyVisible = isVisible.value
    hideIconStage()
    if (preservePinnedHeight && wasAlreadyVisible && docking.isPinned.value) {
      capturePinnedHostHeight()
      refreshHostStyle()
    }
    clearWindowContent()
    isVisible.value = true

    // Existing windows (docked/pinned re-translation, provider change, etc.)
    // stay open and update in-place instead of returning to the loading presentation.
    if (!wasAlreadyVisible) {
      windowPhase.value = WINDOW_PHASE.LOADING
    } else {
      windowPhase.value = WINDOW_PHASE.READY
    }

    if (anchorToSelection) {
      placement.resetManualPosition()
    }
    placement.setSelectionPosition(position, {
      followSelection: !placement.manualPosition.value
    })
    await scheduleHostStyleRefresh()

    if (translateImmediately) {
      try {
        await translateSelection()
      } finally {
        windowPhase.value = WINDOW_PHASE.READY
      }
    }
  }

  async function openWindowFromIcon() {
    if (!isIconVisible.value || !selectedText.value) {
      return false
    }

    isIconTransitionPending.value = true

    try {
      await showWindowForSelection(selectionPosition.value, {
        translateImmediately: true,
        anchorToSelection: true
      })
      return true
    } finally {
      clearIconTransitionPending()
    }
  }

  async function openTranslation({ text, position } = {}) {
    const normalizedText = typeof text === 'string' ? text.trim() : ''
    const positionValues = [position?.x, position?.y, position?.width, position?.height]
    if (!normalizedText || !positionValues.every(Number.isFinite)) return false

    cancelActiveTranslationRequest('selection-replaced')
    selectionSessionId.value += 1
    activeRequestSessionId = 0
    void stopSelectionIconTTS()
    void stopWindowTTS()
    selectedText.value = normalizedText
    sourceLanguageOverride.value = null
    targetLanguageOverride.value = null
    selectionPosition.value = position
    hideIconStage()

    await showWindowForSelection(position, {
      translateImmediately: true,
      anchorToSelection: true
    })
    return true
  }

  async function persistGlobalPreferences() {
    const fingerprint = resolvePdfFingerprint()
    await savePdfWindowLayout({
      pdfFingerprint: fingerprint,
      isPinned: docking.isPinned.value,
      dockMode: docking.dockMode.value,
      dockedWidth: docking.dockedWidth.value
    })
  }

  async function persistCurrentPosition() {
    if (docking.dockMode.value !== 'none') {
      return
    }

    const fingerprint = resolvePdfFingerprint()
    await savePdfWindowPosition(fingerprint, placement.position.value)
  }

  async function hydrateLayoutState() {
    const fingerprint = resolvePdfFingerprint()
    const layout = await loadPdfWindowLayout(fingerprint)

    docking.setPinned(layout.isPinned)
    docking.setDockMode(layout.dockMode)
    docking.setDockedWidth(layout.dockedWidth)

    placement.setFloatingPosition(layout.position, { markManual: false })
    if (layout.hasDocumentPosition || !fingerprint) {
      placement.markManualPosition()
    } else {
      placement.resetManualPosition()
    }

    await scheduleHostStyleRefresh()
  }

  function dismissHost() {
    cancelActiveTranslationRequest('window-dismissed')
    selectionSessionId.value += 1
    activeRequestSessionId = 0
    void stopSelectionIconTTS()

    if (isVisible.value && docking.dockMode.value === 'none') {
      void persistCurrentPosition()
    }

    resetVisibleState()
  }

  function isPdfSelectionEvent(detail) {
    return isPdfSelectionContext(detail?.context)
  }

  async function handlePinToggle() {
    docking.togglePin()
    placement.markManualPosition()
    await persistGlobalPreferences()
    await scheduleHostStyleRefresh()
  }

  async function handleDockResize(event) {
    const started = docking.startResize(event, {
      onResize: () => {
        void scheduleHostStyleRefresh()
      },
      onResizeEnd: async () => {
        await persistGlobalPreferences()
        await scheduleHostStyleRefresh()
      }
    })

    if (started) {
      placement.markManualPosition()
    }

    return started
  }

  function handleSelectionChange(detail) {
    if (!isPdfSelectionEvent(detail)) {
      return
    }

    const text = typeof detail?.text === 'string' ? detail.text.trim() : ''
    const position = detail?.position || null

    if (!text || !position) {
      if (isVisible.value && docking.isPinned.value) {
        return
      }

      dismissHost()
      return
    }

    cancelActiveTranslationRequest('selection-replaced')
    selectionSessionId.value += 1
    activeRequestSessionId = 0
    void stopSelectionIconTTS()
    void stopWindowTTS()

    selectedText.value = text
    sourceLanguageOverride.value = null
    targetLanguageOverride.value = null
    selectionPosition.value = position
    hideIconStage()

    if (shouldTranslateDirectlyOnSelection()) {
      void showWindowForSelection(position, {
        translateImmediately: true,
        preservePinnedHeight: true
      })
      return
    }

    showIconForSelection(position)
  }

  function handleSelectionClear(detail) {
    if (!isPdfSelectionContext(detail?.context)) {
      return
    }

    if (detail?.reason === 'window-blur') {
      return
    }

    if (isIconTransitionPending.value) {
      return
    }

    if (isInternalHostInteraction.value) {
      return
    }

    if (isVisible.value) {
      return
    }

    if (isIconVisible.value || selectedText.value) {
      dismissHost()
    }
  }

  function registerListener(target, event, handler, options) {
    const cleanup = () => {
      if (target?.removeEventListener) {
        target.removeEventListener(event, handler, options)
      }
    }

    if (target?.addEventListener) {
      target.addEventListener(event, handler, options)
    }

    tracker.trackResource(`pdf-windows-host:${event}:${listenerId += 1}`, cleanup)
  }

  function registerBusListener(event, handler) {
    const unsubscribe = pageEventBus.on(event, handler)
    tracker.trackResource(`pdf-windows-host:${event}:${listenerId += 1}`, () => {
      unsubscribe?.()
    })
  }

  async function translateSelection(text = selectedText.value) {
    const normalizedText = typeof text === 'string' ? text.trim() : ''
    if (!normalizedText || isTranslating.value) {
      return false
    }

    const requestSessionId = selectionSessionId.value
    const sourceLanguage = requestedSourceLanguage.value
    const targetLanguage = requestedTargetLanguage.value
    let resolvedTargetLanguage = AUTO_DETECT_VALUE
    let provider
    try {
      provider = selectedProvider.value ? selectedProvider.value : await getEffectiveProviderAsync(TranslationMode.Selection)
    } catch (error) {
      clearPinnedLoadingMinHeight()
      if (requestSessionId === selectionSessionId.value) {
        handlePdfContextError(error)
      }
      throw error
    }

    if (requestSessionId !== selectionSessionId.value) {
      return false
    }

    resolvedTargetLanguage = targetLanguage || AUTO_DETECT_VALUE

    if (!selectedProvider.value && provider) {
      selectedProvider.value = provider
    }

    activeRequestSessionId = requestSessionId

    isTranslating.value = true
    translationError.value = ''
    translationCanRetry.value = false
    translatedText.value = ''
    detectedSourceLanguage.value = ''
    effectiveSourceLanguage.value = sourceLanguage || AUTO_DETECT_VALUE
    translationTargetLanguage.value = resolvedTargetLanguage
    translationMode.value = TranslationMode.Selection

    let requestMessageId = null
    try {
      const requestMessage = MessageFormat.create(
        MessageActions.TRANSLATE,
        {
          text: normalizedText,
          provider,
          sourceLanguage: sourceLanguage || AUTO_DETECT_VALUE,
          targetLanguage,
          // PDF selection uses the standard selection route, but provider resolution stays PDF-specific.
          mode: TranslationMode.Selection,
          isExplicitProvider: true
        },
        MessageContexts.PDF_TRANSLATION
      )
      requestMessageId = requestMessage.messageId
      activeMessageId = requestMessageId
      const response = await sendRegularMessage(requestMessage)

      if (requestSessionId !== selectionSessionId.value || activeRequestSessionId !== requestSessionId) {
        return false
      }

      if (response?.success && typeof response.translatedText === 'string') {
        translatedText.value = response.translatedText
        translationError.value = ''
        detectedSourceLanguage.value = normalizeDetectedSourceLanguage(
          response?.detectedSourceLanguage ?? response?.sourceLanguage
        )
        effectiveSourceLanguage.value = normalizeDetectedSourceLanguage(
          response?.sourceLanguage ?? response?.detectedSourceLanguage
        ) || (sourceLanguage !== AUTO_DETECT_VALUE ? sourceLanguage : AUTO_DETECT_VALUE)
        translationTargetLanguage.value = response?.targetLanguage || resolvedTargetLanguage
        translationMode.value = response?.mode || response?.translationMode || TranslationMode.Selection
        isProviderReady.value = true
        return true
      }

      const responseError = response?.errorDetails || response?.error || response?.message || 'Translation failed'
      const presentation = await getPdfWindowsHostTranslationPresentation(responseError)
      if (requestSessionId !== selectionSessionId.value || activeRequestSessionId !== requestSessionId) {
        return false
      }
      handlePdfContextError(responseError)
      translationError.value = presentation?.message || ''
      translationCanRetry.value = presentation?.canRetry === true
      translatedText.value = ''
      detectedSourceLanguage.value = ''
      effectiveSourceLanguage.value = sourceLanguage || AUTO_DETECT_VALUE
      translationTargetLanguage.value = resolvedTargetLanguage
      translationMode.value = TranslationMode.Selection
      return false
    } catch (error) {
      if (requestSessionId !== selectionSessionId.value || activeRequestSessionId !== requestSessionId) {
        return false
      }

      handlePdfContextError(error)
      logger.error('PDF selection translation failed:', error)
      if (isTranslationDomainError(error)) {
        const presentation = await getPdfWindowsHostTranslationPresentation(error)
        if (requestSessionId !== selectionSessionId.value || activeRequestSessionId !== requestSessionId) {
          return false
        }
        translationError.value = presentation?.message || ''
        translationCanRetry.value = presentation?.canRetry === true
      } else {
        translationError.value = error?.message || 'Translation failed'
        translationCanRetry.value = false
      }
      translatedText.value = ''
      detectedSourceLanguage.value = ''
      effectiveSourceLanguage.value = sourceLanguage || AUTO_DETECT_VALUE
      translationTargetLanguage.value = resolvedTargetLanguage
      translationMode.value = TranslationMode.Selection
      return false
    } finally {
      if (activeRequestSessionId === requestSessionId) {
        isTranslating.value = false
        activeRequestSessionId = 0
        clearPinnedLoadingMinHeight()
      }
      if (activeMessageId === requestMessageId) {
        activeMessageId = null
      }
    }
  }

  function normalizeDetectedSourceLanguage(code) {
    if (typeof code !== 'string') {
      return ''
    }

    const normalizedCode = code.trim()
    if (!normalizedCode || normalizedCode.toLowerCase() === AUTO_DETECT_VALUE) {
      return ''
    }

    const languageName = getLanguageNameFromCode(normalizedCode)
    if (!languageName || languageName.toLowerCase() === AUTO_DETECT_VALUE) {
      return ''
    }

    if (languageName.trim().toLowerCase() === normalizedCode.toLowerCase()) {
      return ''
    }

    return normalizedCode
  }

  async function retryTranslation() {
    return translateSelection()
  }

  async function copyTranslation() {
    if (!translatedText.value || isCopying.value) {
      return false
    }

    isCopying.value = true

    try {
      const textToCopy = isDictionaryResult.value
        ? SimpleMarkdown.getCleanTranslation(translatedText.value, ExtractionStrategy.CLEAN_DICT)
        : SimpleMarkdown.getCleanTranslation(translatedText.value, ExtractionStrategy.FULL_TEXT)
      return await copyTextToClipboard(textToCopy)
    } catch (error) {
      logger.error('Failed to copy translated PDF text:', error)
      return false
    } finally {
      isCopying.value = false
    }
  }

  function handleEscapeKey(event) {
    if (event.key === 'Escape' && (isVisible.value || isIconVisible.value)) {
      if (toolbarRef.value?.isLanguagePopoverOpen?.()) {
        event.preventDefault()
        event.stopImmediatePropagation()
        void toolbarRef.value.closeLanguagePopover()
        return
      }
      dismissHost()
    }
  }

  function handleDocumentPointerDown(event) {
    if (!isVisible.value && !isIconVisible.value) {
      return
    }

    if (!isPrimaryPointerDismissEvent(event)) {
      return
    }

    if (isVisible.value && docking.isPinned.value) {
      return
    }

    const root = hostRef.value
    const path = typeof event?.composedPath === 'function' ? event.composedPath() : []
    const isInsideIcon = path.some((node) => (
      node instanceof HTMLElement && node.matches('[data-translate-ui="true"]')
    ))
    const isProviderDropdownInteraction = path.some((node) => {
      if (!(node instanceof HTMLElement)) {
        return false
      }

      return node.classList.contains('ti-provider-dropdown-menu')
        || node.classList.contains('ti-provider-dropdown-list')
        || node.classList.contains('ti-dropdown-item')
        || node.classList.contains('ti-set-default-btn')
    })

    if ((root && root.contains(event.target)) || isInsideIcon || isProviderDropdownInteraction) {
      if (isProviderDropdownInteraction) {
        markDropdownInteraction()
      }

      return
    }

    if (isVisible.value || isIconVisible.value) {
      dismissHost()
    }
  }

  function handleViewportChange() {
    if (isIconVisible.value) {
      viewportTick.value += 1
    }

    if (isVisible.value) {
      placement.ensurePositionWithinViewport()
      void scheduleHostStyleRefresh()
    }
  }

  function handleHostPointerDown() {
    if (!isVisible.value) {
      return
    }

    markInternalHostInteraction()
  }

  function handleHostPointerUp() {
    scheduleInternalHostInteractionClear()
  }

  function handleHostPointerCancel() {
    clearInternalHostInteraction()
  }

  const iconHostRef = ref(null)

  const drag = usePdfWindowDrag({
    tracker,
    hostRef,
    position: placement.position,
    hostSize: placement.hostSize,
    dockMode: docking.dockMode,
    manualPosition: placement.manualPosition,
    onDockModeChange: async (mode) => {
      docking.setDockMode(mode)
      placement.markManualPosition()
      await persistGlobalPreferences()
      await scheduleHostStyleRefresh()
    },
    onPositionChange: () => {
      void scheduleHostStyleRefresh()
    },
    onPersistPosition: async (nextPosition) => {
      placement.setFloatingPosition(nextPosition, { markManual: true })
      await persistCurrentPosition()
    },
    onDragStart: () => {
      placement.markManualPosition()
    },
    onDragEnd: () => {
      void scheduleHostStyleRefresh()
    }
  })

  watch(
    () => resolvePdfFingerprint(),
    async (newFingerprint, oldFingerprint) => {
      if (newFingerprint === oldFingerprint) {
        return
      }

      dismissHost()
      await hydrateLayoutState()
      await hydrateSelectedProvider()
    },
    { immediate: true }
  )

  watch(
    [
      isVisible,
      selectionPosition,
      translatedText,
      translationError,
      () => docking.isPinned.value,
      () => docking.dockMode.value,
      () => docking.dockedWidth.value,
      () => placement.manualPosition.value
    ],
    () => {
      void scheduleHostStyleRefresh()
    },
    { deep: true }
  )

  onMounted(() => {
    if (cleanupRegistered) {
      return
    }

    cleanupRegistered = true
    registerBusListener(SELECTION_EVENTS.GLOBAL_SELECTION_CHANGE, handleSelectionChange)
    registerBusListener(SELECTION_EVENTS.GLOBAL_SELECTION_CLEAR, handleSelectionClear)
    registerListener(document, 'keydown', handleEscapeKey, { capture: true })
    registerListener(document, 'pointerdown', handleDocumentPointerDown, { capture: true })
    registerListener(window, 'scroll', handleViewportChange, { capture: true })
    registerListener(window, 'resize', handleViewportChange)
  })

  onUnmounted(() => {
    cancelActiveTranslationRequest('host-unmounted')
    void stopWindowTTS()
    void stopSelectionIconTTS()
  })

  return {
    iconHostRef,
    toolbarRef,
    selectionIconRef,
    isIconVisible,
    iconStyle,
    hostRef,
    hostStyle,
    isVisible,
    selectedText,
    selectedProvider,
    isProviderReady,
    showOriginal,
    detectedSourceLanguage,
    detectedLanguageName,
    targetLanguageName,
    requestedSourceLanguage,
    requestedTargetLanguage,
    selectionSessionId,
    effectiveSourceLanguage,
    translatedText,
    translationError,
    translationCanRetry,
    isTranslating,
    isCopying,
    hasTranslatedResult,
    hasError,
    speakableText,
    hasSpeakableText,
    isDictionaryResult,
    translationTargetLanguage,
    translatedDisplayMetadata,
    isPinned: docking.isPinned,
    dockMode: docking.dockMode,
    dockedWidth: docking.dockedWidth,
    windowPhase,
    loadingWindowStyle,
    isDocked: docking.isDocked,
    isResizing: docking.isResizing,
    isDragging: drag.isDragging,
    translateSelection,
    retryTranslation,
    copyTranslation,
    dismissHost,
    openTranslation,
    openWindowFromIcon,
    handleIconPointerDown,
    handleHostPointerDown,
    handleHostPointerUp,
    handleHostPointerCancel,
    toggleShowOriginal,
    handleProviderChange,
    handleLanguagePairSubmit,
    handlePinToggle,
    handleDockResize,
    startDrag: drag.startDrag,
    refreshHostStyle,
    scheduleHostStyleRefresh
  }
}
