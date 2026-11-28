const REQUEST = 'translate-it:select-element-benchmark:metadata-request';
const COMMAND = 'translate-it:select-element-benchmark:command';
const RESPONSE = 'translate-it:select-element-benchmark:command-response';
const ROOT = 'data-translate-it-live-benchmark-root';
const TRIAL = 'data-translate-it-live-benchmark-trial';

export function installLiveBenchmarkMetadataBridge(targetDocument = document, loadProbe = () => import('./liveBenchmarkProbe.js')) {
  if (!import.meta.env.DEV || !['localhost', '127.0.0.1', '::1', '[::1]'].includes(targetDocument.location.hostname)) return;
  targetDocument.dispatchEvent(new targetDocument.defaultView.CustomEvent('translate-it:select-element-benchmark:extension-ready'));
  targetDocument.addEventListener(COMMAND, async (event) => {
    let command;
    try { command = JSON.parse(event.detail); } catch { return; }
    const markedRoot = [...targetDocument.querySelectorAll(`[${ROOT}="true"]`)]
      .find((root) => root.getAttribute(TRIAL) === command?.trialId && root.isConnected);
    if (!['ACTIVATE_SELECT_ELEMENT_MODE', 'DEACTIVATE_SELECT_ELEMENT_MODE'].includes(command?.action)
      || typeof command.requestId !== 'string' || command.requestId.length > 120
      || typeof command.trialId !== 'string'
      || !markedRoot) return;
    const isCurrentRoot = () => markedRoot.isConnected
      && markedRoot.getAttribute(ROOT) === 'true'
      && markedRoot.getAttribute(TRIAL) === command.trialId
      && [...targetDocument.querySelectorAll(`[${ROOT}="true"]`)].includes(markedRoot);
    const reply = (response) => targetDocument.dispatchEvent(new targetDocument.defaultView.CustomEvent(RESPONSE, {
      detail: JSON.stringify({
        requestId: command.requestId,
        action: command.action,
        success: response?.success === true,
        activated: command.action === 'ACTIVATE_SELECT_ELEMENT_MODE' && response?.activated === true,
        cleanupCompleted: command.action === 'DEACTIVATE_SELECT_ELEMENT_MODE'
          && response?.success === true
          && response?.active === false
          && response?.cleanupCompleted !== false,
      }),
    }));
    try {
      const [{ sendMessage }, { MessageActions }] = await Promise.all([
        import('@/shared/messaging/core/UnifiedMessaging.js'),
        import('@/shared/messaging/core/MessageActions.js'),
      ]);
      if (!isCurrentRoot()) return;
      const response = await sendMessage({ action: MessageActions[command.action] });
      reply(response);
    } catch { reply({ success: false }); }
  });
  targetDocument.addEventListener(REQUEST, (event) => {
    loadProbe().then(({ captureBenchmarkMetadata }) => captureBenchmarkMetadata(event)).catch(() => {});
  });
}
