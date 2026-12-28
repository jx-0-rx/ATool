#!/usr/bin/env node
// Offline contract test for ATool's Desktop (Rune) plugin.
// Copies app/gui into a temporary CommonJS package (app/package.json is ESM),
// loads init.js with stub @opencode/plugin + @opencode/ui modules and mock host
// services, then exercises RPC refresh, mode switching, quota math, task-plan
// flip/clear, preferences, panel/home/settings renders, commands and disposal.

const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "..", "..");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "atool-gui-"));
const appGui = path.join(tempRoot, "gui");
fs.cpSync(path.join(repoRoot, "app", "gui"), appGui, { recursive: true });
fs.writeFileSync(path.join(appGui, "package.json"), '{"type":"commonjs"}\n', "utf8");
process.on("exit", () => {
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch {}
});

// ---------- fake @opencode/ui ----------
function mergeProps(args) {
  const out = {};
  for (const arg of args) {
    if (arg && typeof arg === "object") Object.assign(out, arg);
  }
  return out;
}
const ui = {};
for (const name of ["box", "row", "col", "frame", "spacer", "divider", "text", "rich", "icon", "image", "metric", "shimmer", "keybind", "button", "iconButton", "switch", "checkbox", "radio", "field", "select", "segmented", "loader", "progressCircle", "progressBar", "tabs", "collapsible", "slider", "pill", "badge", "settingsRow", "settingsList", "tooltip"]) {
  ui[name] = function (...args) {
    if (name === "icon") return { kind: "icon", name: args[0], props: mergeProps(args.slice(1)), children: [] };
    if (name === "text" || name === "shimmer") return { kind: name, text: args[0], props: mergeProps(args.slice(1)), children: [] };
    if (name === "metric" || name === "progressBar" || name === "badge" || name === "pill" || name === "button" || name === "switch" || name === "segmented" || name === "select" || name === "iconButton" || name === "loader" || name === "divider") {
      return { kind: name, props: mergeProps(args), children: [] };
    }
    if (name === "settingsRow") return { kind: name, props: args[0] || {}, children: args[1] ? [args[1]] : [] };
    if (name === "settingsList") return { kind: name, props: args[0] || {}, children: Array.isArray(args[1]) ? args[1] : [] };
    // layout / content containers
    let props, children;
    if (Array.isArray(args[1])) {
      props = args[0] || {};
      children = args[1];
    } else {
      props = mergeProps(args.slice(0, -1));
      children = Array.isArray(args[args.length - 1]) ? args[args.length - 1] : [];
    }
    return { kind: name, props: props, children: children.filter(Boolean) };
  };
}
ui.hex = (value) => value;

const pluginStub = { defineWindow: (setup) => ({ setup }) };

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "@opencode/plugin") return pluginStub;
  if (request === "@opencode/ui") return ui;
  return originalLoad.apply(this, arguments);
};

// ---------- fake host ----------
function createSignal() {
  const listeners = new Set();
  let version = 0;
  return {
    Connect(fn) { listeners.add(fn); return { Disconnect() { listeners.delete(fn); } }; },
    Fire(...args) { version += 1; for (const fn of [...listeners]) fn(...args); },
    Version() { return version; },
    listenerCount() { return listeners.size; },
  };
}
function createStoreValue(initial) {
  let value = initial;
  let version = 0;
  const changed = createSignal();
  return {
    Get() { return value; },
    Set(next) { value = next; version += 1; changed.Fire(next); },
    Version() { return version; },
    Changed: changed,
  };
}
function makeEvent() {
  const event = { preventDefault() {}, stopPropagation() {} };
  return event;
}

const fixtures = {
  mode: { transport: "direct" },
  usage: {
    groups: [
      {
        name: "Gemini Models",
        buckets: [
          { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining: 0.741940677165985, resetAt: new Date(Date.now() + 5 * 86400_000 + 3600_000 * 4).toISOString() },
          { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining: 0.72174608707428, resetAt: new Date(Date.now() + 3600_000 * 2 + 60_000 * 15).toISOString() },
        ],
      },
      {
        name: "Claude and GPT models",
        buckets: [
          { id: "claude-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining: 0, resetAt: new Date(Date.now() + 3600_000 * 6).toISOString() },
          { id: "claude-5h", name: "Five Hour Limit Remaining", window: "5h", remaining: 1, resetAt: "", disabled: true },
        ],
      },
    ],
    sessions: [
      {
        sessionID: "ses_1",
        kind: "primary",
        transport: "direct",
        modelID: "gemini-4-neon",
        variant: "high",
        contextUsed: 271698,
        contextSize: 1048576,
        contextPercent: 25.91,
        inputTokens: 271649,
        cacheReadInputTokens: 269394,
        cacheWriteInputTokens: 0,
        outputTokens: 49,
        reasoningTokens: 19,
        totalTokens: 271698,
        cacheHitPercent: 99.17,
        costUsd: 0.047,
        cumulative: { turns: 76, totalTokens: 3300000, costUsd: 1.55 },
        turns: 76,
        recentTurns: [],
      },
    ],
  },
  status: { connected: false, modelCount: 8, binary: "C:/Tools/agy/bin/agy.exe", agyVersion: "1.6.2", transport: "direct" },
  catalog: { models: [{ id: "gemini-4-neon", name: "Gemini Neon", variants: ["low", "medium", "high", "xhigh"], defaultVariant: "medium" }, { id: "claude-opus-5-5", name: "Claude Opus 5.5", variants: ["low"], defaultVariant: "low" }] },
  updateInfo: { currentVersion: "0.5.1", installedVersion: "0.5.1", previousVersion: "0.4.1", rollbackAvailable: true, logPath: "C:/Tools/atool.log", stateFile: "C:/Tools/atool-state.json", backupDir: "C:/Tools/backups" },
  taskMode: { transport: "direct", effective: "direct", plan: "", pending: "", sessionID: "ses_1", active: false },
  setMode: null,
  setTaskMode: null,
  reloadModels: { modelCount: 8 },
  checkUpdate: { currentVersion: "0.5.1", latestVersion: "0.5.2", updateAvailable: true, releaseName: "ATool v0.5.2", releaseUrl: "https://github.com/jx-0-rx/ATool/releases/tag/v0.5.2" },
  downloadUpdate: { downloaded: true, cached: false, currentVersion: "0.5.1", latestVersion: "0.5.2", installedVersion: "0.5.1", archiveName: "atool-0.5.2.zip" },
  installUpdate: { updated: true, currentVersion: "0.5.1", latestVersion: "0.5.2", installedVersion: "0.5.2", reloadRequired: true, previousVersion: "0.5.1" },
  rollbackUpdate: { rolledBack: true, fromVersion: "0.5.2", installedVersion: "0.4.1", reloadRequired: true },
  releaseNotes: {
    releases: [
      { tag: "v0.5.2", version: "0.5.2", name: "ATool v0.5.2", url: "https://github.com/jx-0-rx/ATool/releases/tag/v0.5.2", publishedAt: "2026-12-21T00:00:00Z", prerelease: false, notes: "Big release with Desktop updates." },
      { tag: "v0.5.1", version: "0.5.1", name: "ATool v0.5.1", url: "https://github.com/jx-0-rx/ATool/releases/tag/v0.5.1", publishedAt: "2026-12-20T00:00:00Z", prerelease: false, notes: "Previous release." },
    ],
  },
  readUpdateLog: { path: "C:/Tools/atool.log", content: "log line one\nlog line two\n" },
  openUpdateLog: { opened: true, path: "C:/Tools/atool.log" },
  uninstallAtool: { removed: true, configPath: "C:/cfg/opencode.json", cliPath: "C:/cfg/cli.json", installDir: "C:/cfg/antigravity-local", reloadRequired: true, removedFiles: [] },
  sessionSync: { enabled: false, scope: "off", stores: [], overwrite: false, links: 1, paused: 0, watcher: false, baselineAt: 0, updatedAt: 1797800000000 },
  sessions: {
    total: 2,
    sessions: [
      { id: "conv-1", store: "antigravity-cli", title: "Demo chain", preview: "Build a game", stepCount: 4, updatedAt: 1797900000000, workspace: "C:/proj" },
      { id: "conv-2", store: "antigravity", title: "Second chat", preview: "Hello", stepCount: 2, updatedAt: 1797800000000, workspace: "C:/other" },
    ],
  },
  importSession: { sessionID: "ses_imported", title: "Demo chain", userMessages: 2, assistantMessages: 3, toolCalls: 1, toolResults: 1, skippedSteps: 0, warnings: [] },
  orchestrator: {
    current: { plannerLabel: "", executorLabel: "", plannerModelID: "", plannerEffort: "", executorModelID: "", executorEffort: "" },
    candidates: [
      { id: "gemini-4-neon", name: "Gemini Neon", label: "Gemini 4 Neon", variants: ["low", "medium", "high", "xhigh"], defaultVariant: "medium" },
      { id: "gemini-4-carbon", name: "Gemini Carbon", label: "Gemini 4 Carbon", variants: ["low", "medium", "high"], defaultVariant: "medium" },
      { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", label: "Claude Sonnet 5.5", variants: ["low", "medium", "high"], defaultVariant: "medium" },
    ],
  },
  quotaReport: { posted: 4 },
  intro: {
    shown: false,
    body: "ATool v0.6.4 - local hub for OpenCode, Google Antigravity, Claude Code and Codex.\n\nUse /use in Claude Code, the Claude app, Remote Control and Antigravity. Node.js 18+ is the only hard requirement; agy is optional.\n\n★ Star ATool on GitHub: https://github.com/jx-0-rx/ATool",
  },
  openRepository: { opened: false, url: "https://github.com/jx-0-rx/ATool" },
};
const rpcCalls = [];
let rpcOverrides = {};
function rpcResult(method, input) {
  if (rpcOverrides[method]) return rpcOverrides[method](input);
  if (method === "setMode") {
    fixtures.mode = { transport: input.transport };
    fixtures.taskMode = { transport: input.transport, effective: input.transport, plan: "", pending: "", sessionID: "ses_1", active: false };
    return { ok: true, json: { output: { transport: input.transport, modelCount: 8 } } };
  }
  if (method === "setTaskMode") {
    const globalTransport = fixtures.mode.transport;
    if (!input.sessionID) {
      const pending = input.plan === "off" ? "" : input.plan;
      fixtures.taskMode = { ...fixtures.taskMode, pending };
      return { ok: true, json: { output: { transport: globalTransport, effective: globalTransport, plan: "", pending, sessionID: "", active: false } } };
    }
    if (input.plan === "off") fixtures.taskMode = { ...fixtures.taskMode, transport: globalTransport, effective: globalTransport, plan: "", pending: fixtures.taskMode.pending || "", sessionID: input.sessionID || "", active: false };
    else {
      const effective = input.plan.indexOf("acp->direct") === 0 ? "direct" : input.plan.indexOf("direct->acp") === 0 ? "acp" : input.plan.indexOf("acp") !== -1 && input.plan !== "acp->direct" ? "acp" : input.plan === "acp" ? "acp" : "direct";
      fixtures.taskMode = { ...fixtures.taskMode, transport: globalTransport, effective: effective, plan: input.plan, pending: fixtures.taskMode.pending || "", sessionID: input.sessionID || "", active: true };
    }
    return { ok: true, json: { output: fixtures.taskMode } };
  }
  if (method === "taskMode") return { ok: true, json: { output: fixtures.taskMode } };
  if (method === "markIntroShown") {
    fixtures.intro = { ...fixtures.intro, shown: true };
    return { ok: true, json: { output: { shown: true } } };
  }
  if (method === "checkUpdate") return { ok: true, json: { data: { output: fixtures.checkUpdate } } }; // alternate envelope
  if (method === "downloadUpdate") {
    fixtures.updateInfo = { ...fixtures.updateInfo, stagedVersion: fixtures.checkUpdate.latestVersion, stagedDownloadedAt: Date.now() };
    return { ok: true, json: { output: fixtures.downloadUpdate } };
  }
  if (method === "installUpdate") {
    fixtures.updateInfo = { ...fixtures.updateInfo, installedVersion: "0.5.2", currentVersion: "0.5.2", stagedVersion: undefined, rollbackAvailable: true, previousVersion: "0.5.1" };
    return { ok: true, json: { output: fixtures.installUpdate } };
  }
  if (method === "rollbackUpdate") {
    fixtures.updateInfo = { ...fixtures.updateInfo, installedVersion: "0.4.1", currentVersion: "0.4.1", rollbackAvailable: false, previousVersion: undefined, stagedVersion: undefined };
    return { ok: true, json: { output: fixtures.rollbackUpdate } };
  }
  if (method === "setOrchestrator") {
    const labelFor = { "gemini-4-neon": "Gemini 4 Neon", "gemini-4-carbon": "Gemini 4 Carbon", "claude-sonnet-5-5": "Claude Sonnet 5.5" };
    const cap = (value) => String(value || "medium").charAt(0).toUpperCase() + String(value || "medium").slice(1);
    const plannerLabel = `${labelFor[input.plannerModelID] || input.plannerModelID} (${cap(input.plannerEffort)})`;
    const executorLabel = `${labelFor[input.executorModelID] || input.executorModelID} (${cap(input.executorEffort)})`;
    fixtures.orchestrator = {
      ...fixtures.orchestrator,
      current: {
        plannerLabel,
        executorLabel,
        plannerModelID: input.plannerModelID,
        plannerEffort: input.plannerEffort || "medium",
        executorModelID: input.executorModelID,
        executorEffort: input.executorEffort || "medium",
      },
    };
    return { ok: true, json: { output: { planner: plannerLabel, executor: executorLabel, written: true } } };
  }
  if (method === "setSessionSync") {
    const scope = typeof input.scope === "string" ? input.scope : fixtures.sessionSync.scope;
    const storeMap = { off: [], cli: ["antigravity-cli"], app: ["antigravity"], all: ["antigravity-cli", "antigravity"] };
    const enabled = scope !== "off";
    fixtures.sessionSync = {
      ...fixtures.sessionSync,
      enabled,
      scope,
      stores: storeMap[scope] || [],
      watcher: enabled,
      overwrite: typeof input.overwrite === "boolean" ? input.overwrite : fixtures.sessionSync.overwrite,
    };
    return { ok: true, json: { output: fixtures.sessionSync } };
  }
  return { ok: true, json: { output: fixtures[method] } };
}
const signals = {
  changed: null,
  routed: createSignal(),
  prefs: null,
  stores: {},
};
const services = {
  Server: {
    IsLive: () => true,
    RpcAsync: async (rpcId, method, input) => {
      assert.equal(rpcId, "antigravity-local");
      rpcCalls.push({ method, input });
      return rpcResult(method, input);
    },
    OnEvent: () => createSignal(),
    Connected: createSignal(),
  },
  Servers: { Changed: createSignal() },
  Sessions: { Routed: () => ({ id: "ses_1", directory: "C:/proj" }), RoutedChanged: signals.routed },
  Composer: { Submitted: createSignal() },
  Layout: {
    calls: [],
    OpenPanel(id) { this.calls.push(["panel", id]); },
    OpenSettings(id) { this.calls.push(["settings", id]); },
    PanelState(id) { return this.regionOpen === false ? "closed" : "visible"; },
    RegionOpen() { return this.regionOpen !== false; },
    SideWidth() { return 400; },
    Narrow() { return false; },
  },
  Store: {
    Value(name, initial) {
      const store = createStoreValue(initial);
      signals.stores[name] = store;
      if (name === "prefs") signals.prefs = store;
      return store;
    },
    Memory(name, initial) { return createStoreValue(initial); },
  },
  Toast: {
    calls: [],
    Success(title, description) { this.calls.push(["success", title, description]); },
    Error(title, description) { this.calls.push(["error", title, description]); },
    Info(title, description) { this.calls.push(["info", title, description]); },
  },
  Popover: {
    closed: 0,
    opened: [],
    openId: null,
    Close() { this.closed += 1; this.openId = null; },
    Open(spec) {
      this.opened.push(spec);
      // Simulate the Rune host: an anchorKey from a slot root does not resolve;
      // point-anchored opens (x/y) succeed.
      if (Number.isFinite(spec.x) && Number.isFinite(spec.y)) this.openId = spec.id;
    },
    Toggle(spec) { if (this.openId === spec.id) this.Close(); else this.Open(spec); },
    IsOpen(id) { return this.openId === id; },
  },
  Dialog: {
    calls: [],
    alerts: [],
    result: true,
    ConfirmAsync(spec) { this.calls.push(spec); return Promise.resolve(this.result); },
    AlertAsync(spec) { this.alerts.push(spec); return Promise.resolve(); },
  },
  Tabs: {
    opened: [],
    Open(spec) { this.opened.push(spec); return spec && spec.sessionId ? "tab-" + spec.sessionId : null; },
  },
  System: { opened: [], OpenExternal(url) { this.opened.push(url); } },
};

const contributions = { popovers: {}, slots: {} };
const contributionLog = [];
const ctx = {
  options: {},
  CreateSignal() { return createSignal(); },
  GetService(name) {
    if (!services[name]) throw new Error("missing service " + name);
    return services[name];
  },
  AddTitlebarItem(spec) { contributions.titlebar = spec; contributionLog.push(["titlebar", spec.id]); return { Withdraw() {}, Refresh() {} }; },
  AddComposerPill(spec) { contributions.pill = spec; contributionLog.push(["pill", spec.id]); return { Withdraw() {}, Refresh() {} }; },
  AddPopover(spec) { contributions.popovers[spec.id] = spec; contributionLog.push(["popover", spec.id]); return { Withdraw() {}, Refresh() {} }; },
  AddPanel(spec) { contributions.panel = spec; contributionLog.push(["panel", spec.id]); return { Withdraw() {}, Refresh() {} }; },
  AddSlot(spec) {
    if (spec.at === "home.main") contributions.slot = spec;
    if (spec.at === "composer.toolbar") contributions.composerSlot = spec;
    contributions.slots[spec.id] = spec;
    contributionLog.push(["slot", spec.id]);
    return { Withdraw() {}, Refresh() {} };
  },
  AddSettingsPage(spec) { contributions.settings = spec; contributionLog.push(["settings", spec.id]); return { Withdraw() {}, Refresh() {} }; },
  AddCommand(spec) { (contributions.commands = contributions.commands || []).push(spec); contributionLog.push(["command", spec.id]); return { Withdraw() {}, Refresh() {} }; },
  Disposing: createSignal(),
};
let scheduled = [];
globalThis.task = {
  delay(seconds, callback) {
    const handle = { seconds, callback, cancelled: false, cancel() { this.cancelled = true; } };
    scheduled.push(handle);
    return handle;
  },
  cancel(handle) { if (handle) handle.cancelled = true; },
  spawn(callback) { return Promise.resolve().then(callback); },
  defer(callback) { callback(); },
};

// fake view
function makeView() {
  return {
    dark: true,
    reducedMotion: false,
    Handler(fn) { return fn; },
    Memo(key, version, build) { return build(); },
  };
}
function flatten(node, out = []) {
  if (!node || typeof node !== "object") return out;
  out.push(node);
  for (const child of node.children || []) flatten(child, out);
  return out;
}
function allText(node) {
  return flatten(node).map((n) => (n.kind === "text" ? String(n.text) : n.kind === "button" || n.kind === "badge" || n.kind === "pill" || n.kind === "metric" ? String(n.props.text || "") : n.kind === "settingsList" || n.kind === "settingsRow" ? String((n.props.title || "") + " " + (n.props.description || "")) : "")).filter(Boolean).join("\n");
}
function findButton(node, text) {
  return flatten(node).find((n) => n.kind === "button" && n.props.text === text);
}
function findSwitch(node, key) {
  return flatten(node).find((n) => n.kind === "switch" && n.props.key === key);
}
function findSegmented(node, key) {
  return flatten(node).find((n) => n.kind === "segmented" && n.props.key === key);
}
function findSelect(node, key) {
  return flatten(node).find((n) => n.kind === "select" && n.props.key === key);
}
function composerNode(props) {
  return contributions.composerSlot.render(
    makeView(),
    Object.assign({ sessionId: "ses_1", directory: "C:/proj", compact: false }, props || {})
  );
}
function composerButton(props) {
  const node = composerNode(props);
  return node ? flatten(node).find((n) => n.props && n.props.key === "atool-composer-button") : undefined;
}
function composerLabel(props) {
  const node = composerButton(props);
  return node ? allText(node).trim() : "";
}
function composerMenu() {
  return contributions.popovers.menu.render(makeView(), { data: { sessionId: "ses_1", directory: "C:/proj" } });
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

(async () => {
  const plugin = require(path.join(appGui, "init.js"));
  assert.equal(typeof plugin.setup, "function");
  plugin.setup(ctx);

  // 1. Contributions registered
  assert.equal(contributions.titlebar.id, "status");
  assert.equal(contributions.titlebar.alwaysInTitlebar, true);
  assert.equal(contributions.composerSlot.at, "composer.toolbar");
  assert.equal(contributions.composerSlot.id, "composer-toolbar");
  assert.equal(contributions.pill.id, "mode");
  assert.ok(contributions.slots["window-metrics"], "window.overlay slot captures window size");
  assert.ok(contributions.popovers.menu && typeof contributions.popovers.menu.render === "function");
  assert.equal(contributions.popovers.menu.width, 360);
  assert.equal(contributions.pill.show({ sessionId: "ses_1" }), null, "above pill hidden when placement is inside");
  assert.equal(contributions.panel.id, "panel");
  assert.equal(contributions.panel.icon, "atool");
  assert.equal(contributions.slot.at, "home.main");
  assert.equal(contributions.settings.id, "settings");
  assert.equal(contributions.settings.entries.length, 14);
  assert.deepEqual(contributions.commands.map((c) => c.id), ["toggle", "refresh", "panel", "reload", "settings", "check-updates", "download-update", "install-update", "rollback-update", "post-quota", "intro"]);
  assert.equal(contributions.commands.find((c) => c.id === "intro").title, "ATool: Welcome intro");
  console.log("PASS 1 contributions registered");

  // 2. Initial refresh RPCs + summaries
  await flush();
  await flush();
  const initialMethods = rpcCalls.map((c) => c.method).sort();
  assert.deepEqual(initialMethods, ["catalog", "intro", "mode", "orchestrator", "sessionSync", "status", "taskMode", "updateInfo", "usage"]);
  assert.deepEqual(rpcCalls.find((c) => c.method === "taskMode").input, { sessionID: "ses_1" });
  const titlebar = contributions.titlebar.show();
  assert.equal(titlebar.label, "Direct · 74%");
  assert.equal(titlebar.icon, "atool");
  assert.match(titlebar.title, /Weekly quota: 74\.2% available, 25\.8% used/);
  const pill = composerButton();
  assert.equal(composerLabel(), "Direct · 74%");
  assert.equal(pill.props.role, "button");
  assert.equal(pill.props.onPress !== undefined, true);
  assert.ok(flatten(pill).some((n) => n.kind === "icon" && n.name === "atool"), "inline control uses the ATool icon");
  assert.match(pill.props.help, /Direct · 74% left/);
  // Window metrics come from the window.overlay slot; the popover uses the
  // composer box (draft/session width plus the open side region) so it sits
  // directly above the inline control in every layout.
  contributions.slots["window-metrics"].render(makeView(), { width: 1400, height: 900 });
  pill.props.onPress(makeEvent());
  assert.equal(services.Popover.opened.length, 1);
  assert.equal(services.Popover.opened[0].id, "menu");
  assert.equal(services.Popover.opened[0].anchorKey, undefined, "slot-root anchor keys are not resolved by Desktop 1.1.1");
  assert.equal(services.Popover.opened[0].data.sessionId, "ses_1");
  assert.equal(services.Popover.opened[0].x, 267, "popover is centred on the inline button in the split pane");
  assert.equal(services.Popover.opened[0].y, 499, "popover bottom sits just above the inline button");
  assert.equal(services.Popover.IsOpen("menu"), true);
  pill.props.onPress(makeEvent());
  assert.equal(services.Popover.IsOpen("menu"), false, "second press closes the open popover");
  assert.equal(services.Popover.closed, 1);
  services.Popover.closed = 0;
  services.Layout.regionOpen = false;
  pill.props.onPress(makeEvent());
  assert.equal(services.Popover.opened[1].x, 472, "without a side panel the popover follows the centred composer button");
  assert.equal(services.Popover.opened[1].y, 499);
  pill.props.onPress(makeEvent());
  services.Layout.regionOpen = true;
  services.Popover.closed = 0;
  assert.equal(composerLabel({ compact: true }), "Direct · 74%", "full content keeps mode and quota in compact composers");
  console.log("PASS 2 initial RPC refresh + titlebar/inline composer summaries");

  // 2b. One-time intro: automatic dialog once ever, with the GitHub star shortcut
  services.Dialog.calls.length = 0;
  services.Dialog.alerts.length = 0;
  services.System.opened.length = 0;
  const introTimers = scheduled.filter((t) => !t.cancelled && t.seconds === 1.4);
  assert.equal(introTimers.length, 1, "one auto intro timer is scheduled after the first refresh");
  introTimers[0].fired = true;
  introTimers[0].callback();
  await flush();
  await flush();
  assert.equal(services.Dialog.calls.length, 1, "auto intro opens the Welcome to ATool dialog");
  assert.equal(services.Dialog.calls[0].title, "Welcome to ATool");
  assert.match(services.Dialog.calls[0].body, /OpenCode, Google Antigravity, Claude Code and Codex/);
  assert.match(services.Dialog.calls[0].body, /Star ATool on GitHub/);
  assert.equal(services.Dialog.calls[0].confirmLabel, "★ Star ATool");
  assert.ok(rpcCalls.some((c) => c.method === "markIntroShown"), "server records that the intro was shown");
  assert.ok(services.System.opened.includes("https://github.com/jx-0-rx/ATool"), "the star button opens the repository");
  services.Dialog.calls.length = 0;
  await contributions.commands.find((c) => c.id === "intro").run();
  await flush();
  assert.equal(services.Dialog.calls.length, 1, "the palette reopens the intro");
  assert.equal(services.Dialog.calls[0].title, "Welcome to ATool");
  assert.match(services.Dialog.calls[0].body, /Star ATool on GitHub/);
  rpcCalls.length = 0;
  await contributions.commands.find((c) => c.id === "refresh").run();
  await flush();
  await flush();
  assert.equal(
    scheduled.filter((t) => !t.cancelled && !t.fired && t.seconds === 1.4).length,
    0,
    "intro is not scheduled again once shown"
  );
  assert.equal(rpcCalls.some((c) => c.method === "intro"), false, "the server marker stops further intro checks");
  console.log("PASS 2b one-time intro (once ever, star shortcut)");

  // 3. Panel render includes limits, features, session, provider, updates
  const panel = contributions.panel.render(makeView(), { sessionId: "ses_1", directory: "C:/proj", width: 380, height: 700, active: true, placement: "side" });
  const panelText = allText(panel);
  for (const needle of [
    "ATool", "Execution mode", "Direct", "ACP", "Limits & quota", "Weekly", "5-hour",
    "74.2%", "25.8%", "72.2%", "27.8%", "Available", "Consumed",
    "Quota buckets disabled on this plan: Claude and GPT models (5-hour).",
    "This session", "gemini-4-neon · high", "271.7k / 1.0M tokens · 25.91% used", "cache hit 99.2%",
    "$0.047", "cumulative $1.55", "76 turns",
    "Provider status", "8 available", "Gemini Neon", "Claude Opus 5.5", "agy version", "1.6.2", "gy.exe",
    "Updates", "Installed v0.5.1", "Rollback backup ready", "Previous v0.4.1", "Check for updates",
    "unofficial community project",
  ]) {
    assert.ok(panelText.includes(needle), "panel missing: " + needle + "\n" + panelText);
  }
  console.log("PASS 3 panel render (quota, session, provider, updates)");

  // 4. Pill popover render
  services.Popover.closed = 0;
  const menu = composerMenu();
  const menuText = allText(menu);
  for (const needle of ["ATool", "Direct", "ACP", "LIMITS & QUOTA", "74.2% left", "25.8% used", "72.2% left", "27.8% used", "Quota buckets disabled on this plan: Claude and GPT models (5-hour).", "Refresh", "Open panel", "Settings"]) {
    assert.ok(menuText.includes(needle), "pill menu missing: " + needle + "\n" + menuText);
  }
  // open panel button closes popover + opens panel
  await findButton(menu, "Open panel").props.onPress(makeEvent());
  assert.deepEqual(services.Layout.calls.at(-1), ["panel", "panel"]);
  assert.equal(services.Popover.closed, 1);
  console.log("PASS 4 pill popover render + open panel action");

  // 5. Toggle mode via titlebar (Direct -> ACP)
  rpcCalls.length = 0;
  await contributions.titlebar.run();
  await flush();
  const setModeCall = rpcCalls.find((c) => c.method === "setMode");
  assert.deepEqual(setModeCall.input, { transport: "acp" });
  assert.equal(contributions.titlebar.show().label, "ACP · 74%");
  assert.equal(composerLabel(), "ACP · 74%");
  assert.ok(services.Toast.calls.some((c) => c[0] === "success" && c[1] === "ATool mode" && /Switched to ACP/.test(c[2])));
  const panelAfter = allText(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }));
  assert.ok(panelAfter.includes("ACP"), "mode not updated in panel");
  console.log("PASS 5 toggle mode (Direct -> ACP) via titlebar + toast + refresh");

  // 6. Task override: active plan direct->acp with global direct; titlebar flips task plan instead of global mode
  fixtures.mode = { transport: "direct" };
  fixtures.taskMode = { transport: "direct", effective: "acp", plan: "direct->acp", pending: "", sessionID: "ses_1", active: true };
  await contributions.commands.find((c) => c.id === "refresh").run();
  await flush();
  assert.equal(contributions.titlebar.show().label, "ACP task · 74%");
  const taskMenu = allText(composerMenu());
  assert.ok(taskMenu.includes("Task override: Direct → ACP") && taskMenu.includes("Effective mode: ACP") && taskMenu.includes("Flip task plan") && taskMenu.includes("Clear override"), taskMenu);
  rpcCalls.length = 0;
  await contributions.titlebar.run();
  await flush();
  assert.deepEqual(rpcCalls.find((c) => c.method === "setTaskMode").input, { sessionID: "ses_1", plan: "acp->direct" });
  assert.equal(rpcCalls.some((c) => c.method === "setMode"), false, "titlebar should flip task plan, not setMode");
  assert.equal(fixtures.taskMode.plan, "acp->direct");
  // clear override via popover button
  const menuWithOverride = composerMenu();
  rpcCalls.length = 0;
  await findButton(menuWithOverride, "Clear override").props.onPress(makeEvent());
  await flush();
  assert.deepEqual(rpcCalls.find((c) => c.method === "setTaskMode").input, { sessionID: "ses_1", plan: "off" });
  assert.equal(contributions.titlebar.show().label, "Direct · 74%");
  console.log("PASS 6 task override display, flip and clear");

  // 6b. Task plan editor in the panel: session and next-task targets, handoff plans
  const planPanel = contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true });
  const planText = allText(planPanel);
  for (const needle of ["Task plan", "Apply to", "This session", "Next task", "Direct \u2194 ACP", "ACP \u2192 Direct"]) {
    assert.ok(planText.includes(needle), "task plan card missing: " + needle);
  }
  rpcCalls.length = 0;
  await findButton(planPanel, "Direct \u2194 ACP").props.onPress(makeEvent());
  await flush();
  assert.deepEqual(rpcCalls.find((c) => c.method === "setTaskMode").input, { sessionID: "ses_1", plan: "direct<->acp" });
  assert.equal(fixtures.taskMode.plan, "direct<->acp");
  findSegmented(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "task-target").props.onChange({ value: "next" });
  rpcCalls.length = 0;
  await findButton(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "ACP \u2192 Direct").props.onPress(makeEvent());
  await flush();
  assert.deepEqual(rpcCalls.find((c) => c.method === "setTaskMode").input, { plan: "acp->direct" });
  assert.equal(fixtures.taskMode.pending, "acp->direct");
  const nextPlanText = allText(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }));
  assert.ok(nextPlanText.includes("Next task: ACP \u2192 Direct"), nextPlanText.slice(0, 500));
  // clear both the session override and the pending next-task plan
  findSegmented(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "task-target").props.onChange({ value: "session" });
  rpcCalls.length = 0;
  await findButton(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "Off").props.onPress(makeEvent());
  await flush();
  assert.deepEqual(rpcCalls.find((c) => c.method === "setTaskMode").input, { sessionID: "ses_1", plan: "off" });
  findSegmented(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "task-target").props.onChange({ value: "next" });
  await findButton(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "Off").props.onPress(makeEvent());
  await flush();
  assert.equal(fixtures.taskMode.pending, "");
  findSegmented(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "task-target").props.onChange({ value: "session" });
  console.log("PASS 6b task plan editor (session + next task targets)");

  // 6c. Antigravity sessions card: sync scope, overwrite and import browser
  let sessionsPanel = contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true });
  let sessionsText = allText(sessionsPanel);
  for (const needle of ["Antigravity sessions", "Watch Antigravity stores", "Overwrite OpenCode mirrors", "Import a conversation", "Sync off"]) {
    assert.ok(sessionsText.includes(needle), "sessions card missing: " + needle + "\n" + sessionsText.slice(0, 2500));
  }
  rpcCalls.length = 0;
  findSegmented(sessionsPanel, "sync-scope").props.onChange({ value: "cli" });
  await flush();
  assert.deepEqual(rpcCalls.find((c) => c.method === "setSessionSync").input, { scope: "cli" });
  assert.equal(fixtures.sessionSync.enabled, true);
  assert.equal(fixtures.sessionSync.watcher, true);
  sessionsPanel = contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true });
  sessionsText = allText(sessionsPanel);
  assert.ok(sessionsText.includes("Watcher: running") && sessionsText.includes("Stores: CLI") && sessionsText.includes("Sync: CLI"), sessionsText.slice(0, 700));
  rpcCalls.length = 0;
  findSwitch(sessionsPanel, "sync-overwrite").props.onChange({ checked: true });
  await flush();
  assert.deepEqual(rpcCalls.find((c) => c.method === "setSessionSync").input, { overwrite: true });
  assert.equal(fixtures.sessionSync.overwrite, true);
  // list + import
  rpcCalls.length = 0;
  await findButton(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "Load sessions").props.onPress(makeEvent());
  await flush();
  assert.ok(rpcCalls.some((c) => c.method === "sessions" && c.input.limit === 15));
  let importPanel = contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true });
  let importText = allText(importPanel);
  assert.ok(importText.includes("Demo chain") && importText.includes("Second chat"), importText.slice(-600));
  services.Dialog.calls.length = 0;
  services.Tabs.opened.length = 0;
  rpcCalls.length = 0;
  await findButton(importPanel, "Import").props.onPress(makeEvent());
  await flush();
  assert.equal(services.Dialog.calls.length, 1, "import asks for confirmation");
  assert.deepEqual(rpcCalls.find((c) => c.method === "importSession").input, { id: "conv-1", store: "antigravity-cli", directory: "C:/proj" });
  assert.deepEqual(services.Tabs.opened.at(-1), { sessionId: "ses_imported" });
  assert.ok(services.Toast.calls.some((c) => c[0] === "success" && c[1] === "ATool import" && /Imported 2 user and 3 assistant/.test(c[2])));
  // restore sync off + overwrite off
  rpcCalls.length = 0;
  sessionsPanel = contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true });
  findSwitch(sessionsPanel, "sync-overwrite").props.onChange({ checked: false });
  await flush();
  findSegmented(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "sync-scope").props.onChange({ value: "off" });
  await flush();
  assert.equal(fixtures.sessionSync.scope, "off");
  assert.equal(fixtures.sessionSync.overwrite, false);
  console.log("PASS 6c Antigravity sessions card (sync scope, overwrite, import list + open tab)");

  // 6d. Orchestrator card: planner/executor model + effort selects, save and reset
  let orchPanel = contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true });
  let orchText = allText(orchPanel);
  for (const needle of ["Orchestrator", "Planner model", "Executor model", "Current: Planner not set", "Save orchestrator", "Not set"]) {
    assert.ok(orchText.includes(needle), "orchestrator card missing: " + needle + "\n" + orchText);
  }
  findSelect(orchPanel, "orch-planner-model").props.onChange({ value: "gemini-4-neon" });
  orchPanel = contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true });
  assert.equal(findSelect(orchPanel, "orch-planner-effort").props.value, "medium", "planner effort defaults to the model default");
  findSelect(orchPanel, "orch-planner-effort").props.onChange({ value: "high" });
  findSelect(orchPanel, "orch-executor-model").props.onChange({ value: "claude-sonnet-5-5" });
  orchPanel = contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true });
  assert.equal(findSelect(orchPanel, "orch-executor-effort").props.value, "medium");
  findSelect(orchPanel, "orch-executor-effort").props.onChange({ value: "high" });
  rpcCalls.length = 0;
  await findButton(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "Save orchestrator").props.onPress(makeEvent());
  await flush();
  assert.deepEqual(rpcCalls.find((c) => c.method === "setOrchestrator").input, {
    plannerModelID: "gemini-4-neon",
    plannerEffort: "high",
    executorModelID: "claude-sonnet-5-5",
    executorEffort: "high",
  });
  orchText = allText(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }));
  assert.ok(orchText.includes("Current: Planner Gemini 4 Neon (High)") && orchText.includes("Executor Claude Sonnet 5.5 (High)"), orchText);
  assert.ok(services.Toast.calls.some((c) => c[0] === "success" && c[1] === "ATool orchestrator" && /Gemini 4 Neon \(High\)/.test(c[2])));
  // draft reset goes back to the saved state
  findSelect(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "orch-planner-model").props.onChange({ value: "gemini-4-carbon" });
  assert.equal(findSelect(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "orch-planner-model").props.value, "gemini-4-carbon");
  await findButton(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "Reset").props.onPress(makeEvent());
  assert.equal(findSelect(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "orch-planner-model").props.value, "gemini-4-neon");
  console.log("PASS 6d orchestrator card (planner/executor model + effort, save, reset)");

  // 7. Home card
  const home = contributions.slot.render(makeView(), { server: "local", directory: "C:/proj" });
  const homeText = allText(home);
  for (const needle of ["ATool", "v0.5.1", "agy 1.6.2", "Direct", "Ready", "Gemini Models", "Claude and GPT models", "74.2% left", "25.8% used", "72.2% left", "OpenCode, Antigravity, Claude Code and Codex", "Reload models", "Settings", "Docs"]) {
    assert.ok(homeText.includes(needle), "home card missing: " + needle + "\n" + homeText);
  }
  assert.ok(!homeText.includes("Star ATool"), "the Home card does not duplicate the intro's star shortcut");
  console.log("PASS 7 home welcome card render");

  // 8. Settings page + preferences
  const settings = contributions.settings.render(makeView(), {});
  const settingsText = allText(settings);
  for (const needle of [
    "ATool settings", "Desktop integration", "Titlebar status", "Titlebar content", "Composer pill",
    "Composer pill content", "Home welcome card", "Layout density", "Quota display", "Primary quota metric",
    "Quota precision", "Disabled buckets", "Refresh", "Auto-refresh", "Refresh interval", "ATool panel",
    "This session", "Provider status", "Updates", "Limits & quota", "About ATool", "Documentation", "GitHub repository",
  ]) {
    assert.ok(settingsText.includes(needle), "settings missing: " + needle);
  }
  const sw = findSwitch(settings, "pref-showTitlebar");
  assert.equal(sw.props.checked, true);
  sw.props.onChange({ checked: false });
  assert.equal(contributions.titlebar.show(), null);
  assert.equal(signals.prefs.Get().showTitlebar, false);
  findSwitch(contributions.settings.render(makeView(), {}), "pref-showHomeCard").props.onChange({ checked: false });
  assert.equal(contributions.slot.render(makeView(), { server: "local" }), null);
  findSegmented(contributions.settings.render(makeView(), {}), "pref-composerPlacement").props.onChange({ value: "hidden" });
  assert.equal(composerNode(), null);
  assert.equal(contributions.pill.show({ sessionId: "ses_1" }), null, "hidden placement hides the above pill too");
  findSegmented(contributions.settings.render(makeView(), {}), "pref-composerPlacement").props.onChange({ value: "above" });
  assert.equal(composerNode(), null, "above placement removes the inline control");
  const abovePill = contributions.pill.show({ sessionId: "ses_1", directory: "C:/proj" });
  assert.equal(abovePill.label, "ATool · Direct · 74%");
  assert.equal(abovePill.icon, "atool");
  assert.equal(abovePill.tone, "accent");
  const aboveMenu = contributions.pill.renderMenu(makeView(), { sessionId: "ses_1", directory: "C:/proj" });
  assert.ok(allText(aboveMenu).includes("LIMITS & QUOTA"), "above placement keeps its host-framed popover menu");
  assert.equal(aboveMenu.props.fill, undefined, "host-framed menu does not draw a second card");
  // re-enable everything for the customization checks
  findSwitch(contributions.settings.render(makeView(), {}), "pref-showTitlebar").props.onChange({ checked: true });
  findSwitch(contributions.settings.render(makeView(), {}), "pref-showHomeCard").props.onChange({ checked: true });
  findSegmented(contributions.settings.render(makeView(), {}), "pref-composerPlacement").props.onChange({ value: "inside" });
  assert.ok(contributions.titlebar.show());
  assert.equal(contributions.pill.show({ sessionId: "ses_1" }), null);
  assert.ok(composerButton());
  assert.ok(contributions.slot.render(makeView(), { server: "local" }));
  console.log("PASS 8 settings page + Desktop integration preferences");

  // 9. Customization preferences: titlebar/pill content, quota metric/precision, disabled buckets, density, panel sections, interval
  findSegmented(contributions.settings.render(makeView(), {}), "pref-titlebarContent").props.onChange({ value: "mode" });
  assert.equal(contributions.titlebar.show().label, "Direct");
  findSegmented(contributions.settings.render(makeView(), {}), "pref-titlebarContent").props.onChange({ value: "quota" });
  assert.equal(contributions.titlebar.show().label, "74%");
  findSegmented(contributions.settings.render(makeView(), {}), "pref-titlebarContent").props.onChange({ value: "bogus" });
  assert.equal(contributions.titlebar.show().label, "Direct · 74%", "invalid titlebar content falls back to both");
  // Content options apply to both placements.
  findSegmented(contributions.settings.render(makeView(), {}), "pref-composerPlacement").props.onChange({ value: "above" });
  findSegmented(contributions.settings.render(makeView(), {}), "pref-pillContent").props.onChange({ value: "compact" });
  assert.equal(contributions.pill.show({ sessionId: "ses_1" }).label, "Direct · 74%");
  findSegmented(contributions.settings.render(makeView(), {}), "pref-pillContent").props.onChange({ value: "quota" });
  assert.equal(contributions.pill.show({ sessionId: "ses_1" }).label, "74%");
  findSegmented(contributions.settings.render(makeView(), {}), "pref-pillContent").props.onChange({ value: "icon" });
  assert.equal(contributions.pill.show({ sessionId: "ses_1" }).label, "");
  findSegmented(contributions.settings.render(makeView(), {}), "pref-pillContent").props.onChange({ value: "full" });
  assert.equal(contributions.pill.show({ sessionId: "ses_1" }).label, "ATool · Direct · 74%");
  findSegmented(contributions.settings.render(makeView(), {}), "pref-composerPlacement").props.onChange({ value: "inside" });
  assert.equal(composerLabel(), "Direct · 74%");

  findSegmented(contributions.settings.render(makeView(), {}), "pref-pillContent").props.onChange({ value: "compact" });
  assert.equal(composerLabel(), "Direct");
  findSegmented(contributions.settings.render(makeView(), {}), "pref-pillContent").props.onChange({ value: "quota" });
  assert.equal(composerLabel(), "74%");
  findSegmented(contributions.settings.render(makeView(), {}), "pref-pillContent").props.onChange({ value: "icon" });
  assert.equal(composerLabel(), "", "icon-only content hides the text label");
  assert.ok(flatten(composerButton()).some((n) => n.kind === "icon" && n.name === "atool"), "icon-only content keeps the icon");
  findSegmented(contributions.settings.render(makeView(), {}), "pref-pillContent").props.onChange({ value: "full" });
  assert.equal(composerLabel(), "Direct · 74%");

  findSegmented(contributions.settings.render(makeView(), {}), "pref-quotaMetric").props.onChange({ value: "fiveHour" });
  assert.equal(contributions.titlebar.show().label, "Direct · 72%");
  assert.equal(composerLabel(), "Direct · 72%");
  assert.ok(allText(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true })).includes("72.2% 5-hour left"));
  assert.ok(allText(contributions.slot.render(makeView(), { server: "local" })).includes("72.2% left"));
  findSegmented(contributions.settings.render(makeView(), {}), "pref-quotaMetric").props.onChange({ value: "lowest" });
  assert.equal(contributions.titlebar.show().label, "Direct · 0%");
  findSegmented(contributions.settings.render(makeView(), {}), "pref-quotaMetric").props.onChange({ value: "weekly" });
  assert.equal(contributions.titlebar.show().label, "Direct · 74%");

  findSegmented(contributions.settings.render(makeView(), {}), "pref-quotaPrecision").props.onChange({ value: "whole" });
  let customPanel = allText(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }));
  assert.ok(customPanel.includes("74%"), "whole precision remaining percent");
  assert.ok(customPanel.includes("26%"), "whole precision used percent");
  assert.ok(!customPanel.includes("74.2%"), "one-decimal label hidden with whole precision");

  findSwitch(contributions.settings.render(makeView(), {}), "pref-showDisabledBuckets").props.onChange({ checked: false });
  customPanel = allText(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }));
  assert.ok(!customPanel.includes("Quota buckets disabled on this plan"), "disabled note hidden in panel");
  assert.ok(!allText(composerMenu()).includes("Quota buckets disabled on this plan"), "disabled note hidden in popover");
  findSwitch(contributions.settings.render(makeView(), {}), "pref-showDisabledBuckets").props.onChange({ checked: true });

  assert.ok(allText(contributions.slot.render(makeView(), { server: "local" })).includes("Node.js 18+ is the only hard requirement"));
  findSegmented(contributions.settings.render(makeView(), {}), "pref-density").props.onChange({ value: "compact" });
  const homeCompactText = allText(contributions.slot.render(makeView(), { server: "local" }));
  assert.ok(!homeCompactText.includes("Node.js 18+ is the only hard requirement"), "home intro hidden in compact density");
  assert.ok(homeCompactText.includes("74% left"), "quota still visible in compact density");

  findSwitch(contributions.settings.render(makeView(), {}), "pref-showPanelSession").props.onChange({ checked: false });
  let toggledPanel = allText(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }));
  assert.ok(!toggledPanel.includes("Context, tokens, cache"), "session card hidden");
  findSwitch(contributions.settings.render(makeView(), {}), "pref-showPanelProvider").props.onChange({ checked: false });
  toggledPanel = allText(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }));
  assert.ok(!toggledPanel.includes("Provider status"), "provider card hidden");
  findSwitch(contributions.settings.render(makeView(), {}), "pref-showPanelUpdates").props.onChange({ checked: false });
  toggledPanel = allText(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }));
  assert.ok(!toggledPanel.includes("Installed v0.5.1"), "updates card hidden");

  // Restore defaults used by the remaining checks.
  findSwitch(contributions.settings.render(makeView(), {}), "pref-showPanelSession").props.onChange({ checked: true });
  findSwitch(contributions.settings.render(makeView(), {}), "pref-showPanelProvider").props.onChange({ checked: true });
  findSwitch(contributions.settings.render(makeView(), {}), "pref-showPanelUpdates").props.onChange({ checked: true });
  findSegmented(contributions.settings.render(makeView(), {}), "pref-density").props.onChange({ value: "comfortable" });
  findSegmented(contributions.settings.render(makeView(), {}), "pref-quotaPrecision").props.onChange({ value: "one" });

  findSegmented(contributions.settings.render(makeView(), {}), "pref-refreshIntervalSec").props.onChange({ value: "15" });
  assert.ok(scheduled.some((t) => !t.cancelled && t.seconds === 15), "15s periodic timer scheduled");
  assert.equal(signals.prefs.Get().refreshIntervalSec, 15);
  findSwitch(contributions.settings.render(makeView(), {}), "pref-autoRefresh").props.onChange({ checked: false });
  findSwitch(contributions.settings.render(makeView(), {}), "pref-autoRefresh").props.onChange({ checked: true });
  assert.equal(services.Toast.calls.every((c) => c[0] !== "error"), true, "no preference errors");
  console.log("PASS 9 customization preferences (content, metric, precision, density, panel, interval)");

  // 10. Updates check + release link + reload models
  const settingsNow = contributions.settings.render(makeView(), {});
  rpcCalls.length = 0;
  await findButton(settingsNow, "Check for updates").props.onPress(makeEvent());
  await flush();
  assert.ok(rpcCalls.some((c) => c.method === "checkUpdate"));
  assert.ok(services.Toast.calls.some((c) => c[0] === "info" && c[1] === "ATool update available"));
  const afterCheck = allText(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }));
  assert.ok(afterCheck.includes("ATool v0.5.2 is available (you have v0.5.1).") && afterCheck.includes("Open release on GitHub"), afterCheck);
  await findButton(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "Open release on GitHub").props.onPress(makeEvent());
  assert.equal(services.System.opened.at(-1), "https://github.com/jx-0-rx/ATool/releases/tag/v0.5.2");

  // 10b. Desktop update center: download, install, rollback, release notes, log and uninstall
  const panelView = () => contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true });
  rpcCalls.length = 0;
  await findButton(panelView(), "Download v0.5.2").props.onPress(makeEvent());
  await flush();
  assert.ok(rpcCalls.some((c) => c.method === "downloadUpdate"));
  assert.equal(fixtures.updateInfo.stagedVersion, "0.5.2");
  let updateText = allText(panelView());
  assert.ok(updateText.includes("v0.5.2 downloaded and verified") && updateText.includes("Install v0.5.2"), updateText);
  services.Dialog.calls.length = 0;
  rpcCalls.length = 0;
  await findButton(panelView(), "Install v0.5.2").props.onPress(makeEvent());
  await flush();
  assert.equal(services.Dialog.calls.length, 1, "install asks for confirmation");
  assert.ok(rpcCalls.some((c) => c.method === "installUpdate"));
  assert.ok(services.Toast.calls.some((c) => c[0] === "success" && c[1] === "ATool updated" && /v0\.5\.2/.test(c[2])));
  updateText = allText(panelView());
  assert.ok(updateText.includes("Installed v0.5.2") && updateText.includes("Reload or restart OpenCode to use it."), updateText);
  rpcCalls.length = 0;
  await findButton(panelView(), "Roll back to v0.5.1").props.onPress(makeEvent());
  await flush();
  assert.equal(services.Dialog.calls.at(-1).destructive, true, "rollback confirmation is destructive");
  assert.ok(rpcCalls.some((c) => c.method === "rollbackUpdate"));
  assert.ok(services.Toast.calls.some((c) => c[0] === "success" && c[1] === "ATool rolled back" && /v0\.4\.1/.test(c[2])));
  // release notes list, selection and opening
  rpcCalls.length = 0;
  await findButton(panelView(), "Release notes").props.onPress(makeEvent());
  await flush();
  assert.ok(rpcCalls.some((c) => c.method === "releaseNotes" && c.input.limit === 6));
  let releasesNode = panelView();
  assert.ok(allText(releasesNode).includes("Big release with Desktop updates."));
  const secondRelease = flatten(releasesNode).find((n) => n.kind === "row" && n.props.key === "release-row-v0.5.1");
  assert.ok(secondRelease, "release row exists");
  secondRelease.props.onPress(makeEvent());
  await flush();
  releasesNode = panelView();
  assert.ok(allText(releasesNode).includes("Previous release."), "selected release notes shown");
  await findButton(releasesNode, "Open on GitHub").props.onPress(makeEvent());
  assert.equal(services.System.opened.at(-1), "https://github.com/jx-0-rx/ATool/releases/tag/v0.5.1");
  await findButton(panelView(), "Hide release notes").props.onPress(makeEvent());
  assert.ok(!allText(panelView()).includes("Big release with Desktop updates."));
  // update log viewer + open file
  rpcCalls.length = 0;
  await findButton(panelView(), "View log").props.onPress(makeEvent());
  await flush();
  assert.ok(rpcCalls.some((c) => c.method === "readUpdateLog"));
  const logNode = panelView();
  assert.ok(allText(logNode).includes("log line two"), "log tail rendered");
  rpcCalls.length = 0;
  await findButton(logNode, "Open log file").props.onPress(makeEvent());
  await flush();
  assert.ok(rpcCalls.some((c) => c.method === "openUpdateLog"));
  // uninstall: cancel first, then confirm
  services.Dialog.result = false;
  rpcCalls.length = 0;
  await findButton(panelView(), "Uninstall ATool").props.onPress(makeEvent());
  await flush();
  assert.equal(rpcCalls.some((c) => c.method === "uninstallAtool"), false, "cancelled uninstall makes no RPC call");
  services.Dialog.result = true;
  rpcCalls.length = 0;
  await findButton(panelView(), "Uninstall ATool").props.onPress(makeEvent());
  await flush();
  assert.equal(services.Dialog.calls.at(-1).destructive, true);
  assert.ok(rpcCalls.some((c) => c.method === "uninstallAtool"));
  assert.ok(services.Toast.calls.some((c) => c[0] === "success" && c[1] === "ATool uninstalled"));
  console.log("PASS 10b update center (download, install, rollback, releases, log, uninstall)");

  rpcCalls.length = 0;
  await findButton(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }), "Reload models").props.onPress(makeEvent());
  await flush();
  assert.ok(rpcCalls.some((c) => c.method === "reloadModels"));
  assert.ok(services.Toast.calls.some((c) => c[0] === "success" && c[1] === "ATool models" && /Reloaded 8 models/.test(c[2])));
  console.log("PASS 10 update check, release link and reload models");

  // 11. Partial RPC failure keeps cached data and shows error banner
  rpcOverrides.usage = () => ({ ok: false, status: 500, json: { _tag: "RpcError", type: "rpc.failed", message: "agy usage failed" } });
  await contributions.commands.find((c) => c.id === "refresh").run();
  await flush();
  const failedPanel = allText(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }));
  assert.ok(failedPanel.includes("agy usage failed (2 more checks failed)") || failedPanel.includes("agy usage failed"), failedPanel);
  assert.ok(failedPanel.includes("74.2%"), "cached quota should remain after partial failure");
  assert.ok(failedPanel.includes("Retry"));
  // rpc unavailable translation
  rpcOverrides.usage = () => ({ ok: false, status: 400, json: { _tag: "RpcError", type: "rpc.unavailable", message: "RPC is unavailable: antigravity-local" } });
  await contributions.commands.find((c) => c.id === "refresh").run();
  await flush();
  const unavailablePanel = allText(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true }));
  assert.ok(unavailablePanel.includes("ATool server plugin is not active on this OpenCode server."), unavailablePanel.slice(0, 500));
  rpcOverrides = {};
  await contributions.commands.find((c) => c.id === "refresh").run();
  await flush();
  assert.ok(!allText(contributions.panel.render(makeView(), { sessionId: "ses_1", width: 380, active: true })).includes("not active on this OpenCode server"));
  console.log("PASS 11 partial failure, cached data and rpc.unavailable message");

  // 12. Commands: panel/settings/toggle/reload + update center + session routing
  for (const id of ["check-updates", "download-update", "install-update", "rollback-update"]) {
    const command = contributions.commands.find((c) => c.id === id);
    assert.ok(command, "palette command missing: " + id);
    assert.match(command.title, /^ATool: /);
  }
  assert.equal(contributions.commands.find((c) => c.id === "install-update").enabled(), false, "install command disabled without a staged update");
  assert.equal(contributions.commands.find((c) => c.id === "rollback-update").enabled(), false, "rollback command disabled without a backup");
  const quotaCommand = contributions.commands.find((c) => c.id === "post-quota");
  assert.ok(quotaCommand && quotaCommand.requiresSession === true && quotaCommand.enabled() === true);
  rpcCalls.length = 0;
  await quotaCommand.run();
  await flush();
  assert.deepEqual(rpcCalls.find((c) => c.method === "quotaReport").input, { sessionID: "ses_1" });
  assert.ok(services.Toast.calls.some((c) => c[0] === "success" && c[1] === "ATool quota" && /Posted 4 quota notices/.test(c[2])));
  services.Layout.calls.length = 0;
  await contributions.commands.find((c) => c.id === "panel").run();
  assert.deepEqual(services.Layout.calls.at(-1), ["panel", "panel"]);
  await contributions.commands.find((c) => c.id === "settings").run();
  assert.deepEqual(services.Layout.calls.at(-1), ["settings", "settings"]);
  assert.equal(contributions.commands.find((c) => c.id === "panel").enabled(), true);
  signals.routed.Fire({ id: "ses_2", directory: "C:/proj" });
  await flush();
  assert.ok(scheduled.some((t) => !t.cancelled && t.seconds === 0.35), "session routing schedules a refresh");
  assert.equal(contributions.commands.find((c) => c.id === "panel").enabled(), true);
  const noSessionText = allText(contributions.panel.render(makeView(), { sessionId: "ses_2", width: 380, active: true }));
  assert.ok(noSessionText.includes("No Antigravity usage recorded for this session yet."), "session 2 should show empty usage");
  console.log("PASS 12 palette commands + session routing");

  // 13. Disposal cancels timers and stops updates
  const timersBefore = scheduled.length;
  assert.ok(timersBefore >= 1, "periodic timer should be scheduled");
  ctx.Disposing.Fire("quit");
  assert.equal(scheduled.filter((t) => !t.cancelled && !t.fired).length, 0, "all pending timers should be cancelled on dispose");
  const versionBefore = signals.prefs.Version();
  signals.routed.Fire({ id: "ses_3" });
  assert.equal(signals.prefs.Version(), versionBefore);
  console.log("PASS 13 disposal cancels timers");

  console.log("\nSUMMARY: 18/18 passed, 0 failed");
})().catch((error) => {
  console.error("FAIL", error && error.stack ? error.stack : error);
  process.exit(1);
});
