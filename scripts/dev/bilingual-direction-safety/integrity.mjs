export function validateReport(report, browser, { dataset, inputs, fingerprints, policies }) {
  if (report.dataset?.version !== '1.0.0' || report.dataset.total !== dataset.length
      || report.browser?.name !== browser
      || !report.browser?.actualExtensionContext || report.browser.nativeDetectionApi !== 'browser.i18n.detectLanguage') {
    throw new Error(`${browser}: invalid extension-context report`);
  }
  if (JSON.stringify(report.fingerprints) !== JSON.stringify(fingerprints)
      || JSON.stringify(report.policies) !== JSON.stringify(policies)) throw new Error(`${browser}: fingerprint/config mismatch`);
  if (report.rows?.length !== dataset.length) throw new Error(`${browser}: row count mismatch`);
  const names = ['baseline', 'target-script-0.75', 'recovery-no-foreign-spans'];
  for (const [index, row] of report.rows.entries()) {
    if (!row || row.input?.text !== inputs[index].text || row.input?.requestedTarget !== inputs[index].requestedTarget
        || JSON.stringify(row.input) !== JSON.stringify(inputs[index])) {
      throw new Error(`${browser}: input or policy mismatch at row ${index}`);
    }
    for (const id of names) {
      const outcome = row.decisions?.[id]?.decision;
      if (outcome !== 'FORWARD' && outcome !== 'REVERSE') {
        throw new Error(`${browser}: missing or malformed ${id} decision at row ${index}`);
      }
    }
    if (row.baselineDecision !== row.decisions.baseline.decision) {
      throw new Error(`${browser}: baseline decision mismatch at row ${index}`);
    }
  }
  return report.rows;
}
