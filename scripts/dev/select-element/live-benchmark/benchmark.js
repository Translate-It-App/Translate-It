(() => {
  "use strict";
  const KEY = "translate-it-select-element-live-benchmark-v2";
  const fixture = document.getElementById("fixture");
  const counts = {
    Small: { logicalParentCount: 8, textNodeCount: 8 },
    Medium: { logicalParentCount: 50, textNodeCount: 50 },
    Large: { logicalParentCount: 300, textNodeCount: 300 },
    "Mixed HTML": { logicalParentCount: 25, textNodeCount: 50 },
  };
  let records = load();
  let active = null;
  let pendingMetadata = null;
  let unresolvedTrialId = null;
  let retryNeedsFreshFixture = false;
  let automation = null;
  let automationRequest = 0;
  const automatic = () => Boolean(automation?.currentTrialId === active?.trialId);
  const AUTOMATION_TIMEOUT_MS = 330000;
  function clearAutomationTimers() {
    if (!automation) return;
    clearTimeout(automation.timeout);
    clearTimeout(automation.selectionTimeout);
    automation.timeout = null;
    automation.selectionTimeout = null;
  }
  function setAutomationTimer(field, delay, phase, trialId, callback) {
    clearTimeout(automation[field]);
    const generation = automation.generation;
    automation[field] = setTimeout(() => {
      if (!automation || automation.generation !== generation || automation.phase !== phase
        || automation.currentTrialId !== trialId || active?.trialId !== trialId) return;
      callback();
    }, delay);
  }
  function stopAutomation(status, message) {
    if (!automation) return;
    automation.queue = [];
    clearAutomationTimers();
    document.getElementById("trial-state").textContent = message;
    document.getElementById("automation-progress").textContent = "Automation stopped; lifecycle unresolved";
    if (active && !active.start) finish(status);
    automation = null;
    updateAutomationButtons();
  }
  function requestAutomatedCleanup(status, trialId = active?.trialId, haltQueue = false) {
    if (!automation || !trialId) return;
    if (haltQueue) {
      automation.queue = [];
      automation.stopReason = status === "cancelled" ? "cancelled" : "stopped";
    }
    clearAutomationTimers();
    automation.phase = "cleanup";
    automation.finalStatus = status;
    automation.requestId = `${++automationRequest}-${trialId}-cleanup`;
    automation.generation++;
    setAutomationTimer("timeout", AUTOMATION_TIMEOUT_MS, "cleanup", trialId, () => {
      unresolvedTrialId = trialId;
      automation.queue = [];
      automation.generation++;
      automation.phase = "cleanup-unresolved";
      automation.finalStatus = "incomplete";
      clearAutomationTimers();
      if (active) finish("incomplete");
      document.getElementById("trial-state").textContent = "Cleanup timed out; lifecycle remains locked until extension reload";
      updateAutomationButtons();
    });
    document.dispatchEvent(new CustomEvent("translate-it:select-element-benchmark:command", {
      detail: JSON.stringify({ action: "DEACTIVATE_SELECT_ELEMENT_MODE", requestId: automation.requestId, trialId }),
    }));
  }
  function updateClearButton() {
    document.getElementById("clear").disabled = Boolean(active || pendingMetadata || unresolvedTrialId);
  }
  const METADATA_TIMEOUT_MS = 2500;
  const probeEvents = {
    accepted: "translate-it:select-element-benchmark:accepted-click",
    dispatch: "translate-it:select-element-benchmark:request-dispatch",
    terminal: "translate-it:select-element-benchmark:operation-terminal",
    metadata: "translate-it:select-element-benchmark:runtime-metadata",
    configured: "translate-it:select-element-benchmark:configured-metadata",
  };
  document.documentElement.setAttribute("data-translate-it-live-benchmark", "true");

  function buildFixture(name) {
    fixture.replaceChildren();
    const root = document.createElement("section");
    root.id = "fixture-root";
    root.dataset.target = "fixture";
    const parentCount = counts[name].logicalParentCount;
    for (let i = 1; i <= parentCount; i++) {
      const parent = document.createElement("p");
      if (name === "Mixed HTML") {
        parent.append(`Selectable Mixed HTML text unit ${i} `);
        const emphasis = document.createElement(i % 2 ? "strong" : "em");
        emphasis.textContent = `formatted ${i}.`;
        parent.append(emphasis);
      } else parent.textContent = `Selectable ${name} text unit ${i}.`;
      root.append(parent);
    }
    fixture.append(root);
  }
  function clean(record) {
    const n = (v) => Number.isFinite(v) && v >= 0 ? v : null;
    const iso = (v) => typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;
    return {
      label: record.label === "baseline" ? "baseline" : "candidate",
      trialType: ["warm-up", "warm", "cold"].includes(record.trialType) ? record.trialType : "unknown",
      fixture: Object.hasOwn(counts, record.fixture) ? record.fixture : null,
      logicalParentCount: Number.isSafeInteger(record.logicalParentCount) ? record.logicalParentCount : null,
      textNodeCount: Number.isSafeInteger(record.textNodeCount) ? record.textNodeCount : null,
      timestamp: iso(record.timestamp), endTimestamp: iso(record.endTimestamp),
      status: ["successful", "partial", "failed", "cancelled", "incomplete"].includes(record.status) ? record.status : "incomplete",
      timings: { selectionClickMs: n(record.timings?.selectionClickMs), clickToRequestDispatchMs: n(record.timings?.clickToRequestDispatchMs), clickToTerminalMs: n(record.timings?.clickToTerminalMs), firstMutationMs: n(record.timings?.firstMutationMs), lastMutationMs: n(record.timings?.lastMutationMs) },
      mutatedUnitCount: Number.isSafeInteger(record.mutatedUnitCount) ? record.mutatedUnitCount : null,
      terminalStatus: ["successful", "partial", "failed", "cancelled"].includes(record.terminalStatus) ? record.terminalStatus : null,
      executionMethod: record.executionMethod === "automated" || record.metadata?.executionMethod === "automated" ? "automated" : "manual",
      metadata: {
        executionMethod: record.executionMethod === "automated" || record.metadata?.executionMethod === "automated" ? "automated" : "manual",
        adapterResolved: {
          provider: safeText(record.metadata?.adapterResolved?.provider ?? record.metadata?.runtime?.provider),
          extractionMode: ["V2", "V3"].includes(String(record.metadata?.adapterResolved?.extractionMode ?? record.metadata?.runtime?.extractionMode).toUpperCase())
            ? String(record.metadata?.adapterResolved?.extractionMode ?? record.metadata?.runtime?.extractionMode).toUpperCase() : null,
          sourceLanguage: safeText(record.metadata?.adapterResolved?.sourceLanguage ?? record.metadata?.runtime?.sourceLanguage),
          targetLanguage: safeText(record.metadata?.adapterResolved?.targetLanguage ?? record.metadata?.runtime?.targetLanguage),
        },
        providerConfirmed: { status: "not-observed", provider: null, model: null },
        configured: {
          provider: safeText(record.metadata?.configured?.provider),
          model: safeModel(record.metadata?.configured?.model),
          optimizationLevel: Number.isInteger(record.metadata?.configured?.optimizationLevel)
            && record.metadata.configured.optimizationLevel >= 1 && record.metadata.configured.optimizationLevel <= 5
            ? record.metadata.configured.optimizationLevel : null,
          sourceLanguage: safeText(record.metadata?.configured?.sourceLanguage),
          targetLanguage: safeText(record.metadata?.configured?.targetLanguage),
          aiContext: typeof record.metadata?.configured?.aiContext === "boolean" ? record.metadata.configured.aiContext : null,
          conversationHistory: typeof record.metadata?.configured?.conversationHistory === "boolean" ? record.metadata.configured.conversationHistory : null,
          translationFont: typeof record.metadata?.configured?.translationFont === "boolean" ? record.metadata.configured.translationFont : null,
          extensionVersion: safeText(record.metadata?.configured?.extensionVersion),
          capturePhase: ["before-measurement", "after-measurement"].includes(record.metadata?.configured?.capturePhase)
            ? record.metadata.configured.capturePhase : null,
        },
      },
    };
  }
  function safeText(value) { return typeof value === "string" && /^[\w .:/+-]{1,80}$/.test(value) ? value : null; }
  function safeModel(value) {
    const model = safeText(value);
    return model && !/(?:https?:\/\/|www\.|:\/\/|api[_ -]?key|token|secret|password|bearer|\bsk-(?:proj-)?[a-z0-9_-]{8,}\b|(?:^|[\s/])(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[/:?#]|$))/i.test(model) ? model : null;
  }
  function load() {
    try {
      const stored = JSON.parse(localStorage.getItem(KEY) || "[]");
      const normalized = Array.isArray(stored) ? stored.filter((r) => r && typeof r === "object").map(clean) : [];
      localStorage.setItem(KEY, JSON.stringify(normalized));
      return normalized;
    } catch { return []; }
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(records)); } catch { /* Storage may be disabled. */ } }
  function captureConfigured(record, phase, trialId = active?.trialId) {
    record.metadata.configured.capturePhase = phase;
    save();
    pendingMetadata = { trialId, phase, record };
    updateClearButton();
    const metadataGeneration = pendingMetadata.generation = (pendingMetadata.generation || 0) + 1;
    pendingMetadata.timeout = setTimeout(() => {
      if (!pendingMetadata || pendingMetadata.trialId !== trialId) return;
      if (pendingMetadata.generation !== metadataGeneration) return;
      if (phase === "before-measurement" && active) {
        active.record.status = "incomplete";
        active.record.endTimestamp = new Date().toISOString();
        const timedOutRecord = clean(active.record);
        records.push(timedOutRecord);
        pendingMetadata.record = timedOutRecord;
        active = null;
        save();
        render();
        ["fixture-choice", "trial-label", "trial-type"].forEach((id) => { document.getElementById(id).disabled = true; });
        if (automation?.currentTrialId === trialId) {
          automation.queue = [];
          automation.stopReason = "stopped";
          automation.phase = "awaiting-acceptance";
          updateAutomationButtons();
        }
      }
      document.getElementById("trial-state").textContent = "Metadata read timed out; waiting for it to settle. Reload the extension if it never does.";
    }, METADATA_TIMEOUT_MS);
    document.dispatchEvent(new CustomEvent("translate-it:select-element-benchmark:metadata-request", {
      detail: JSON.stringify({ trialId: pendingMetadata.trialId, capturePhase: phase }),
    }));
  }
  function serializeResults() {
    return JSON.stringify({ schemaVersion: 4, exportedAt: new Date().toISOString(), metadataOnly: true, trials: records.map(clean) }, null, 2);
  }
  function formatMs(value) { return Number.isFinite(value) ? `${value.toFixed(1)} ms` : "—"; }
  function render() {
    const output = document.getElementById("results");
    output.replaceChildren();
    const configurations = new Map();
    for (const record of records) {
      const comparableSettings = { ...record.metadata.configured };
      delete comparableSettings.extensionVersion;
      const key = JSON.stringify({
        runtimeProvider: record.metadata?.adapterResolved?.provider ?? null,
        runtimeSourceLanguage: record.metadata?.adapterResolved?.sourceLanguage ?? null,
        runtimeTargetLanguage: record.metadata?.adapterResolved?.targetLanguage ?? null,
        model: record.metadata?.configured?.model ?? null,
        extractionMode: record.metadata?.adapterResolved?.extractionMode ?? null,
        optimizationLevel: record.metadata?.configured?.optimizationLevel ?? null,
        configured: comparableSettings,
        trialType: record.trialType ?? "unknown",
        executionMethod: record.metadata?.executionMethod ?? record.executionMethod ?? "manual",
      });
      if (!configurations.has(key)) configurations.set(key, { key, records: [], record });
      configurations.get(key).records.push(record);
    }
    for (const configuration of configurations.values()) for (const name of Object.keys(counts)) {
      const section = document.createElement("section");
      const heading = document.createElement("div");
      heading.className = "fixture-heading";
      const fixtureName = document.createElement("strong");
      fixtureName.textContent = name;
      const meta = configuration.record.metadata;
      const model = meta.configured.model ?? "unknown model";
      const configuredProvider = meta.configured.provider ?? "unknown configured provider";
      const runtimeProvider = meta.adapterResolved.provider ?? "unknown runtime provider";
      const mode = meta.adapterResolved.extractionMode ?? "unknown mode";
      const level = meta.configured.optimizationLevel == null ? "unknown level" : `level ${meta.configured.optimizationLevel}`;
      const configuredSource = meta.configured.sourceLanguage ?? "unknown configured source";
      const configuredTarget = meta.configured.targetLanguage ?? "unknown configured target";
      const runtimeSource = meta.adapterResolved.sourceLanguage ?? "unknown runtime source";
      const runtimeTarget = meta.adapterResolved.targetLanguage ?? "unknown runtime target";
      const flags = `AI Context ${meta.configured.aiContext == null ? "unknown" : meta.configured.aiContext ? "on" : "off"} · History ${meta.configured.conversationHistory == null ? "unknown" : meta.configured.conversationHistory ? "on" : "off"} · Font ${meta.configured.translationFont == null ? "unknown" : meta.configured.translationFont ? "on" : "off"}`;
      const capturePhase = meta.configured.capturePhase ?? "unknown phase";
      const headingText = document.createElement("p");
      headingText.className = "configuration-heading";
      headingText.textContent = `${configuration.record.metadata.executionMethod} · ${configuredProvider} · ${runtimeProvider} · ${model} · ${mode} · ${level} · Config ${configuredSource} → ${configuredTarget} · Runtime ${runtimeSource} → ${runtimeTarget} · ${flags} · ${capturePhase} · ${configuration.record.trialType}`;
      section.append(headingText);
      heading.append(fixtureName);
      section.append(heading);
      for (const label of ["baseline", "candidate"]) {
        const record = [...configuration.records].reverse().find((item) => item.fixture === name && item.label === label);
        const row = document.createElement("div");
        row.className = `metric-row ${label}`;
        const title = document.createElement("strong");
        title.textContent = `${label}: ${record ? record.status : "no trial"}`;
        row.append(title);
        if (record) {
          const metrics = document.createElement("dl");
          metrics.className = "metric-values";
          const addMetric = (name, value) => {
            const term = document.createElement("dt");
            term.textContent = name;
            const detail = document.createElement("dd");
            detail.textContent = value;
            metrics.append(term, detail);
          };
          addMetric("Fixture units", `${record.logicalParentCount ?? "—"} parents / ${record.textNodeCount ?? "—"} text nodes`);
          addMetric("Processing", formatMs(record.timings.selectionClickMs));
          addMetric("Dispatch", formatMs(record.timings.clickToRequestDispatchMs));
          addMetric("Click to terminal", formatMs(record.timings.clickToTerminalMs));
          addMetric("First mutation", formatMs(record.timings.firstMutationMs));
          addMetric("Last mutation", formatMs(record.timings.lastMutationMs));
          addMetric("Changed parents", `${record.mutatedUnitCount ?? "—"}`);
          addMetric("Terminal status", record.terminalStatus ?? "—");
          row.append(metrics);
        } else {
          const empty = document.createElement("span");
          empty.textContent = "No trial recorded";
          row.append(empty);
        }
        section.append(row);
      }
      output.append(section);
    }
  }
  function finish(status) {
    if (!active) return;
    if (automation?.currentTrialId === active.trialId) clearAutomationTimers();
    active.record.status = status;
    active.record.endTimestamp = new Date().toISOString();
    records.push(clean(active.record));
    const completed = records.at(-1);
    if (pendingMetadata?.trialId === active.trialId && pendingMetadata.phase === "before-measurement") pendingMetadata.record = completed;
    const cold = active.record.trialType === "cold" && active.record.terminalStatus !== null;
    const trialId = active.trialId;
    save();
    active = null;
    updateClearButton();
    document.getElementById("trial-state").textContent = `Recorded ${status}`;
    document.getElementById("fixture-choice").disabled = cold || Boolean(pendingMetadata || unresolvedTrialId);
    document.getElementById("trial-label").disabled = cold || Boolean(pendingMetadata || unresolvedTrialId);
    document.getElementById("trial-type").disabled = cold || Boolean(pendingMetadata || unresolvedTrialId);
    document.getElementById("start-trial").disabled = cold || Boolean(pendingMetadata || unresolvedTrialId);
    render();
    if (cold) captureConfigured(completed, "after-measurement", trialId);
  }
  function nextAutomatedTrial() {
    if (!automation) return;
    const { queue } = automation;
    clearAutomationTimers();
    automation.currentTrialId = null;
    automation.generation++;
    if (!queue.length) {
      const reason = automation.stopReason;
      automation = null;
      document.getElementById("automation-progress").textContent = reason ? `Automation ${reason}` : "Automation complete";
      updateAutomationButtons();
      return;
    }
    automation.cleanupConfirmed = false;
    automation.finalStatus = null;
    automation.requestId = null;
    automation.phase = "activation";
    const next = queue.shift();
    automation.step = next;
    document.getElementById("fixture-choice").value = next.fixture;
    document.getElementById("trial-type").value = next.type;
    document.getElementById("trial-label").value = automation.label;
    retryNeedsFreshFixture = false;
    document.getElementById("automation-progress").textContent = `${next.fixture} · ${next.type} · ${next.iteration}`;
    document.getElementById("start-trial").disabled = false;
    document.getElementById("start-trial").click();
  }
  function updateAutomationButtons() {
    const blocked = Boolean(automation || active || pendingMetadata || unresolvedTrialId || retryNeedsFreshFixture);
    const cold = document.getElementById("trial-type").value === "cold";
    document.getElementById("run-trial").disabled = blocked || cold;
    document.getElementById("run-all").disabled = blocked || cold;
    document.getElementById("stop-automation").disabled = !automation;
  }
  function startAutomation(all) {
    if (automation || active || pendingMetadata || unresolvedTrialId || retryNeedsFreshFixture) return;
    const label = document.getElementById("trial-label").value;
    const fixtureName = document.getElementById("fixture-choice").value;
    const type = document.getElementById("trial-type").value;
    if (type === "cold") {
      document.getElementById("trial-state").textContent = "Automated trials support Warm-up and Warm only; run Cold trials manually.";
      return;
    }
    const queue = all
      ? Object.keys(counts).flatMap((fixture) => [
        { fixture, type: "warm-up", iteration: 1 },
        ...Array.from({ length: 5 }, (_, i) => ({ fixture, type: "warm", iteration: i + 1 })),
      ])
      : [{ fixture: fixtureName, type, iteration: 1 }];
    automation = { queue, label, currentTrialId: null, generation: 0 };
    updateAutomationButtons();
    nextAutomatedTrial();
  }
  document.addEventListener("translate-it:select-element-benchmark:command-response", (event) => {
    if (!automation || !active || !automatic()) return;
    let response; try { response = JSON.parse(event.detail); } catch { return; }
    if (response.requestId !== automation.requestId) return;
    if (!["activation", "cleanup"].includes(automation.phase)) return;
    if ((automation.phase === "activation" && response.action !== "ACTIVATE_SELECT_ELEMENT_MODE")
      || (automation.phase === "cleanup" && response.action !== "DEACTIVATE_SELECT_ELEMENT_MODE")) return;
    clearAutomationTimers();
    if (automation.phase === "cleanup" && (response.action !== "DEACTIVATE_SELECT_ELEMENT_MODE" || response.cleanupCompleted !== true || response.success !== true)) {
      const trialId = active.trialId;
      unresolvedTrialId = trialId;
      automation.queue = [];
      automation.generation++;
      automation.phase = "cleanup-unresolved";
      automation.finalStatus = "incomplete";
      finish("incomplete");
      updateAutomationButtons();
      updateClearButton();
      document.getElementById("trial-state").textContent = "Cleanup unresolved; lifecycle remains locked";
      return;
    }
    if (automation.phase === "cleanup") {
      if (response.action !== "DEACTIVATE_SELECT_ELEMENT_MODE" || !response.cleanupCompleted) {
        stopAutomation("incomplete", "Cleanup unresolved; automation stopped");
        finish("incomplete");
        return;
      }
      automation.cleanupConfirmed = true;
      if (active.accepted && active.record.terminalStatus === null) {
        automation.phase = "awaiting-terminal";
        return;
      }
      completeAutomatedTrial();
      return;
    }
    if (response.action !== "ACTIVATE_SELECT_ELEMENT_MODE") return;
    if (response.success !== true || response.activated !== true) {
      document.getElementById("trial-state").textContent = "Activation not confirmed; requesting cleanup";
      document.getElementById("automation-progress").textContent = "Automation failed";
      requestAutomatedCleanup("incomplete", active.trialId, true);
      return;
    }
    clearAutomationTimers();
    automation.phase = "selection";
    const trialId = active.trialId;
    setAutomationTimer("timeout", AUTOMATION_TIMEOUT_MS, "selection", trialId,
      () => requestAutomatedCleanup("incomplete", trialId, true));
    setAutomationTimer("selectionTimeout", 120, "selection", trialId, () => {
      document.getElementById("trial-state").textContent = "Activated; click marked fixture";
      document.querySelector("#fixture-root").click();
    });
  });
  function completeAutomatedTrial() {
    if (!automation || !active || !automation.cleanupConfirmed) return;
    recordMutations(observer.takeRecords());
    finish(automation.finalStatus ?? active.record.terminalStatus ?? "incomplete");
    if (automation) nextAutomatedTrial();
  }
  document.getElementById("fixture-choice").addEventListener("change", (e) => {
    if (!active) {
      buildFixture(e.target.value);
      retryNeedsFreshFixture = false;
      document.getElementById("start-trial").disabled = Boolean(pendingMetadata || unresolvedTrialId);
      updateAutomationButtons();
    }
  });
  document.getElementById("start-trial").addEventListener("click", () => {
    if (active || pendingMetadata || unresolvedTrialId || retryNeedsFreshFixture) return;
    const name = document.getElementById("fixture-choice").value;
    buildFixture(name);
    observer.takeRecords();
    const root = document.querySelector("#fixture-root");
    const trialId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    root.setAttribute("data-translate-it-live-benchmark-root", "true");
    root.setAttribute("data-translate-it-live-benchmark-trial", trialId);
    const parents = [...document.querySelectorAll("#fixture-root > p")];
    active = {
      start: null, trialId, metadataReady: document.getElementById("trial-type").value === "cold", parents, originals: new Map(parents.map((parent) => [parent, parent.textContent])),
      record: {
        label: document.getElementById("trial-label").value,
        trialType: document.getElementById("trial-type").value,
        executionMethod: automation ? "automated" : "manual",
        metadata: { runtime: {}, configured: {} },
        fixture: name,
        logicalParentCount: counts[name].logicalParentCount,
        textNodeCount: counts[name].textNodeCount,
        timestamp: new Date().toISOString(),
        status: "incomplete",
        timings: {},
        mutatedUnitCount: 0,
        terminalStatus: null,
      },
    };
    if (automation) automation.currentTrialId = trialId;
    updateClearButton();
    const isCold = active.record.trialType === "cold";
    document.getElementById("fixture-choice").disabled = true;
    document.getElementById("trial-label").disabled = true;
    document.getElementById("trial-type").disabled = true;
    document.getElementById("start-trial").disabled = true;
    document.getElementById("finish-trial").disabled = true;
    document.getElementById("outcome").disabled = true;
    if (isCold) {
      active.metadataReady = true;
      document.getElementById("finish-trial").disabled = false;
      document.getElementById("outcome").disabled = false;
      document.getElementById("trial-state").textContent = "Ready; activate Select Element, then click the fixture root padding";
    } else {
      document.getElementById("trial-state").textContent = "Collecting configuration metadata before measurement";
      captureConfigured(active.record, "before-measurement");
    }
  });
  document.addEventListener(probeEvents.accepted, (event) => {
    let detail;
    try { detail = JSON.parse(event.detail); } catch { return; }
    if (!active) {
      if (pendingMetadata?.trialId !== detail.trialId || pendingMetadata.phase !== "before-measurement"
        || pendingMetadata.record?.executionMethod !== "automated" || !Number.isFinite(detail.clickTimeStamp)) return;
      const trialId = pendingMetadata.trialId;
      unresolvedTrialId = trialId;
      retryNeedsFreshFixture = true;
      if (automation?.currentTrialId === trialId) {
        automation.queue = [];
        automation.stopReason = "stopped";
        clearAutomationTimers();
        automation.phase = "awaiting-lifecycle";
      }
      updateClearButton();
      updateAutomationButtons();
      document.getElementById("trial-state").textContent = "Accepted before metadata was ready; trial is incomplete and unmeasured";
      return;
    }
    if (active.start !== null) return;
    if (detail.trialId !== active.trialId || !Number.isFinite(detail.clickTimeStamp)) return;
    if (!active.metadataReady) {
      const trialId = active.trialId;
      const automated = automatic();
      active.record.status = "incomplete";
      active.record.endTimestamp = new Date().toISOString();
      records.push(clean(active.record));
      if (pendingMetadata?.trialId === trialId) pendingMetadata.record = records.at(-1);
      active = null;
      unresolvedTrialId = trialId;
      retryNeedsFreshFixture = true;
      if (automated && automation?.currentTrialId === trialId) {
        automation.queue = [];
        automation.stopReason = "stopped";
        clearAutomationTimers();
        automation.phase = "awaiting-lifecycle";
      }
      updateClearButton();
      save(); render();
      document.getElementById("trial-state").textContent = "Accepted before metadata was ready; trial is incomplete and unmeasured";
      return;
    }
    active.accepted = true;
    active.start = detail.clickTimeStamp;
    active.record.timings.selectionClickMs = Math.max(0, detail.acceptedAt - detail.clickTimeStamp);
    active.record.timings.clickToRequestDispatchMs = null;
    document.getElementById("trial-state").textContent = "Selection accepted; measuring extension request dispatch";
  });
  document.addEventListener(probeEvents.metadata, (event) => {
    if (!active) return;
    try {
      const data = JSON.parse(event.detail);
      if (data.trialId !== active.trialId) return;
      active.record.metadata.adapterResolved = {
        provider: safeText(data.provider),
        extractionMode: ["V2", "V3"].includes(String(data.extractionMode).toUpperCase())
          ? String(data.extractionMode).toUpperCase() : null,
        sourceLanguage: safeText(data.sourceLanguage),
        targetLanguage: safeText(data.targetLanguage),
      };
    } catch { /* Ignore malformed development probe data. */ }
  });
  document.addEventListener(probeEvents.configured, (event) => {
    if (!pendingMetadata) return;
    try {
      const data = JSON.parse(event.detail);
      if (data.trialId !== pendingMetadata.trialId || data.capturePhase !== pendingMetadata.phase) return;
      if (active?.trialId !== pendingMetadata.trialId && !records.includes(pendingMetadata.record)) return;
      clearTimeout(pendingMetadata.timeout);
      const target = pendingMetadata.record;
      target.metadata.configured = Object.fromEntries(
        ["provider", "model", "optimizationLevel", "sourceLanguage", "targetLanguage", "extensionVersion"]
          .map((key) => [key, key === "optimizationLevel"
            ? (Number.isInteger(data[key]) && data[key] >= 1 && data[key] <= 5 ? data[key] : null)
            : key === "model" ? safeModel(data[key]) : safeText(data[key])]),
      );
      for (const key of ["aiContext", "conversationHistory", "translationFont"])
        target.metadata.configured[key] = typeof data[key] === "boolean" ? data[key] : null;
      target.metadata.configured.capturePhase = pendingMetadata.phase;
      const wasActive = active?.trialId === pendingMetadata.trialId;
      const blocked = unresolvedTrialId === pendingMetadata.trialId;
      pendingMetadata = null;
      if (!unresolvedTrialId && automation?.currentTrialId === data.trialId
        && ["awaiting-acceptance", "awaiting-lifecycle"].includes(automation.phase)) {
        automation = null;
        updateAutomationButtons();
      }
      updateClearButton();
      save();
      render();
      if (wasActive) {
        active.metadataReady = true;
        document.getElementById("finish-trial").disabled = automatic();
        document.getElementById("outcome").disabled = automatic();
        document.getElementById("trial-state").textContent = "Metadata ready; activate Select Element, then click the fixture root padding";
        if (automatic()) {
          automation.requestId = `${++automationRequest}-${active.trialId}`;
          setAutomationTimer("timeout", AUTOMATION_TIMEOUT_MS, "activation", active.trialId,
            () => requestAutomatedCleanup("incomplete", active.trialId, true));
          document.dispatchEvent(new CustomEvent("translate-it:select-element-benchmark:command", {
            detail: JSON.stringify({ action: "ACTIVATE_SELECT_ELEMENT_MODE", requestId: automation.requestId, trialId: active.trialId }),
          }));
        }
      } else if (!blocked) {
        ["fixture-choice", "trial-label", "trial-type"].forEach((id) => { document.getElementById(id).disabled = false; });
        document.getElementById("fixture-choice").disabled = false;
        document.getElementById("outcome").disabled = false;
        document.getElementById("start-trial").disabled = retryNeedsFreshFixture;
        document.getElementById("trial-state").textContent = "Metadata settled; choose a fresh fixture before retrying";
      }
    } catch { /* Ignore malformed development probe data. */ }
  });
  document.addEventListener("translate-it:select-element-benchmark:extension-ready", () => {
    if (!pendingMetadata && !unresolvedTrialId && !automation) return;
    if (automation) {
      clearAutomationTimers();
      automation.generation++;
      automation = null;
      retryNeedsFreshFixture = true;
    }
    if (pendingMetadata) clearTimeout(pendingMetadata.timeout);
    pendingMetadata = null;
    unresolvedTrialId = null;
    if (active) {
      active.record.status = "incomplete";
      active.record.endTimestamp = new Date().toISOString();
      records.push(clean(active.record));
      active = null;
      save();
      render();
    }
    updateClearButton();
    updateAutomationButtons();
    ["fixture-choice", "trial-label", "trial-type"].forEach((id) => { document.getElementById(id).disabled = false; });
    document.getElementById("start-trial").disabled = retryNeedsFreshFixture;
    document.getElementById("trial-state").textContent = retryNeedsFreshFixture
      ? "Extension reloaded; choose a fresh fixture before retrying" : "Extension reloaded; retry is available";
  });
  document.addEventListener(probeEvents.dispatch, (event) => {
    if (!active || active.start === null || active.record.timings.clickToRequestDispatchMs != null) return;
    try {
      const { at, trialId } = JSON.parse(event.detail);
      if (trialId !== active.trialId) return;
      if (Number.isFinite(at)) active.record.timings.clickToRequestDispatchMs = Math.max(0, at - active.start);
    } catch { /* Ignore malformed development probe data. */ }
  });
  document.addEventListener(probeEvents.terminal, (event) => {
    if (unresolvedTrialId) {
      try {
        const { trialId, status } = JSON.parse(event.detail);
        if (trialId !== unresolvedTrialId) return;
        if (automation?.phase === "cleanup-unresolved" && automation.currentTrialId === trialId) return;
        if (!["successful", "partial", "failed", "cancelled"].includes(status)) return;
        unresolvedTrialId = null;
        if (!pendingMetadata && automation?.phase === "awaiting-lifecycle") automation = null;
        updateClearButton();
        updateAutomationButtons();
        const unlocked = !pendingMetadata;
        document.getElementById("fixture-choice").disabled = !unlocked;
        document.getElementById("trial-label").disabled = !unlocked;
        document.getElementById("trial-type").disabled = !unlocked;
        document.getElementById("outcome").disabled = !unlocked;
        document.getElementById("start-trial").disabled = true;
        if (unlocked) document.getElementById("trial-state").textContent = "Translation settled; choose a fresh fixture before retrying";
      } catch { /* Ignore malformed development probe data. */ }
      return;
    }
    if (!active || active.start === null || active.record.terminalStatus !== null) return;
    try {
      const { at, status, trialId } = JSON.parse(event.detail);
      if (trialId !== active.trialId) return;
      if (!["successful", "partial", "failed", "cancelled"].includes(status)) return;
      active.record.terminalStatus = status;
      if (Number.isFinite(at)) active.record.timings.clickToTerminalMs = Math.max(0, at - active.start);
      if (automatic()) {
        if (automation.phase === "cleanup" || automation.phase === "awaiting-terminal") {
          if (automation.cleanupConfirmed) completeAutomatedTrial();
        } else {
          clearAutomationTimers();
          requestAutomatedCleanup(status, trialId, status === "cancelled");
        }
      }
    } catch { /* Ignore malformed development probe data. */ }
  });
  function recordMutations(mutations) {
    if (!active || active.start === null) return;
    const affected = new Set();
    for (const mutation of mutations) {
      const target = mutation.target.nodeType === Node.TEXT_NODE ? mutation.target.parentElement : mutation.target;
      const parent = target?.closest?.("#fixture-root > p");
      if (parent && active.originals.has(parent)) affected.add(parent);
    }
    const changed = [...affected].filter((parent) => parent.isConnected && parent.textContent !== active.originals.get(parent));
    if (!changed.length) return;
    const elapsed = Math.max(0, performance.now() - active.start);
    if (active.record.timings.firstMutationMs == null) active.record.timings.firstMutationMs = elapsed;
    active.record.timings.lastMutationMs = elapsed;
    active.record.mutatedUnitCount = active.parents.filter((parent) => parent.isConnected && parent.textContent !== active.originals.get(parent)).length;
  }
  const observer = new MutationObserver(recordMutations);
  observer.observe(fixture, { subtree: true, childList: true, characterData: true });
  document.getElementById("finish-trial").addEventListener("click", () => {
    const status = document.getElementById("outcome").value;
    if (active && active.metadataReady && status && !automatic()) finish(status);
  });
  document.getElementById("run-trial").addEventListener("click", () => startAutomation(false));
  document.getElementById("run-all").addEventListener("click", () => startAutomation(true));
  document.getElementById("trial-type").addEventListener("change", updateAutomationButtons);
  document.getElementById("stop-automation").addEventListener("click", () => {
    if (!automation) return;
    if (automation.phase === "cleanup-unresolved") return;
    automation.queue = [];
    automation.stopReason = "stopped";
    if (!active) { automation = null; updateAutomationButtons(); }
    document.getElementById("automation-progress").textContent = "Stopped; current trial will settle before stopping";
  });
  document.getElementById("export").addEventListener("click", () => {
    const blob = new Blob([serializeResults()], { type: "application/json" });
    const link = document.createElement("a"); link.href = URL.createObjectURL(blob); link.download = "select-element-benchmark.json"; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 0);
  });
  document.getElementById("copy").addEventListener("click", async () => {
    const feedback = document.getElementById("copy-feedback");
    try {
      if (typeof navigator.clipboard?.writeText !== "function") throw new Error("Clipboard API unavailable");
      await navigator.clipboard.writeText(serializeResults());
      feedback.textContent = "Copied results to clipboard.";
    } catch {
      feedback.textContent = "Copy failed: clipboard unavailable or permission denied.";
    }
  });
  document.getElementById("clear").addEventListener("click", () => {
    if (active || pendingMetadata || unresolvedTrialId) return;
    if (confirm("Clear all saved results?")) { records = []; save(); render(); }
  });
  window.addEventListener("pagehide", () => {
    clearAutomationTimers();
    if (automation) automation.generation++;
    finish("incomplete");
  });
  buildFixture(document.getElementById("fixture-choice").value);
  render();
  updateAutomationButtons();
})();
