import { readFile } from "node:fs/promises";
import { URL as NodeURL } from "node:url";
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { ElementSelector } from "../../src/features/element-selection/core/ElementSelector.js";
import { startServer } from "./select-element/live-benchmark/serve.mjs";
import { installLiveBenchmarkMetadataBridge } from "../../src/features/element-selection/utils/liveBenchmarkMetadataBridge.js";

const directory = new NodeURL("./select-element/live-benchmark/", import.meta.url);
const html = await readFile(new NodeURL("./index.html", directory), "utf8");
const script = await readFile(new NodeURL("./benchmark.js", directory), "utf8");
const key = "translate-it-select-element-live-benchmark-v2";
const page = html.replace('<script src="./benchmark.js" defer></script>', `<script>${script}</script>`);
const createPage = (records = [], beforeParse = () => {}, autoMetadata = true) => new JSDOM(page, {
  url: "http://127.0.0.1/",
  runScripts: "dangerously",
  beforeParse(window) {
    window.localStorage.setItem(key, JSON.stringify(records));
    window.confirm = () => true;
    const anchorClick = window.HTMLAnchorElement.prototype.click;
    window.HTMLAnchorElement.prototype.click = function () {
      if (this.hasAttribute("download")) {
        const event = new window.MouseEvent("click", { bubbles: true, cancelable: true });
        event.preventDefault();
        this.dispatchEvent(event);
        return;
      }
      anchorClick.call(this);
    };
    if (autoMetadata) window.document.addEventListener("translate-it:select-element-benchmark:metadata-request", (event) => {
      const request = JSON.parse(event.detail);
      window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
        detail: JSON.stringify({ trialId: request.trialId, capturePhase: request.capturePhase }),
      }));
    });
    beforeParse(window);
  },
});
const emitProbe = (window, type, payload) => {
  const trialId = window.document.querySelector("#fixture-root")?.getAttribute("data-translate-it-live-benchmark-trial");
  window.document.dispatchEvent(new window.CustomEvent(`translate-it:select-element-benchmark:${type}`, {
    detail: JSON.stringify({ trialId, ...payload }),
  }));
};
const installFakeTimers = (window) => {
  const tasks = new Map();
  const cleared = new Map();
  let clock = 0;
  let id = 0;
  window.setTimeout = (callback, delay = 0) => {
    const timerId = ++id;
    tasks.set(timerId, { at: clock + Math.max(0, Number(delay) || 0), callback });
    return timerId;
  };
  window.clearTimeout = (timerId) => {
    if (tasks.has(timerId)) cleared.set(timerId, tasks.get(timerId));
    tasks.delete(timerId);
  };
  window.runClearedBenchmarkTimers = async () => {
    for (const task of cleared.values()) {
      task.callback();
      await Promise.resolve();
    }
    cleared.clear();
  };
  window.advanceBenchmarkTimers = async (duration) => {
    const end = clock + duration;
    while (true) {
      const task = [...tasks.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!task || task[1].at > end) break;
      tasks.delete(task[0]);
      clock = task[1].at;
      task[1].callback();
      await Promise.resolve();
    }
    clock = end;
    await Promise.resolve();
  };
};

describe("Select Element live benchmark", () => {
  it.each([["Small", 8, 8], ["Medium", 50, 50], ["Large", 300, 300], ["Mixed HTML", 25, 50]])(
      "creates %s with %i logical parents and %i text nodes",
    (name, parentCount, textNodeCount) => {
      const dom = createPage();
      const { window } = dom;
      const choice = window.document.getElementById("fixture-choice");
      choice.value = name;
      choice.dispatchEvent(new window.Event("change"));
      const roots = [...window.document.querySelectorAll("#fixture > section[data-target]")];
      expect(roots).toHaveLength(1);
      roots[0].getBoundingClientRect = () => ({ width: 300, height: 300 });
      const walker = window.document.createTreeWalker(roots[0], window.NodeFilter.SHOW_TEXT);
      let observedTextNodeCount = 0;
      while (walker.nextNode()) observedTextNodeCount++;
      expect(observedTextNodeCount).toBe(textNodeCount);
      expect(roots[0].querySelectorAll(":scope > p")).toHaveLength(parentCount);
      expect(roots[0].getBoundingClientRect().width * roots[0].getBoundingClientRect().height).toBeLessThanOrEqual(120000);
      expect(roots[0].getBoundingClientRect().width * roots[0].getBoundingClientRect().height).toBeGreaterThanOrEqual(4000);
      if (name === "Mixed HTML") expect(roots[0].querySelectorAll("strong, em")).toHaveLength(25);
      expect(window.document.getElementById("benchmark-panel").getAttribute("translate")).toBe("no");
      expect(window.document.getElementById("benchmark-panel").dataset.translateIgnore).toBe("true");
      dom.window.close();
    },
  );

  it("lets ElementSelector choose the full fixture root when the root itself is clicked", () => {
    const root = document.createElement("section");
    root.style.cssText = "width:300px;height:300px;overflow:auto";
    root.innerHTML = Array.from({ length: 8 }, (_, i) =>
      `<p>Selectable fixture paragraph ${i + 1} with enough words.</p>`,
    ).join("");
    Object.defineProperties(root, {
      offsetWidth: { value: 300 },
      offsetHeight: { value: 300 },
    });
    document.body.append(root);
    const selector = new ElementSelector();
    try {
      expect(selector.findBestTextElement(root)).toBe(root);
      expect(selector.isSelectionCandidate(root)).toBe(true);
    } finally {
      root.remove();
    }
  });

  it("records armed/mutation proxy timings, explicit status, visible comparison, and safe metadata only", async () => {
      const dom = createPage([{
      label: "baseline", fixture: "Small", targetCount: 8, status: "successful",
      sourceText: "secret page text", token: "credential",
      timings: { selectionClickMs: -1, firstMutationMs: "bad", lastMutationMs: 7 },
    }]);
    const { window } = dom;
    window.document.getElementById("start-trial").click();
    emitProbe(window, "accepted-click", { trialId: "previous-trial", clickTimeStamp: 0, acceptedAt: 0 });
    emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 10 });
    emitProbe(window, "accepted-click", { clickTimeStamp: 2, acceptedAt: 100 });
    const root = window.document.querySelector("#fixture-root");
    root.querySelector("p").textContent = "changed";
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    const unrelated = window.document.createElement("p");
    unrelated.textContent = "unrelated new text";
    root.append(unrelated);
    root.append("unrelated text node");
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    window.document.getElementById("outcome").value = "partial";
    window.document.getElementById("finish-trial").click();
    const isolatedRecord = JSON.parse(window.localStorage.getItem(key)).at(-1);
    expect(isolatedRecord.timings.lastMutationMs).toBe(isolatedRecord.timings.firstMutationMs);
    expect(isolatedRecord.mutatedUnitCount).toBe(1);
    window.document.getElementById("start-trial").click();
    emitProbe(window, "accepted-click", { trialId: "stale", clickTimeStamp: 0, acceptedAt: 0 });
    emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: window.performance.now() });
    emitProbe(window, "runtime-metadata", {
      provider: "OpenAI", targetLanguage: "fr", extractionMode: "v3",
      model: "gpt-test", apiKey: "must-not-persist",
    });
    const newRoot = window.document.querySelector("#fixture-root");
    newRoot.querySelectorAll("p")[1].textContent = "second changed parent";
    await new Promise((resolve) => window.setTimeout(resolve, 0));
    emitProbe(window, "operation-terminal", { at: window.performance.now(), status: "partial" });
    emitProbe(window, "operation-terminal", { at: window.performance.now() + 100, status: "failed" });
    window.document.getElementById("outcome").value = "partial";
    window.document.getElementById("finish-trial").click();
    const records = JSON.parse(window.localStorage.getItem(key));
    expect(records[0]).toMatchObject({
      label: "baseline", fixture: "Small", logicalParentCount: null,
      status: "successful", textNodeCount: null, timings: { selectionClickMs: null, clickToRequestDispatchMs: null, firstMutationMs: null },
      terminalStatus: null,
    });
    expect(records[1]).toMatchObject({
      label: "baseline", fixture: "Small", status: "partial",
      timings: { selectionClickMs: expect.any(Number), clickToRequestDispatchMs: null, clickToTerminalMs: null, firstMutationMs: expect.any(Number), lastMutationMs: expect.any(Number) },
      mutatedUnitCount: 1, terminalStatus: null,
    });
    expect(records[1].timings.selectionClickMs).toBe(9);
    expect(records[2]).toMatchObject({ mutatedUnitCount: 1, terminalStatus: "partial", timings: { clickToTerminalMs: expect.any(Number) } });
    expect(records[2]).toMatchObject({ logicalParentCount: 8, textNodeCount: 8 });
    expect(records[2]).toMatchObject({
      trialType: "warm",
      metadata: { adapterResolved: { provider: "OpenAI", targetLanguage: "fr", extractionMode: "V3" }, providerConfirmed: { status: "not-observed", provider: null, model: null } },
    });
    expect(JSON.stringify(records[2])).not.toContain("must-not-persist");
    expect(window.document.getElementById("results").textContent).toContain("baseline: partial");
    expect(window.document.getElementById("results").textContent).toContain("candidate: no trial");
    expect(JSON.stringify(records)).not.toMatch(/secret page text|credential|changed/);
    dom.window.close();
  });

  it("copies the export JSON with full precision and announces copy failures", async () => {
    const copied = [];
    const dom = createPage([{
      label: "baseline", fixture: "Small", status: "successful",
      metadata: { configured: { extensionVersion: "1.0.0" } },
      timings: { selectionClickMs: 1.23456 },
    }], (window) => {
      Object.defineProperty(window.navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (text) => copied.push(text) },
      });
      window.Blob = class {
        constructor(parts) { this.parts = parts; }
      };
      window.URL.createObjectURL = (blob) => {
        window.exported = blob.parts.join("");
        return "blob:export";
      };
      window.URL.revokeObjectURL = () => {};
      window.Date = class extends Date {
        constructor(...args) { super(...(args.length ? args : ["2026-01-01T00:00:00.000Z"])); }
        static now() { return new Date("2026-01-01T00:00:00.000Z").getTime(); }
      };
    });
    const { window } = dom;
    window.document.getElementById("export").click();
    window.document.getElementById("copy").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(copied).toHaveLength(1);
    expect(copied[0]).toBe(window.exported);
    expect(JSON.parse(copied[0]).trials[0].timings.selectionClickMs).toBe(1.23456);
    expect(JSON.parse(copied[0]).schemaVersion).toBe(4);
    expect(JSON.parse(copied[0]).trials[0].trialType).toBe("unknown");
    expect(JSON.parse(copied[0]).trials[0].metadata.configured.model).toBeNull();
    expect(JSON.parse(copied[0]).trials[0].metadata.configured.extensionVersion).toBe("1.0.0");
    expect(window.document.getElementById("results").textContent).toContain("1.2 ms");
    expect(window.document.getElementById("copy-feedback").textContent).toBe("Copied results to clipboard.");
    window.navigator.clipboard.writeText = async () => { throw new Error("denied"); };
    window.document.getElementById("copy").click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(window.document.getElementById("copy-feedback").textContent).toMatch(/Copy failed/);
    dom.window.close();
  });

  it("captures only allowlisted configured metadata before warm-trial readiness", async () => {
    const dom = createPage([], () => {}, false);
    const { window } = dom;
    const start = window.document.getElementById("start-trial");
    start.click();
    const trialId = window.document.querySelector("#fixture-root").getAttribute("data-translate-it-live-benchmark-trial");
    expect(window.document.getElementById("trial-state").textContent).toContain("Collecting");
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
      detail: JSON.stringify({ trialId, capturePhase: "before-measurement", provider: "OpenAI", model: "gpt-safe", optimizationLevel: 4,
        sourceLanguage: "en", targetLanguage: "fr", aiContext: true, conversationHistory: false,
        translationFont: true, extensionVersion: "1.2.3", apiKey: "secret", payload: "private", arbitrary: { secret: true } }),
    }));
    emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: window.performance.now() });
    window.document.getElementById("outcome").value = "successful";
    window.document.getElementById("finish-trial").click();
    const record = JSON.parse(window.localStorage.getItem(key))[0];
    expect(record.trialType).toBe("warm");
    expect(record.metadata.configured).toMatchObject({
      provider: "OpenAI", model: "gpt-safe", optimizationLevel: 4, sourceLanguage: "en",
      targetLanguage: "fr", aiContext: true, conversationHistory: false, translationFont: true,
      extensionVersion: "1.2.3",
    });
    expect(record.metadata.configured.capturePhase).toBe("before-measurement");
    expect(JSON.stringify(record)).not.toMatch(/secret|private|arbitrary/);
    dom.window.close();
  });

  it("holds Warm readiness and accepted-click timing until deferred metadata settles", async () => {
    const dom = createPage([], () => {}, false);
    const { window } = dom;
    let request;
    let resolveCapture;
    const deferred = new Promise((resolve) => { resolveCapture = resolve; });
    window.document.addEventListener("translate-it:select-element-benchmark:metadata-request", (event) => {
      request = JSON.parse(event.detail);
      deferred.then(() => window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
        detail: JSON.stringify({ trialId: request.trialId, capturePhase: request.capturePhase }),
      })));
    });
    window.document.getElementById("start-trial").click();
    expect(window.document.getElementById("trial-state").textContent).toContain("Collecting");
    resolveCapture();
    await deferred;
    await Promise.resolve();
    expect(window.document.getElementById("trial-state").textContent).toContain("Metadata ready");
    emitProbe(window, "accepted-click", { clickTimeStamp: 2, acceptedAt: 12 });
    window.document.getElementById("outcome").value = "successful";
    window.document.getElementById("finish-trial").click();
    expect(JSON.parse(window.localStorage.getItem(key))[0].timings.selectionClickMs).toBe(10);
    dom.window.close();
  });

  it("records pre-metadata accepted clicks as unmeasured and requires metadata, terminal, and a fresh fixture before retry", () => {
    const dom = createPage([], () => {}, false);
    const { window } = dom;
    const start = window.document.getElementById("start-trial");
    start.click();
    const fixtureChoice = window.document.getElementById("fixture-choice");
    const trialId = window.document.querySelector("#fixture-root").getAttribute("data-translate-it-live-benchmark-trial");
    emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 5 });
    expect(JSON.parse(window.localStorage.getItem(key))[0]).toMatchObject({
      status: "incomplete", timings: { selectionClickMs: null, clickToRequestDispatchMs: null, clickToTerminalMs: null },
    });
    window.document.getElementById("outcome").value = "successful";
    window.document.getElementById("finish-trial").click();
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(1);
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
      detail: JSON.stringify({ trialId, capturePhase: "before-measurement" }),
    }));
    expect(start.disabled).toBe(true);
    emitProbe(window, "operation-terminal", { trialId, at: 10, status: "successful" });
    expect(start.disabled).toBe(true);
    fixtureChoice.value = "Medium";
    fixtureChoice.dispatchEvent(new window.Event("change"));
    expect(start.disabled).toBe(false);
    start.click();
    expect(window.document.querySelector("#fixture-root > p")).toBeTruthy();
    dom.window.close();
  });

  it("disables manual outcomes during metadata collection and lets pagehide metadata update its persisted record", () => {
    const dom = createPage([], () => {}, false);
    const { window } = dom;
    window.document.getElementById("start-trial").click();
    expect(window.document.getElementById("finish-trial").disabled).toBe(true);
    window.document.getElementById("outcome").value = "successful";
    window.document.getElementById("finish-trial").click();
    window.dispatchEvent(new window.Event("pagehide"));
    const before = window.localStorage.getItem(key);
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
      detail: JSON.stringify({ trialId: window.document.querySelector("#fixture-root").getAttribute("data-translate-it-live-benchmark-trial"),
        capturePhase: "before-measurement", model: "late" }),
    }));
    expect(JSON.parse(before)[0].metadata.configured.model).toBeNull();
    expect(JSON.parse(window.localStorage.getItem(key))[0].metadata.configured.model).toBe("late");
    dom.window.close();
  });

  it("ignores late metadata after extension-ready discards the pending record reference", () => {
    const dom = createPage([], () => {}, false);
    const { window } = dom;
    window.setTimeout = () => 1;
    window.clearTimeout = () => {};
    window.document.getElementById("start-trial").click();
    const trialId = window.document.querySelector("#fixture-root").getAttribute("data-translate-it-live-benchmark-trial");
    window.document.dispatchEvent(new window.Event("translate-it:select-element-benchmark:extension-ready"));
    const before = window.localStorage.getItem(key);
    expect(JSON.parse(before)[0].status).toBe("incomplete");
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
      detail: JSON.stringify({ trialId, capturePhase: "before-measurement", model: "too-late" }),
    }));
    expect(window.localStorage.getItem(key)).toBe(before);
    expect(JSON.parse(window.localStorage.getItem(key))[0].metadata.configured.model).toBeNull();
    dom.window.close();
  });

  it("abandons an unresolved early-accepted translation on extension reload but still requires a fresh fixture", () => {
    const dom = createPage([], () => {}, false);
    const { window } = dom;
    window.setTimeout = () => 1;
    window.clearTimeout = () => {};
    const start = window.document.getElementById("start-trial");
    start.click();
    const fixtureChoice = window.document.getElementById("fixture-choice");
    const trialId = window.document.querySelector("#fixture-root").getAttribute("data-translate-it-live-benchmark-trial");
    emitProbe(window, "accepted-click", { trialId, clickTimeStamp: 1, acceptedAt: 2 });
    emitProbe(window, "operation-terminal", { trialId, at: 3, status: "unknown" });
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
      detail: JSON.stringify({ trialId, capturePhase: "before-measurement" }),
    }));
    expect(start.disabled).toBe(true);
    window.document.dispatchEvent(new window.Event("translate-it:select-element-benchmark:extension-ready"));
    expect(start.disabled).toBe(true);
    expect(window.document.getElementById("trial-state").textContent).toContain("fresh fixture");
    fixtureChoice.value = "Medium";
    fixtureChoice.dispatchEvent(new window.Event("change"));
    expect(start.disabled).toBe(false);
    start.click();
    expect(window.document.querySelector("#fixture-root > p").textContent).toBe("Selectable Medium text unit 1.");
    dom.window.close();
  });

  it("does not clear results during metadata capture or an unresolved translation", () => {
    const dom = createPage([{ label: "baseline", fixture: "Small", status: "successful" }], () => {}, false);
    const { window } = dom;
    const clear = window.document.getElementById("clear");
    const start = window.document.getElementById("start-trial");
    start.click();
    expect(clear.disabled).toBe(true);
    clear.click();
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(1);

    const trialId = window.document.querySelector("#fixture-root").getAttribute("data-translate-it-live-benchmark-trial");
    emitProbe(window, "accepted-click", { trialId, clickTimeStamp: 1, acceptedAt: 2 });
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
      detail: JSON.stringify({ trialId, capturePhase: "before-measurement" }),
    }));
    expect(clear.disabled).toBe(true);
    clear.click();
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(2);

    emitProbe(window, "operation-terminal", { trialId, at: 3, status: "successful" });
    expect(clear.disabled).toBe(false);
    dom.window.close();
  });

  it("shows grouping fields in configuration headings", () => {
    const dom = createPage([
      { label: "baseline", fixture: "Small", metadata: {
        configured: { provider: "Configured A", sourceLanguage: "en", targetLanguage: "fr", aiContext: true, conversationHistory: false, translationFont: true, capturePhase: "before-measurement" },
        runtime: { provider: "Runtime A", sourceLanguage: "it", targetLanguage: "ja" },
      } },
      { label: "candidate", fixture: "Small", metadata: {
        configured: { provider: "Configured B", sourceLanguage: "de", targetLanguage: "es", aiContext: false, conversationHistory: true, translationFont: false, capturePhase: "after-measurement" },
        runtime: { provider: "Runtime B", sourceLanguage: "pt", targetLanguage: "nl" },
      } },
    ]);
    const output = dom.window.document.getElementById("results").textContent;
    expect(output).toContain("Configured A · Runtime A");
    expect(output).toContain("Config en → fr · Runtime it → ja");
    expect(output).toContain("AI Context on · History off · Font on");
    expect(output).toContain("before-measurement");
    expect(output).toContain("Configured B · Runtime B");
    expect(output).toContain("Config de → es · Runtime pt → nl");
    expect(output).toContain("AI Context off · History on · Font off");
    expect(output).toContain("after-measurement");
    dom.window.close();
  });

  it("completes the first Warm metadata request through the fresh-page lazy bridge", async () => {
    const dom = createPage([], () => {}, false);
    const { window } = dom;
    let complete;
    const captured = new Promise((resolve) => { complete = resolve; });
    installLiveBenchmarkMetadataBridge(window.document, () => Promise.resolve({
      captureBenchmarkMetadata: (event) => {
        const request = JSON.parse(event.detail);
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
          detail: JSON.stringify({ trialId: request.trialId, capturePhase: request.capturePhase, model: "ready" }),
        }));
        complete();
      },
    }));
    window.document.getElementById("start-trial").click();
    await captured;
    expect(window.document.getElementById("trial-state").textContent).toContain("Metadata ready");
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(0);
    dom.window.close();
  });

  it("collects cold metadata only after measurement and keeps its end timestamp", () => {
    const dom = createPage([], () => {}, false);
    const { window } = dom;
    const requests = [];
    let timeout;
    window.setTimeout = (callback) => { timeout = callback; return 1; };
    window.clearTimeout = () => {};
    window.document.addEventListener("translate-it:select-element-benchmark:metadata-request", (event) => requests.push(JSON.parse(event.detail)));
    window.document.getElementById("trial-type").value = "cold";
    window.document.getElementById("start-trial").click();
    expect(window.document.getElementById("start-trial").disabled).toBe(true);
    expect(window.document.getElementById("outcome").disabled).toBe(false);
    expect(window.document.getElementById("finish-trial").disabled).toBe(false);
    expect(requests).toHaveLength(0);
    emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 2 });
    emitProbe(window, "operation-terminal", { at: window.performance.now(), status: "successful" });
    window.document.getElementById("outcome").value = "successful";
    window.document.getElementById("finish-trial").click();
    const before = JSON.parse(window.localStorage.getItem(key))[0];
    expect(requests).toEqual([expect.objectContaining({ capturePhase: "after-measurement" })]);
    expect(before.endTimestamp).toBeTruthy();
    const fixtureRoot = window.document.querySelector("#fixture-root");
    expect(window.document.getElementById("fixture-choice").disabled).toBe(true);
    expect(window.document.getElementById("trial-label").disabled).toBe(true);
    timeout();
    expect(window.document.getElementById("start-trial").disabled).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(key))[0].metadata.configured.capturePhase).toBe("after-measurement");
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
      detail: JSON.stringify({ trialId: requests[0].trialId, capturePhase: "after-measurement", model: "model-x" }),
    }));
    const after = JSON.parse(window.localStorage.getItem(key))[0];
    expect(after.endTimestamp).toBe(before.endTimestamp);
    expect(after.metadata.configured.capturePhase).toBe("after-measurement");
    expect(window.document.getElementById("start-trial").disabled).toBe(false);
    expect(window.document.getElementById("fixture-choice").disabled).toBe(false);
    expect(window.document.querySelector("#fixture-root")).toBe(fixtureRoot);
    dom.window.close();
  });

  it("does not start cold metadata reads for an incomplete in-flight translation", () => {
    const dom = createPage([], () => {}, false);
    const { window } = dom;
    const requests = [];
    window.document.addEventListener("translate-it:select-element-benchmark:metadata-request", (event) => requests.push(event.detail));
    window.document.getElementById("trial-type").value = "cold";
    window.document.getElementById("start-trial").click();
    emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 2 });
    window.dispatchEvent(new window.Event("pagehide"));
    expect(requests).toHaveLength(0);
    expect(JSON.parse(window.localStorage.getItem(key))[0]).toMatchObject({
      status: "incomplete", endTimestamp: expect.any(String), metadata: { configured: { capturePhase: null } },
    });
    dom.window.close();
  });

  it("does not collect metadata for an unstarted Cold trial", () => {
    const dom = createPage([], () => {}, false);
    const { window } = dom;
    const requests = [];
    window.document.addEventListener("translate-it:select-element-benchmark:metadata-request", (event) => requests.push(event.detail));
    window.document.getElementById("trial-type").value = "cold";
    window.document.getElementById("start-trial").click();
    window.dispatchEvent(new window.Event("pagehide"));
    expect(requests).toHaveLength(0);
    expect(JSON.parse(window.localStorage.getItem(key))[0].metadata.configured.capturePhase).toBeNull();
    dom.window.close();
  });

  it("does not capture cold metadata after an operator success without an observed terminal", () => {
    const dom = createPage([], () => {}, false);
    const { window } = dom;
    const requests = [];
    window.document.addEventListener("translate-it:select-element-benchmark:metadata-request", (event) => requests.push(event.detail));
    window.document.getElementById("trial-type").value = "cold";
    window.document.getElementById("start-trial").click();
    emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 2 });
    window.document.getElementById("outcome").value = "successful";
    window.document.getElementById("finish-trial").click();
    expect(requests).toHaveLength(0);
    expect(JSON.parse(window.localStorage.getItem(key))[0]).toMatchObject({
      status: "successful", endTimestamp: expect.any(String), metadata: { configured: { capturePhase: null } },
    });
    dom.window.close();
  });

  it("keeps extension versions in exports without splitting otherwise equivalent comparisons", () => {
    const dom = createPage([
      { label: "baseline", fixture: "Small", trialType: "warm", metadata: { configured: { model: "same", extensionVersion: "1.0" } } },
      { label: "candidate", fixture: "Small", trialType: "warm", metadata: { configured: { model: "same", extensionVersion: "2.0" } } },
    ]);
    const { window } = dom;
    const exported = JSON.parse(window.localStorage.getItem(key));
    expect(exported.map((record) => record.metadata.configured.extensionVersion)).toEqual(["1.0", "2.0"]);
    expect(window.document.querySelectorAll("#results section")).toHaveLength(4);
    expect(window.document.querySelector("#results section").textContent).toContain("baseline: incomplete");
    dom.window.close();
  });

  it("times out warm metadata without measuring and unlocks only after the pending read settles", () => {
    const dom = createPage([], () => {}, false);
    const { window } = dom;
    let timeout;
    window.setTimeout = (callback) => { timeout = callback; return 1; };
    window.clearTimeout = () => {};
    window.document.getElementById("start-trial").click();
    const trialId = window.document.querySelector("#fixture-root").getAttribute("data-translate-it-live-benchmark-trial");
    expect(window.document.getElementById("trial-state").textContent).toContain("Collecting");
    timeout();
    const record = JSON.parse(window.localStorage.getItem(key))[0];
    expect(record.status).toBe("incomplete");
    expect(record.endTimestamp).toBeTruthy();
    expect(record.metadata.configured.capturePhase).toBe("before-measurement");
    expect(record.timings.selectionClickMs).toBeNull();
    expect(window.document.getElementById("start-trial").disabled).toBe(true);
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
      detail: JSON.stringify({ trialId, capturePhase: "before-measurement", model: "settled" }),
    }));
    expect(window.document.getElementById("start-trial").disabled).toBe(false);
    dom.window.close();
  });

  it("unlocks an abandoned metadata wait when the extension bridge is reinitialized", () => {
    const dom = createPage([], () => {}, false);
    const { window } = dom;
    window.setTimeout = () => 1;
    window.clearTimeout = () => {};
    window.document.getElementById("start-trial").click();
    window.document.dispatchEvent(new window.Event("translate-it:select-element-benchmark:extension-ready"));
    expect(JSON.parse(window.localStorage.getItem(key))[0].status).toBe("incomplete");
    expect(window.document.getElementById("start-trial").disabled).toBe(false);
    dom.window.close();
  });

  it("rejects URL-like and credential-like model metadata on persistence", () => {
    const dom = createPage([
      { label: "baseline", fixture: "Small", metadata: { configured: { model: "https://secret.example/key" } } },
      { label: "baseline", fixture: "Small", metadata: { configured: { model: "api_key_secret_token" } } },
      { label: "baseline", fixture: "Small", metadata: { configured: { model: "sk-proj-abcdefghijklmnopqrstuvwxyz" } } },
      { label: "baseline", fixture: "Small", metadata: { configured: { model: "models.example.com/path" } } },
    ]);
    const models = JSON.parse(dom.window.localStorage.getItem(key)).map((record) => record.metadata.configured.model);
    expect(models).toEqual([null, null, null, null]);
    dom.window.close();
  });

  it("separates configuration and trial-type groups and rejects stale metadata", () => {
    const dom = createPage([
      { label: "baseline", fixture: "Small", trialType: "warm", metadata: { configured: { model: "model-a" }, runtime: { targetLanguage: "en" } } },
      { label: "candidate", fixture: "Small", trialType: "warm", metadata: { configured: { model: "model-a" }, runtime: { targetLanguage: "fr" } } },
      { label: "candidate", fixture: "Small", trialType: "warm", metadata: { configured: { model: "model-a", extensionVersion: "9.9.9" }, runtime: { targetLanguage: "en" } } },
      { label: "candidate", fixture: "Small", trialType: "warm", metadata: { configured: { model: "model-b" } } },
      { label: "candidate", fixture: "Small", trialType: "cold", metadata: { configured: { model: "model-a" } } },
    ]);
    const { window } = dom;
    const start = window.document.getElementById("start-trial");
    start.click();
    emitProbe(window, "configured-metadata", { trialId: "stale", provider: "Injected", model: "bad" });
    window.document.getElementById("outcome").value = "failed";
    window.document.getElementById("finish-trial").click();
    const records = JSON.parse(window.localStorage.getItem(key));
    expect(records).toHaveLength(6);
    expect(records[5].metadata.configured.provider).toBeNull();
    const output = window.document.getElementById("results").textContent;
    expect(output).toContain("· model-a ·");
    expect(output).toContain("· model-b ·");
    expect(window.document.querySelectorAll("#results section")).toHaveLength(20);
    expect(output).toContain("baseline: incomplete");
    expect(output).toContain("baseline: failed");
    dom.window.close();
  });

  it("resets translated fixture content and mutation tally before each trial", async () => {
    const dom = createPage();
    const { window } = dom;
    const start = window.document.getElementById("start-trial");
    const finish = window.document.getElementById("finish-trial");
    const outcome = window.document.getElementById("outcome");
    const tick = () => new Promise((resolve) => window.setTimeout(resolve, 0));
    start.click();
    emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: window.performance.now() });
    let units = [...window.document.querySelectorAll("#fixture-root > p")];
    units[0].textContent = "changed one";
    units[1].textContent = "changed two";
    await tick();
    outcome.value = "partial";
    finish.click();
    start.click();
    emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: window.performance.now() });
    units = [...window.document.querySelectorAll("#fixture-root > p")];
    expect(units).toHaveLength(8);
    expect(units[0].textContent).toBe("Selectable Small text unit 1.");
    units[0].firstChild.data = "second run change";
    await tick();
    outcome.value = "successful";
    finish.click();
    const records = JSON.parse(window.localStorage.getItem(key));
    expect(records.map((record) => record.mutatedUnitCount)).toEqual([2, 1]);
    expect(records.map((record) => record.status)).toEqual(["partial", "successful"]);
    dom.window.close();
  });

  it("marks unreported trials incomplete, excludes controls from targets, and serves only allowlisted files", async () => {
    const dom = createPage();
    const { window } = dom;
    window.document.getElementById("start-trial").click();
    expect(window.document.getElementById("start-trial").disabled).toBe(true);
    window.dispatchEvent(new window.Event("pagehide"));
    expect(JSON.parse(window.localStorage.getItem(key))[0].status).toBe("incomplete");
    expect(window.document.querySelectorAll("#fixture > [data-target]")).toHaveLength(1);
    dom.window.close();
    const fixture = await startServer();
    try {
      expect((await fetch(fixture.url)).status).toBe(200);
      expect((await fetch(new NodeURL("./benchmark.js", fixture.url))).status).toBe(200);
      expect((await fetch(new NodeURL("../README.md", fixture.url))).status).toBe(404);
    } finally { await fixture.close(); }
    expect(fixture.server.listening).toBe(false);
  });

  it("uses a new export schema for metadata and trial types", () => {
    expect(key).toBe("translate-it-select-element-live-benchmark-v2");
    expect(script).toContain("schemaVersion: 4");
    expect(html).toContain('<option value="warm" selected>Warm</option>');
    expect(script).toContain("trialType:");
    expect(script).not.toContain("translate-it-select-element-live-benchmark-v1");
  });

  it("automates one trial through activation, click, terminal, cleanup, and persists the method", () => {
    const dom = createPage();
    const { window } = dom;
    const commands = [];
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      commands.push(command.action);
      if (command.action === "ACTIVATE_SELECT_ELEMENT_MODE") {
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, activated: true }),
        }));
        window.setTimeout(() => {
          emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: window.performance.now() });
          window.document.querySelector("#fixture-root > p").textContent = "translated fixture unit";
          emitProbe(window, "operation-terminal", { at: window.performance.now(), status: "partial" });
        }, 125);
      } else {
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, cleanupCompleted: true }),
        }));
      }
    });
    window.document.getElementById("run-trial").click();
    expect(window.document.getElementById("outcome").disabled).toBe(true);
    expect(window.document.getElementById("finish-trial").disabled).toBe(true);
    window.document.getElementById("outcome").value = "successful";
    window.document.getElementById("finish-trial").click();
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(0);
    return new Promise((resolve) => window.setTimeout(() => {
      expect(commands).toEqual(["ACTIVATE_SELECT_ELEMENT_MODE", "DEACTIVATE_SELECT_ELEMENT_MODE"]);
      expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([
        { executionMethod: "automated", status: "partial", terminalStatus: "partial", mutatedUnitCount: 1 },
      ]);
      dom.window.close();
      resolve();
    }, 150));
  });

  it("runs all 24 trials sequentially with a fresh fixture and confirmed cleanup each time", async () => {
    const dom = createPage([], installFakeTimers);
    const { window } = dom;
    const commands = [];
    const responses = [];
    const activationSequence = [];
    const roots = [];
    const cleanupOrder = [];
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      commands.push(command);
      if (command.action === "DEACTIVATE_SELECT_ELEMENT_MODE") {
        cleanupOrder.push(commands.at(-2)?.action === "ACTIVATE_SELECT_ELEMENT_MODE");
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, cleanupCompleted: true }),
        }));
        return;
      }
      const root = window.document.querySelector("#fixture-root");
      roots.push(root);
      activationSequence.push({
        fixture: window.document.getElementById("fixture-choice").value,
        type: window.document.getElementById("trial-type").value,
        progress: window.document.getElementById("automation-progress").textContent,
        trialId: root.getAttribute("data-translate-it-live-benchmark-trial"),
      });
      root.addEventListener("click", () => {
        emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: window.performance.now() });
        root.querySelector("p").textContent = "translated fixture unit";
        emitProbe(window, "operation-terminal", { at: window.performance.now(), status: "successful" });
      }, { once: true });
      window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
        detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, activated: true }),
      }));
    });
    window.document.addEventListener("translate-it:select-element-benchmark:command-response", (event) => responses.push(JSON.parse(event.detail)));

    window.document.getElementById("run-all").click();
    const expected = ["Small", "Medium", "Large", "Mixed HTML"].flatMap((fixture) => [
      { fixture, type: "warm-up", iteration: 1 },
      ...Array.from({ length: 5 }, (_, index) => ({ fixture, type: "warm", iteration: index + 1 })),
    ]);
    for (let index = 0; index < 24; index++) await window.advanceBenchmarkTimers(120);
    expect(activationSequence, `${JSON.parse(window.localStorage.getItem(key)).length} records; ${window.document.getElementById("automation-progress").textContent}; ${window.document.getElementById("trial-state").textContent}; ${JSON.stringify(responses)}`).toHaveLength(24);
    expect(activationSequence.map(({ fixture, type }) => ({ fixture, type }))).toEqual(expected.map(({ fixture, type }) => ({ fixture, type })));
    expect(activationSequence.map(({ progress }) => progress)).toEqual(expected.map(({ fixture, type, iteration }) => `${fixture} · ${type} · ${iteration}`));
    expect(new Set(roots).size).toBe(24);
    expect(new Set(activationSequence.map(({ trialId }) => trialId)).size).toBe(24);
    expect(commands.map(({ action }) => action)).toEqual(Array.from({ length: 24 }, () => [
      "ACTIVATE_SELECT_ELEMENT_MODE", "DEACTIVATE_SELECT_ELEMENT_MODE",
    ]).flat());
    expect(cleanupOrder).toEqual(Array(24).fill(true));
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(24);
    expect(JSON.parse(window.localStorage.getItem(key)).every((record) =>
      record.executionMethod === "automated" && record.status === "successful" && record.mutatedUnitCount === 1)).toBe(true);
    dom.window.close();
  });

  it("keeps automated and manual execution groups separate", () => {
    const dom = createPage([
      { fixture: "Small", label: "baseline", executionMethod: "manual", metadata: { configured: { model: "same" } } },
      { fixture: "Small", label: "candidate", executionMethod: "automated", metadata: { configured: { model: "same" } } },
    ]);
    expect(dom.window.document.querySelectorAll("#results section")).toHaveLength(8);
    expect(JSON.parse(dom.window.localStorage.getItem(key)).map((record) => record.executionMethod)).toEqual(["manual", "automated"]);
    dom.window.close();
  });

  it("ignores duplicate starts and stale activation replies, preserving activation failures", () => {
    const dom = createPage([], installFakeTimers);
    const { window } = dom;
    const commands = [];
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      commands.push(command);
      if (command.action === "DEACTIVATE_SELECT_ELEMENT_MODE") {
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, cleanupCompleted: true }),
        }));
      }
    });
    window.document.getElementById("run-trial").click();
    window.document.getElementById("run-all").click();
    expect(commands).toHaveLength(1);
    for (const response of [
      { requestId: "stale", action: "ACTIVATE_SELECT_ELEMENT_MODE", success: true, activated: true },
      { requestId: commands[0].requestId, action: commands[0].action, success: true, activated: false },
    ]) window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
      detail: JSON.stringify(response),
    }));
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([
      { executionMethod: "automated", status: "incomplete", terminalStatus: null },
    ]);
    expect(commands.map(({ action }) => action)).toEqual(["ACTIVATE_SELECT_ELEMENT_MODE", "DEACTIVATE_SELECT_ELEMENT_MODE"]);
    expect(window.document.getElementById("automation-progress").textContent).toBe("Automation stopped");
    dom.window.close();
  });

  it("persists an incomplete record and locks retries when cleanup is not confirmed", async () => {
    const dom = createPage();
    const { window } = dom;
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      window.setTimeout(() => {
        if (command.action === "ACTIVATE_SELECT_ELEMENT_MODE") {
          window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
            detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, activated: true }),
          }));
          return;
        }
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, cleanupCompleted: false }),
        }));
      }, 0);
    });
    window.document.addEventListener("translate-it:select-element-benchmark:command-response", (event) => {
      const response = JSON.parse(event.detail);
      if (response.action !== "ACTIVATE_SELECT_ELEMENT_MODE") return;
      window.setTimeout(() => {
        emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: window.performance.now() });
        emitProbe(window, "operation-terminal", { at: window.performance.now(), status: "failed" });
      }, 125);
    });
    window.document.getElementById("run-trial").click();
    await new Promise((resolve) => window.setTimeout(resolve, 160));
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([
      { executionMethod: "automated", status: "incomplete", terminalStatus: "failed" },
    ]);
    expect(window.document.getElementById("run-trial").disabled).toBe(true);
    expect(window.document.getElementById("clear").disabled).toBe(true);
    dom.window.close();
  });

  it.each(["activation", "selection"])("times out during %s, persists incomplete, and stops Run All", async (phase) => {
    const dom = createPage([], installFakeTimers);
    const { window } = dom;
    const commands = [];
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      commands.push(command.action);
      if (command.action === "DEACTIVATE_SELECT_ELEMENT_MODE") {
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, cleanupCompleted: true }),
        }));
      } else if (phase === "selection") {
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, activated: true }),
        }));
      }
    });
    window.document.getElementById("run-all").click();
    if (phase === "selection") await window.advanceBenchmarkTimers(120);
    await window.advanceBenchmarkTimers(phase === "selection" ? 330120 : 330000);
    expect(commands).toEqual(["ACTIVATE_SELECT_ELEMENT_MODE", "DEACTIVATE_SELECT_ELEMENT_MODE"]);
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([
      { executionMethod: "automated", status: "incomplete", terminalStatus: null },
    ]);
    expect(window.document.getElementById("automation-progress").textContent).toBe("Automation stopped");
    dom.window.close();
  });

  it("stops Run All on user Stop and retains the current cancelled trial after cleanup", async () => {
    const dom = createPage([], installFakeTimers);
    const { window } = dom;
    const commands = [];
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      commands.push(command.action);
      if (command.action === "DEACTIVATE_SELECT_ELEMENT_MODE") {
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, cleanupCompleted: true }),
        }));
        return;
      }
      const root = window.document.querySelector("#fixture-root");
      root.addEventListener("click", () => {
        emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: window.performance.now() });
        emitProbe(window, "operation-terminal", { at: window.performance.now(), status: "cancelled" });
      }, { once: true });
      window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
        detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, activated: true }),
      }));
    });
    window.document.getElementById("run-all").click();
    window.document.getElementById("stop-automation").click();
    await window.advanceBenchmarkTimers(120);
    expect(commands).toEqual(["ACTIVATE_SELECT_ELEMENT_MODE", "DEACTIVATE_SELECT_ELEMENT_MODE"]);
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([
      { executionMethod: "automated", status: "cancelled", terminalStatus: "cancelled" },
    ]);
    expect(window.document.getElementById("stop-automation").disabled).toBe(true);
    expect(window.document.getElementById("automation-progress").textContent).toBe("Automation cancelled");
    dom.window.close();
  });

  it("halts automation on extension-ready and permits only a fresh manual fixture afterward", () => {
    const dom = createPage();
    const { window } = dom;
    const commands = [];
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => commands.push(JSON.parse(event.detail)));
    window.document.getElementById("run-all").click();
    const firstRoot = window.document.querySelector("#fixture-root");
    window.document.dispatchEvent(new window.Event("translate-it:select-element-benchmark:extension-ready"));
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([
      { executionMethod: "automated", status: "incomplete" },
    ]);
    expect(window.document.getElementById("run-all").disabled).toBe(true);
    expect(window.document.getElementById("start-trial").disabled).toBe(true);
    const fixtureChoice = window.document.getElementById("fixture-choice");
    fixtureChoice.value = "Medium";
    fixtureChoice.dispatchEvent(new window.Event("change"));
    expect(window.document.getElementById("run-all").disabled).toBe(false);
    window.document.getElementById("start-trial").click();
    expect(window.document.querySelector("#fixture-root")).not.toBe(firstRoot);
    expect(window.document.querySelector("#fixture-root").getAttribute("data-translate-it-live-benchmark-trial")).not.toBe(
      firstRoot.getAttribute("data-translate-it-live-benchmark-trial"),
    );
    expect(commands).toHaveLength(1);
    dom.window.close();
  });

  it("keeps an early automated acceptance locked until metadata and terminal both settle", () => {
    const dom = createPage([], installFakeTimers, false);
    const { window } = dom;
    const commands = [];
    let metadataRequest;
    window.document.addEventListener("translate-it:select-element-benchmark:metadata-request", (event) => {
      metadataRequest = JSON.parse(event.detail);
    });
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => commands.push(JSON.parse(event.detail)));
    window.document.getElementById("run-all").click();
    const trialId = window.document.querySelector("#fixture-root").getAttribute("data-translate-it-live-benchmark-trial");
    emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 2 });
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([{ status: "incomplete", executionMethod: "automated" }]);
    expect(window.document.getElementById("run-all").disabled).toBe(true);
    emitProbe(window, "operation-terminal", { at: 3, status: "successful" });
    expect(window.document.getElementById("run-trial").disabled).toBe(true);
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
      detail: JSON.stringify({ trialId, capturePhase: metadataRequest.capturePhase }),
    }));
    expect(window.document.getElementById("run-all").disabled).toBe(true);
    expect(window.document.getElementById("start-trial").disabled).toBe(true);
    const choice = window.document.getElementById("fixture-choice");
    choice.value = "Medium";
    choice.dispatchEvent(new window.Event("change"));
    expect(window.document.getElementById("run-all").disabled).toBe(false);
    expect(commands).toEqual([]);
    dom.window.close();
  });

  it("retains the unresolved lock when automated acceptance arrives after metadata timeout", async () => {
    const dom = createPage([], installFakeTimers, false);
    const { window } = dom;
    let request;
    window.document.addEventListener("translate-it:select-element-benchmark:metadata-request", (event) => {
      request = JSON.parse(event.detail);
    });
    window.document.getElementById("run-all").click();
    const trialId = window.document.querySelector("#fixture-root").getAttribute("data-translate-it-live-benchmark-trial");
    await window.advanceBenchmarkTimers(2500);
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([{ status: "incomplete", executionMethod: "automated" }]);
    expect(window.document.getElementById("run-all").disabled).toBe(true);
    emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 2 });
    expect(window.document.getElementById("start-trial").disabled).toBe(true);
    expect(window.document.getElementById("run-all").disabled).toBe(true);
    emitProbe(window, "operation-terminal", { at: 3, status: "successful" });
    expect(window.document.getElementById("run-trial").disabled).toBe(true);
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
      detail: JSON.stringify({ trialId, capturePhase: request.capturePhase }),
    }));
    expect(window.document.getElementById("run-all").disabled).toBe(true);
    expect(window.document.getElementById("start-trial").disabled).toBe(true);
    const choice = window.document.getElementById("fixture-choice");
    choice.value = "Medium";
    choice.dispatchEvent(new window.Event("change"));
    expect(window.document.getElementById("run-all").disabled).toBe(false);
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(1);
    dom.window.close();
  });

  it("releases automation when late metadata settles without an accepted click", async () => {
    const dom = createPage([], installFakeTimers, false);
    const { window } = dom;
    let request;
    const commands = [];
    window.document.addEventListener("translate-it:select-element-benchmark:metadata-request", (event) => {
      request = JSON.parse(event.detail);
    });
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => commands.push(JSON.parse(event.detail)));
    window.document.getElementById("run-all").click();
    await window.advanceBenchmarkTimers(2500);
    expect(window.document.getElementById("run-all").disabled).toBe(true);
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:configured-metadata", {
      detail: JSON.stringify({ trialId: request.trialId, capturePhase: request.capturePhase }),
    }));
    expect(commands).toEqual([]);
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([{ status: "incomplete", executionMethod: "automated" }]);
    expect(window.document.getElementById("run-trial").disabled).toBe(false);
    expect(window.document.getElementById("run-all").disabled).toBe(false);
    expect(window.document.getElementById("start-trial").disabled).toBe(false);
    dom.window.close();
  });

  it("does not let the former 30-second deadline interrupt later Run All trials", async () => {
    const dom = createPage([], installFakeTimers);
    const { window } = dom;
    const commands = [];
    let activations = 0;
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      commands.push(command.action);
      if (command.action === "DEACTIVATE_SELECT_ELEMENT_MODE") {
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, cleanupCompleted: true }),
        }));
      } else {
        activations++;
        if (activations === 1) {
          const root = window.document.querySelector("#fixture-root");
          root.addEventListener("click", () => {
            emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 2 });
            emitProbe(window, "operation-terminal", { at: 3, status: "successful" });
          }, { once: true });
          window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
            detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, activated: true }),
          }));
        }
      }
    });
    window.document.getElementById("run-all").click();
    await window.advanceBenchmarkTimers(120);
    expect(activations).toBe(2);
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(1);
    await window.advanceBenchmarkTimers(31000);
    expect(activations).toBe(2);
    expect(commands.filter((action) => action === "DEACTIVATE_SELECT_ELEMENT_MODE")).toHaveLength(1);
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(1);
    dom.window.close();
  });

  it("ignores queued stale automation callbacks after extension-ready reload", async () => {
    const dom = createPage([], installFakeTimers);
    const { window } = dom;
    const commands = [];
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      commands.push(command);
      if (command.action === "ACTIVATE_SELECT_ELEMENT_MODE") window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
        detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, activated: true }),
      }));
    });
    window.document.getElementById("run-trial").click();
    window.document.dispatchEvent(new window.Event("translate-it:select-element-benchmark:extension-ready"));
    await window.runClearedBenchmarkTimers();
    await window.advanceBenchmarkTimers(1000);
    expect(commands.map(({ action }) => action)).toEqual(["ACTIVATE_SELECT_ELEMENT_MODE"]);
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(1);
    dom.window.close();
  });

  it("accepts a successful translation after 31 seconds before the 330-second watchdog", async () => {
    const dom = createPage([], installFakeTimers);
    const { window } = dom;
    const commands = [];
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      commands.push(command.action);
      if (command.action === "DEACTIVATE_SELECT_ELEMENT_MODE") window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
        detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, cleanupCompleted: true }),
      }));
      else {
        const root = window.document.querySelector("#fixture-root");
        root.addEventListener("click", () => emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 2 }), { once: true });
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, activated: true }),
        }));
      }
    });
    window.document.getElementById("run-trial").click();
    await window.advanceBenchmarkTimers(120);
    await window.advanceBenchmarkTimers(31000);
    expect(commands).toEqual(["ACTIVATE_SELECT_ELEMENT_MODE"]);
    emitProbe(window, "operation-terminal", { at: 31002, status: "successful" });
    expect(commands).toEqual(["ACTIVATE_SELECT_ELEMENT_MODE", "DEACTIVATE_SELECT_ELEMENT_MODE"]);
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([{ status: "successful", terminalStatus: "successful" }]);
    dom.window.close();
  });

  it("clears automation timers on pagehide without dispatching late cleanup", async () => {
    const dom = createPage([], installFakeTimers);
    const { window } = dom;
    const commands = [];
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => commands.push(JSON.parse(event.detail)));
    window.document.getElementById("run-trial").click();
    window.dispatchEvent(new window.Event("pagehide"));
    await window.runClearedBenchmarkTimers();
    expect(commands.map(({ action }) => action)).toEqual(["ACTIVATE_SELECT_ELEMENT_MODE"]);
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([{ status: "incomplete" }]);
    dom.window.close();
  });

  it("waits for terminal after successful cleanup when cleanup arrives first", async () => {
    const dom = createPage([], installFakeTimers);
    const { window } = dom;
    const commands = [];
    let cleanup;
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      commands.push(command);
      if (command.action === "ACTIVATE_SELECT_ELEMENT_MODE") {
        const root = window.document.querySelector("#fixture-root");
        root.addEventListener("click", () => emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 2 }), { once: true });
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, activated: true }),
        }));
      } else cleanup = command;
    });
    window.document.getElementById("run-trial").click();
    await window.advanceBenchmarkTimers(120);
    await window.advanceBenchmarkTimers(330000);
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
      detail: JSON.stringify({ requestId: cleanup.requestId, action: cleanup.action, success: true, cleanupCompleted: true }),
    }));
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(0);
    expect(window.document.getElementById("run-trial").disabled).toBe(true);
    expect(commands.filter(({ action }) => action === "DEACTIVATE_SELECT_ELEMENT_MODE")).toHaveLength(1);
    emitProbe(window, "operation-terminal", { at: 330122, status: "successful" });
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([{ status: "incomplete", terminalStatus: "successful" }]);
    expect(window.document.getElementById("run-trial").disabled).toBe(false);
    dom.window.close();
  });

  it("does not duplicate cleanup or overwrite timeout status when terminal arrives during cleanup", async () => {
    const dom = createPage([], installFakeTimers);
    const { window } = dom;
    const commands = [];
    let cleanup;
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      commands.push(command);
      if (command.action === "ACTIVATE_SELECT_ELEMENT_MODE") {
        const root = window.document.querySelector("#fixture-root");
        root.addEventListener("click", () => emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 2 }), { once: true });
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, activated: true }),
        }));
      } else cleanup = command;
    });
    window.document.getElementById("run-trial").click();
    await window.advanceBenchmarkTimers(120);
    await window.advanceBenchmarkTimers(330000);
    expect(cleanup).toBeTruthy();
    emitProbe(window, "operation-terminal", { at: 330121, status: "successful" });
    expect(commands.filter(({ action }) => action === "DEACTIVATE_SELECT_ELEMENT_MODE")).toHaveLength(1);
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(0);
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
      detail: JSON.stringify({ requestId: cleanup.requestId, action: cleanup.action, success: true, cleanupCompleted: true }),
    }));
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([{ status: "incomplete", terminalStatus: "successful" }]);
    expect(window.document.getElementById("run-trial").disabled).toBe(false);
    dom.window.close();
  });

  it("keeps retries locked after cleanup failure despite a later terminal event", async () => {
    const dom = createPage([], installFakeTimers);
    const { window } = dom;
    let cleanup;
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      if (command.action === "ACTIVATE_SELECT_ELEMENT_MODE") {
        const root = window.document.querySelector("#fixture-root");
        root.addEventListener("click", () => emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 2 }), { once: true });
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, activated: true }),
        }));
      } else cleanup = command;
    });
    window.document.getElementById("run-trial").click();
    await window.advanceBenchmarkTimers(120);
    await window.advanceBenchmarkTimers(330000);
    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
      detail: JSON.stringify({ requestId: cleanup.requestId, action: cleanup.action, success: false, cleanupCompleted: false }),
    }));
    emitProbe(window, "operation-terminal", { at: 330121, status: "successful" });
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([{ status: "incomplete", terminalStatus: null }]);
    expect(window.document.getElementById("run-trial").disabled).toBe(true);
    expect(window.document.getElementById("run-all").disabled).toBe(true);
    window.document.dispatchEvent(new window.Event("translate-it:select-element-benchmark:extension-ready"));
    expect(window.document.getElementById("run-all").disabled).toBe(true);
    expect(window.document.getElementById("start-trial").disabled).toBe(true);
    const choice = window.document.getElementById("fixture-choice");
    choice.value = "Medium";
    choice.dispatchEvent(new window.Event("change"));
    expect(window.document.getElementById("run-trial").disabled).toBe(false);
    expect(window.document.getElementById("start-trial").disabled).toBe(false);
    dom.window.close();
  });

  it("requires each trial's own cleanup confirmation before advancing", async () => {
    const dom = createPage([], installFakeTimers);
    const { window } = dom;
    const commands = [];
    let secondCleanup;
    let activations = 0;
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      commands.push(command);
      if (command.action === "ACTIVATE_SELECT_ELEMENT_MODE") {
        activations++;
        const root = window.document.querySelector("#fixture-root");
        root.addEventListener("click", () => {
          emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 2 });
          if (activations === 1) emitProbe(window, "operation-terminal", { at: 3, status: "successful" });
        }, { once: true });
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, activated: true }),
        }));
      } else if (activations === 1) {
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, cleanupCompleted: true }),
        }));
      } else secondCleanup = command;
    });

    window.document.getElementById("run-all").click();
    await window.advanceBenchmarkTimers(120);
    expect(activations).toBe(2);
    await window.advanceBenchmarkTimers(120);
    emitProbe(window, "operation-terminal", { at: 242, status: "successful" });
    expect(secondCleanup).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(1);
    expect(activations).toBe(2);
    expect(window.document.getElementById("run-all").disabled).toBe(true);

    window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
      detail: JSON.stringify({
        requestId: secondCleanup.requestId,
        action: secondCleanup.action,
        success: true,
        cleanupCompleted: true,
      }),
    }));
    expect(JSON.parse(window.localStorage.getItem(key))).toHaveLength(2);
    expect(activations).toBe(3);
    dom.window.close();
  });

  it("keeps cleanup-unresolved locked after Stop and a late terminal event", async () => {
    const dom = createPage([], installFakeTimers);
    const { window } = dom;
    const commands = [];
    const trialId = () => window.document.querySelector("#fixture-root")
      .getAttribute("data-translate-it-live-benchmark-trial");
    window.document.addEventListener("translate-it:select-element-benchmark:command", (event) => {
      const command = JSON.parse(event.detail);
      commands.push(command);
      if (command.action === "ACTIVATE_SELECT_ELEMENT_MODE") {
        const root = window.document.querySelector("#fixture-root");
        root.addEventListener("click", () => emitProbe(window, "accepted-click", { clickTimeStamp: 1, acceptedAt: 2 }), { once: true });
        window.document.dispatchEvent(new window.CustomEvent("translate-it:select-element-benchmark:command-response", {
          detail: JSON.stringify({ requestId: command.requestId, action: command.action, success: true, activated: true }),
        }));
      }
    });
    window.document.getElementById("run-trial").click();
    await window.advanceBenchmarkTimers(120);
    await window.advanceBenchmarkTimers(330000);
    expect(commands.map(({ action }) => action)).toEqual(["ACTIVATE_SELECT_ELEMENT_MODE", "DEACTIVATE_SELECT_ELEMENT_MODE"]);
    await window.advanceBenchmarkTimers(330000);
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([{ status: "incomplete", terminalStatus: null }]);

    window.document.getElementById("stop-automation").click();
    emitProbe(window, "operation-terminal", { trialId: trialId(), at: 660121, status: "successful" });
    expect(window.document.getElementById("run-trial").disabled).toBe(true);
    expect(window.document.getElementById("run-all").disabled).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(key))).toMatchObject([{ status: "incomplete", terminalStatus: null }]);

    window.document.dispatchEvent(new window.Event("translate-it:select-element-benchmark:extension-ready"));
    expect(window.document.getElementById("run-all").disabled).toBe(true);
    const choice = window.document.getElementById("fixture-choice");
    choice.value = "Medium";
    choice.dispatchEvent(new window.Event("change"));
    expect(window.document.getElementById("run-trial").disabled).toBe(false);
    dom.window.close();
  });
});
