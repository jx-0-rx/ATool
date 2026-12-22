/* Mock backend for the static real-UI OpenCode demo.
   This file is imported by sw.js. It intercepts only requests under this
   folder and answers the OpenCode HTTP API, plugin RPCs and SSE events from
   synthetic fixtures. It never calls the network for API requests. */
importScripts("./mock-fixtures.js");

(() => {
  const F = self.OC_FIXTURES;
  const SCOPE = new URL("./", self.location.href);
  const PREFIX = SCOPE.pathname; // e.g. /ATool/demo/opencode/
  const encoder = new TextEncoder();
  const logs = [];
  const MAX_LOG = 500;
  const eventClients = new Set();

  function log(entry) {
    logs.push({ t: Date.now(), ...entry });
    if (logs.length > MAX_LOG) logs.shift();
  }

  const state = {
    mode: "direct",
    task: { plan: "", pending: "", sessionID: "" },
    sync: { enabled: false, scope: "off", stores: [], overwrite: false, links: 1, paused: 0, watcher: false, baselineAt: F.now, updatedAt: F.now },
    updates: { installed: "0.5.1", previous: "0.4.1", rollbackAvailable: true, staged: "", latest: "0.5.2", checked: null, message: "" },
    orchestrator: {
      current: { plannerLabel: "", executorLabel: "", plannerModelID: "", plannerEffort: "", executorModelID: "", executorEffort: "" },
      candidates: [
        { id: "gemini-4-neon", name: "Gemini Neon", label: "Gemini 4 Neon", variants: ["low", "medium", "high", "xhigh"], defaultVariant: "medium" },
        { id: "gemini-4-carbon", name: "Gemini Carbon", label: "Gemini 4 Carbon", variants: ["low", "medium", "high"], defaultVariant: "medium" },
        { id: "gemini-helium", name: "Gemini Helium", label: "Gemini 4 Helium", variants: ["low", "medium", "high", "xhigh"], defaultVariant: "medium" },
        { id: "gemini-4-hydrogen", name: "Gemini Hydrogen", label: "Gemini 4 Hydrogen", variants: ["low", "medium", "high", "xhigh"], defaultVariant: "medium" },
        { id: "claude-opus-5-5", name: "Claude Opus 5.5", label: "Claude Opus 5.5", variants: ["low", "medium", "high"], defaultVariant: "medium" },
        { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", label: "Claude Sonnet 5.5", variants: ["low", "medium", "high"], defaultVariant: "medium" },
      ],
    },
    imported: [],
    sessions: JSON.parse(JSON.stringify(F.sessions)),
    nextSeq: 100,
  };

  function resetState() {
    state.mode = "direct";
    state.task = { plan: "", pending: "", sessionID: "" };
    state.sync = { enabled: false, scope: "off", stores: [], overwrite: false, links: 1, paused: 0, watcher: false, baselineAt: F.now, updatedAt: F.now };
    state.updates = { installed: "0.5.1", previous: "0.4.1", rollbackAvailable: true, staged: "", latest: "0.5.2", checked: null, message: "" };
    state.orchestrator.current = { plannerLabel: "", executorLabel: "", plannerModelID: "", plannerEffort: "", executorModelID: "", executorEffort: "" };
    state.imported = [];
    state.sessions = JSON.parse(JSON.stringify(F.sessions));
    state.nextSeq = 100;
    logs.length = 0;
  }

  // -------- helpers --------
  const jsonResponse = (data, status = 200, extra = {}) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra } });
  const textResponse = (text, status = 200, type = "text/plain; charset=utf-8") =>
    new Response(text, { status, headers: { "content-type": type, "cache-control": "no-store" } });
  const relPath = (url) => url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) : url.pathname.replace(/^\//, "");
  const projectById = (id) => F.projects.find((p) => p.id === id) || F.P1;
  const projectByDir = (dir) => F.projects.find((p) => p.canonical === dir) || F.P1;
  const queryDir = (url) => url.searchParams.get("location[directory]") || url.searchParams.get("location%5Bdirectory%5D") || "";
  const defaultSession = () => state.sessions[0];
  const baseLocation = (url) => ({ directory: queryDir(url) || F.ROOT });
  const locWrap = (url, data) => ({ location: baseLocation(url), data });

  function usagePayload() {
    const now = Date.now();
    const iso = (ms) => new Date(now + ms).toISOString();
    const groups = [
      {
        name: "Gemini Models",
        description: "Models within this group: Gemini Neon, Gemini Carbon, Gemini Helium, Gemini Hydrogen, Orchestrator (Neon), Orchestrator (Carbon)",
        buckets: [
          { id: "gemini-weekly", name: "Weekly Limit Remaining", description: "You have used some of your weekly limit, it will fully refresh in 4 days, 23 hours.", window: "weekly", remaining: 0.712, resetAt: iso(4 * 86400000 + 23 * 3600000) },
          { id: "gemini-5h", name: "Five Hour Limit Remaining", description: "You have used some of your 5-hour limit, it will fully refresh in 2 hours, 53 minutes.", window: "5h", remaining: 0.603, resetAt: iso(2 * 3600000 + 53 * 60000) },
        ],
      },
      {
        name: "Claude and GPT models",
        description: "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
        buckets: [
          { id: "3p-weekly", name: "Weekly Limit Remaining", description: "You have hit your weekly limit, it refreshes in 20 hours, 2 minutes.", window: "weekly", remaining: 0, resetAt: iso(20 * 3600000 + 2 * 60000) },
          { id: "3p-5h", name: "Five Hour Limit Remaining", description: "You have hit your weekly limit, the 5-hour limit does not currently apply.", window: "5h", remaining: 1, resetAt: "", disabled: true },
        ],
      },
    ];
    const sessions = state.sessions.map((s, index) => {
      if (index > 1) return null;
      const antigravity = s.model && s.model.providerID === "antigravity";
      if (!antigravity) return null;
      const input = 6200 + index * 580;
      const output = 148;
      const cacheRead = index === 0 ? 4200 : 0;
      const cost = index === 0 ? 0.0042 : 0.0041;
      return {
        sessionID: s.id, updatedAt: s.time.updated, turns: 1, kind: "primary", agent: "build", mode: "build", transport: state.mode,
        modelID: s.model.id, variant: s.model.variant || "medium",
        contextUsed: input + output + 48, contextSize: 1048576, contextPercent: 0.61,
        inputTokens: input + cacheRead, nonCachedInputTokens: input, cacheReadInputTokens: cacheRead, cacheWriteInputTokens: 0,
        outputTokens: 40, reasoningTokens: 28, totalTokens: input + output + cacheRead + 48,
        cacheHitPercent: cacheRead ? 40.4 : 0,
        costUsd: cost, costInputUsd: cost * 0.9, costCacheReadUsd: 0, costCacheWriteUsd: 0, costOutputUsd: cost * 0.1,
        pricingModel: s.model.id, pricingProvider: "Google Gemini (Developer API)", pricingSource: "https://ai.google.dev/gemini-api/docs/pricing",
      };
    }).filter(Boolean);
    if (sessions.length === 0) {
      sessions.push({
        sessionID: defaultSession().id, updatedAt: now, turns: 1, kind: "primary", agent: "build", mode: "build", transport: state.mode,
        modelID: "gemini-4-neon", variant: "medium", contextUsed: 6400, contextSize: 1048576, contextPercent: 0.61,
        inputTokens: 6300, nonCachedInputTokens: 6300, cacheReadInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 40,
        reasoningTokens: 28, totalTokens: 6368, cacheHitPercent: 0, costUsd: 0.0124, costInputUsd: 0.011, costCacheReadUsd: 0,
        costCacheWriteUsd: 0, costOutputUsd: 0.0014, pricingModel: "gemini-4-neon", pricingProvider: "Google Gemini (Developer API)", pricingSource: "https://ai.google.dev/gemini-api/docs/pricing",
      });
    }
    return { groups, sessions };
  }

  function updateInfoPayload() {
    return {
      currentVersion: state.updates.installed,
      installedVersion: state.updates.installed,
      previousVersion: state.updates.previous,
      rollbackAvailable: state.updates.rollbackAvailable,
      stagedVersion: state.updates.staged || undefined,
      logPath: "C:\\AToolDemo\\config\\antigravity-update.log",
      stateFile: "C:\\AToolDemo\\config\\antigravity-update-state.json",
      backupDir: "C:\\AToolDemo\\config\\antigravity-local-backups",
    };
  }

  function taskModePayload(sessionID) {
    const plan = state.task.plan;
    let effective = state.mode;
    if (plan) {
      if (plan.startsWith("acp")) effective = "acp";
      else if (plan.startsWith("direct")) effective = "direct";
    }
    return { transport: state.mode, effective, plan: state.task.plan, pending: state.task.pending, sessionID: sessionID || state.task.sessionID || defaultSession().id, active: Boolean(plan) };
  }

  function rpcResult(method, input) {
    switch (method) {
      case "mode": return { transport: state.mode };
      case "setMode": {
        const next = input.transport === "acp" ? "acp" : "direct";
        state.mode = next;
        log({ rpc: method, next });
        return { transport: next, modelCount: 8 };
      }
      case "taskMode": return taskModePayload(input.sessionID);
      case "setTaskMode": {
        const plan = ["off", "direct", "acp", "direct->acp", "acp->direct", "direct<->acp", "acp<->direct"].includes(input.plan) ? input.plan : "off";
        if (input.sessionID) {
          state.task.plan = plan === "off" ? "" : plan;
          state.task.sessionID = input.sessionID;
          return taskModePayload(input.sessionID);
        }
        state.task.pending = plan === "off" ? "" : plan;
        return taskModePayload(state.task.sessionID || defaultSession().id);
      }
      case "usage": return usagePayload();
      case "status": return { connected: true, modelCount: 8, binary: "C:\\AToolDemo\\bin\\agy.exe", agyVersion: "1.6.2", transport: state.mode };
      case "catalog": return catalogPayload();
      case "updateInfo": return updateInfoPayload();
      case "sessionSync": return { ...state.sync };
      case "setSessionSync": {
        if (typeof input.scope === "string" && ["off", "cli", "app", "all"].includes(input.scope)) {
          state.sync.scope = input.scope;
          state.sync.enabled = input.scope !== "off";
          state.sync.watcher = input.scope !== "off";
          state.sync.stores = input.scope === "all" ? ["antigravity-cli", "antigravity"] : input.scope === "cli" ? ["antigravity-cli"] : input.scope === "app" ? ["antigravity"] : [];
          if (input.scope === "off") { state.sync.paused = 0; }
        }
        if (typeof input.overwrite === "boolean") {
          state.sync.overwrite = input.overwrite;
          if (input.overwrite) state.sync.paused = 0;
        }
        state.sync.updatedAt = Date.now();
        return { ...state.sync };
      }
      case "orchestrator": return JSON.parse(JSON.stringify(state.orchestrator));
      case "setOrchestrator": {
        const candidates = state.orchestrator.candidates;
        const planner = candidates.find((c) => c.id === input.plannerModelID);
        const executor = candidates.find((c) => c.id === input.executorModelID);
        if (!planner || !executor) return { error: "Unknown orchestrator model" };
        const pEff = planner.variants.includes(input.plannerEffort) ? input.plannerEffort : planner.defaultVariant;
        const eEff = executor.variants.includes(input.executorEffort) ? input.executorEffort : executor.defaultVariant;
        state.orchestrator.current = {
          plannerLabel: planner.label + " (" + pEff.charAt(0).toUpperCase() + pEff.slice(1) + ")",
          executorLabel: executor.label + " (" + eEff.charAt(0).toUpperCase() + eEff.slice(1) + ")",
          plannerModelID: planner.id, plannerEffort: pEff, executorModelID: executor.id, executorEffort: eEff,
        };
        return { planner: state.orchestrator.current.plannerLabel, executor: state.orchestrator.current.executorLabel, written: true };
      }
      case "sessions": return { sessions: antigravitySessions() };
      case "importSession": {
        const item = antigravitySessions().find((s) => s.id === input.id);
        if (!item) return { error: "Session not found" };
        if (!state.imported.includes(item.id)) state.imported.push(item.id);
        const sid = "ses_import" + item.id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 14);
        const now = Date.now();
        if (!state.sessions.find((s) => s.id === sid)) {
          const messages = [
            { id: "msg_imp_idle_" + now.toString(36), time: { created: now }, type: "idle", outcome: "succeeded" },
            F.assistantMsg("msg_imp_a_" + now.toString(36), "Imported from Antigravity: " + (item.preview || item.title) + ".\n\nThis simulated import keeps the original Antigravity conversation read-only. The copied transcript contains " + item.stepCount + " steps and two messages.", now - 1000, { id: "deepseek-v4.1-flash-free", providerID: "opencode", variant: "high" }, 0, F.tokens(900, 70, 0, 0), null),
            F.userMsg("msg_imp_u_" + now.toString(36), "Continue the Antigravity conversation: " + item.title, now - 2000),
          ];
          const imported = {
            id: sid, projectID: F.P1.id, agent: "build",
            model: { id: "deepseek-v4.1-flash-free", providerID: "opencode", variant: "high" },
            cost: 0, tokens: F.tokens(900, 70, 0, 0), outcome: "succeeded",
            time: { created: now, updated: now, idle: now, viewed: now },
            title: item.title + " (imported)", location: { directory: F.ROOT }, _messages: messages, imported: true,
          };
          state.sessions.unshift(imported);
          broadcast("session.created", { sessionID: sid, slug: "imported", version: F.info.version, projectID: F.P1.id, location: { directory: F.ROOT }, subpath: "", title: imported.title, agent: "build", model: imported.model }, { location: { directory: F.ROOT }, durable: { aggregateID: sid, seq: 0, version: 1 } });
        }
        return { sessionID: sid, userMessages: 2, assistantMessages: 2 };
      }
      case "reloadModels": return { modelCount: 8 };
      case "checkUpdate": {
        const updateAvailable = state.updates.installed !== state.updates.latest;
        state.updates.checked = updateAvailable ? { latestVersion: state.updates.latest, updateAvailable: true } : { latestVersion: state.updates.latest, updateAvailable: false };
        return {
          currentVersion: state.updates.installed, latestVersion: state.updates.latest, updateAvailable,
          releaseName: "ATool v" + state.updates.latest + " - Dynamic Antigravity CLI detection, interactive site and Real UI Beta demo",
          releaseUrl: "https://github.com/jx-0-rx/ATool/releases/tag/v" + (updateAvailable ? state.updates.latest : state.updates.installed),
          publishedAt: new Date(F.now).toISOString(),
          notes: "Simulated release notes for the browser demo. No download or installation happens in this demo.",
        };
      }
      case "downloadUpdate": {
        if (state.updates.installed === state.updates.latest) return { error: "ATool is already up to date" };
        state.updates.staged = state.updates.latest;
        return { latestVersion: state.updates.latest, installedVersion: state.updates.installed, verified: true };
      }
      case "installUpdate": {
        if (!state.updates.staged) return { error: "No update has been downloaded" };
        const next = state.updates.staged;
        state.updates.previous = state.updates.installed;
        state.updates.installed = next;
        state.updates.staged = "";
        state.updates.rollbackAvailable = true;
        state.updates.checked = null;
        return { installedVersion: next, previousVersion: state.updates.previous };
      }
      case "rollbackUpdate": {
        if (!state.updates.rollbackAvailable) return { error: "No rollback backup available" };
        const prev = state.updates.previous || "0.5.1";
        state.updates.installed = prev;
        state.updates.previous = "";
        state.updates.rollbackAvailable = false;
        state.updates.staged = "";
        state.updates.checked = null;
        return { installedVersion: prev };
      }
      case "releaseNotes": return { releases: releaseNotes() };
      case "readUpdateLog": return { path: "C:\\AToolDemo\\config\\antigravity-update.log", content: logText() };
      case "openUpdateLog": return { opened: false, path: "C:\\AToolDemo\\config\\antigravity-update.log" };
      case "uninstallAtool": return { removed: false, simulated: true, message: "Uninstall is disabled in this browser demo." };
      case "quotaReport": return { posted: 4 };
      default: throw Object.assign(new Error("Unknown mock RPC: " + method), { status: 404 });
    }
  }

  function catalogPayload() {
    return {
      models: [
        { id: "gemini-4-neon", name: "Gemini Neon", variants: ["low", "medium", "high", "xhigh"], defaultVariant: "medium" },
        { id: "gemini-4-carbon", name: "Gemini Carbon", variants: ["low", "medium", "high"], defaultVariant: "medium" },
        { id: "gemini-helium", name: "Gemini Helium", variants: ["low", "medium", "high", "xhigh"], defaultVariant: "medium" },
        { id: "gemini-4-hydrogen", name: "Gemini Hydrogen", variants: ["low", "medium", "high", "xhigh"], defaultVariant: "medium" },
        { id: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)", variants: ["balanced", "quality", "max", "claude"], defaultVariant: "balanced" },
        { id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)", variants: ["balanced", "quality", "max", "claude"], defaultVariant: "balanced" },
        { id: "claude-opus-5-5", name: "Claude Opus 5.5", variants: ["low", "medium", "high"], defaultVariant: "medium" },
        { id: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", variants: ["low", "medium", "high"], defaultVariant: "medium" },
      ],
    };
  }

  function antigravitySessions() {
    return [
      { id: "ag-0001", store: "antigravity-cli", title: "Minecraft chain · hop 2", preview: "Spec + reverse bridge", stepCount: 10, updatedAt: F.now - 3600000, workspace: F.ROOT },
      { id: "ag-0002", store: "antigravity-cli", title: "Minecraft chain · hop 4", preview: "Implement the Minecraft-like game", stepCount: 6, updatedAt: F.now - 3300000, workspace: F.ROOT },
      { id: "ag-0003", store: "antigravity-cli", title: "VoxelCraft Web Game Development", preview: "Canvas prototype and controls", stepCount: 41, updatedAt: F.now - 86400000, workspace: F.ROOT2 },
      { id: "ag-0004", store: "antigravity", title: "Análisis De Proyecto", preview: "Architecture notes", stepCount: 28, updatedAt: F.now - 2 * 86400000, workspace: F.ROOT },
      { id: "ag-0005", store: "antigravity", title: "What Is Opencode", preview: "Overview conversation", stepCount: 6, updatedAt: F.now - 3 * 86400000, workspace: "" },
    ];
  }

  function releaseNotes() {
    return [
      { tag: "v0.5.2", version: "0.5.2", name: "ATool v0.5.2 - Dynamic Antigravity CLI detection, interactive site and Real UI Beta demo", url: "https://github.com/jx-0-rx/ATool/releases/tag/v0.5.2", publishedAt: new Date(F.now).toISOString(), prerelease: false, notes: "Simulated release notes for the browser demo: detects the installed agy version and client build, plus the interactive website and Real UI Beta demo running with a mock in-browser backend." },
      { tag: "v0.5.1", version: "0.5.1", name: "ATool v0.5.1 — Desktop GUI, delegation without MCP, sync overwrite and auto intro", url: "https://github.com/jx-0-rx/ATool/releases/tag/v0.5.1", publishedAt: "2026-12-21T20:00:00Z", prerelease: false, notes: "Native OpenCode Desktop GUI plugin, MCP-free delegation, overwrite mode for real-time session sync and automatic intro." },
      { tag: "v0.5.0", version: "0.5.0", name: "ATool v0.5.0 — Sync, update center, UI customization and Gemini tool calling", url: "https://github.com/jx-0-rx/ATool/releases/tag/v0.5.0", publishedAt: "2026-12-20T20:00:00Z", prerelease: false, notes: "Antigravity session import & sync, update center with rollback, sidebar/UI customization, native reasoning variants and remote commands." },
      { tag: "v0.4.1", version: "0.4.1", name: "ATool v0.4.1 — Configurable TUI entries and custom shortcuts", url: "https://github.com/jx-0-rx/ATool/releases/tag/v0.4.1", publishedAt: "2026-12-19T20:00:00Z", prerelease: false, notes: "Configurable TUI visibility, palette/slash/shortcut overrides and custom shortcut bindings." },
    ];
  }

  function logText() {
    return [
      "2026-12-21T18:07:00Z [update] OK version=0.5.1 source=github",
      "2026-12-21T18:07:01Z [mode] OK transport=direct",
      "2026-12-21T18:07:02Z [orchestrator] OK planner=\"Gemini 4 Neon (High)\" executor=\"Claude Sonnet 5.5 (High)\"",
      "2026-12-22T09:00:00Z [demo] INFO browser mock backend (no real commands were executed)",
    ].join("\n");
  }

  // -------- SSE --------
  function sseEncode(payload) {
    return encoder.encode("data: " + JSON.stringify(payload) + "\n\n");
  }
  function broadcast(type, data, extra = {}) {
    const payload = { id: "evt_" + Math.random().toString(36).slice(2, 14), created: Date.now(), type, ...(extra.location ? { location: extra.location } : {}), data, ...(extra.durable ? { durable: extra.durable } : {}) };
    for (const client of eventClients) {
      try { client.enqueue(sseEncode(payload)); } catch { eventClients.delete(client); }
    }
  }
  function eventStream() {
    let timer = null;
    let client = null;
    const stream = new ReadableStream({
      start(controller) {
        client = controller;
        eventClients.add(controller);
        controller.enqueue(sseEncode({ id: "evt_connected", type: "server.connected", data: { stream: "atool-demo-" + Math.random().toString(36).slice(2, 10) } }));
        timer = setInterval(() => {
          try { controller.enqueue(encoder.encode(": heartbeat\n\n")); } catch { clearInterval(timer); eventClients.delete(controller); }
        }, 15000);
      },
      cancel() {
        if (timer) clearInterval(timer);
        if (client) eventClients.delete(client);
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
  }

  // -------- fixtures loaded lazily --------
  let pluginGuiPromise = null;
  function pluginGui() {
    if (!pluginGuiPromise) {
      pluginGuiPromise = fetch(new URL("fixtures/plugin-gui.json", SCOPE).href).then((r) => {
        if (!r.ok) throw new Error("plugin-gui fixture missing: " + r.status);
        return r.json();
      }).then((doc) => {
        // Keep the trust dialog's source URL clean and relative: the fixture is
        // captured from a Windows install, where absolute drive paths joined
        // against the site URL render as malformed links in the browser demo.
        try {
          const pkg = "plugins/antigravity-local";
          if (doc && doc.location) doc.location.directory = pkg;
          if (doc && doc.data) {
            doc.data.directory = `${pkg}/gui`;
            if (typeof doc.data.manifest === "string") doc.data.manifest = `${pkg}/gui/plugin.toml`;
          }
        } catch {}
        return doc;
      }).catch((e) => { pluginGuiPromise = null; throw e; });
    }
    return pluginGuiPromise;
  }

  // -------- session messages --------
  function sessionInfo(s) { return { ...s }; }
  function messageList(sessionID) {
    const m = F.messages[Object.keys(F.messages).find((k) => F.sessions.find((s) => s.id === sessionID)?.id === ({ s1: F.sessions[0], s2: F.sessions[1], s3: F.sessions[2], s4: F.sessions[3] })[k])];
    return m ? m.items : [];
  }
  function sessionKey(id) {
    const index = ["ses_atool0000000000000000000000000001", "ses_atool0000000000000000000000000002", "ses_atool0000000000000000000000000003", "ses_atool0000000000000000000000000004"].indexOf(id);
    return index >= 0 ? ["s1", "s2", "s3", "s4"][index] : null;
  }
  function keyForSession(id) {
    const idx = F.sessions.findIndex((s) => s.id === id);
    return idx >= 0 ? ["s1", "s2", "s3", "s4"][idx] : null;
  }

  // -------- route handler --------
  async function handle(request, url, rel) {
    const method = request.method.toUpperCase();
    let body = null;
    if (method !== "GET" && method !== "HEAD") {
      const text = await request.text();
      if (text) { try { body = JSON.parse(text); } catch { body = text; } }
    }
    const path = rel.split("?")[0].replace(/^\/+/, "");
    // The UI probes client-MCP and info repeatedly in the background; keep logs useful.
    if (!path.startsWith("api/experimental/client-mcp/token") && path !== "api/info") log({ method, path, search: url.search });
    const segments = path.split("/");
    if (path === "api/_mock/log") return jsonResponse({ logs, state: { mode: state.mode, task: state.task, sync: state.sync, updates: state.updates, orchestrator: state.orchestrator } });

    if (path === "api/info") return jsonResponse(F.info);
    if (path === "api/project" && method === "GET") return jsonResponse(F.projects);
    if (path === "api/session/active") return jsonResponse({ data: {} });
    if (path === "api/experimental/job") return jsonResponse({ data: [] });
    if (path === "api/experimental/usage/limits") return jsonResponse(locWrap(url, null));
    if (path === "api/form") return jsonResponse(locWrap(url, []));
    if (path === "api/mcp") return jsonResponse(locWrap(url, []));
    if (path === "api/worktree" && method === "GET") {
      const p = F.projects.find((x) => x.id === url.searchParams.get("projectID")) || F.P1;
      return jsonResponse([{ directory: p.canonical }]);
    }
    if (path === "api/experimental/flag") return jsonResponse(locWrap(url, F.flags));
    if (path === "api/provider") return jsonResponse(locWrap(url, F.providers));
    if (path === "api/config") return jsonResponse(F.config);
    if (path === "api/model") return jsonResponse(locWrap(url, F.models));
    if (path === "api/agent") return jsonResponse(locWrap(url, F.agents));
    if (path === "api/command") return jsonResponse(locWrap(url, F.commands));
    if (path === "api/vcs") return jsonResponse(locWrap(url, { branch: {} }));
    if (path === "api/location") {
      const dir = queryDir(url);
      const p = dir ? projectByDir(dir) : F.P1;
      return jsonResponse(F.locationInfo(p));
    }
    if (path === "api/experimental/client-mcp/token" && method === "POST") {
      // The real server rejects an invalid/unsupported client MCP handshake; the UI keeps
      // working without client MCP, so refuse cleanly instead of provoking a retry loop.
      return jsonResponse({ _tag: "ForbiddenError", message: "Invalid client MCP connect token request" }, 403);
    }
    if (path === "api/plugin" && method === "GET") return jsonResponse(locWrap(url, F.plugins));
    if (path === "api/plugin/gui" && method === "GET") {
      try { return jsonResponse(await pluginGui()); }
      catch (e) { return jsonResponse({ _tag: "NotFoundError", message: String(e.message || e) }, 404); }
    }
    if (path === "api/event" && method === "GET") return eventStream();
    if (path === "api/session" && method === "GET") {
      const parent = url.searchParams.get("parentID");
      if (parent && parent !== "null") return jsonResponse({ data: [] });
      const dirFilter = queryDir(url);
      const list = state.sessions.filter((s) => !s.archived && (!dirFilter || s.location.directory === dirFilter));
      const sorted = list.slice().sort((a, b) => b.time.updated - a.time.updated);
      return jsonResponse({ data: sorted });
    }
    if (path === "api/session" && method === "POST") {
      const title = body && typeof body.title === "string" && body.title.trim() ? body.title.trim() : "New session";
      const dir = body && body.location && (body.location.directory || (typeof body.location === "string" ? body.location : "")) || "";
      const p = dir ? projectByDir(dir) : F.P1;
      const now = Date.now();
      const requestedID = body && typeof body.id === "string" && /^ses_[A-Za-z0-9_-]+$/.test(body.id) ? body.id : "";
      const existing = requestedID ? state.sessions.find((s) => s.id === requestedID) : null;
      if (existing) return jsonResponse({ data: existing });
      const session = {
        id: requestedID || "ses_demo" + String(state.nextSeq++).padStart(4, "0"),
        projectID: p.id, agent: (body && body.agent) || "build",
        model: (body && body.model) || { id: "deepseek-v4.1-flash-free", providerID: "opencode", variant: "high" },
        cost: 0, tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: now, updated: now, viewed: now }, title, location: { directory: p.canonical },
      };
      state.sessions.unshift(session);
      broadcast("session.created", { sessionID: session.id, slug: "demo-session", version: F.info.version, projectID: p.id, location: { directory: p.canonical }, subpath: "", title, agent: session.agent, model: session.model }, { location: { directory: p.canonical }, durable: { aggregateID: session.id, seq: 0, version: 1 } });
      return jsonResponse({ data: session });
    }
    if (segments[0] === "api" && segments[1] === "rpc" && method === "POST") {
      const rpcID = decodeURIComponent(segments[2] || "");
      const methodName = decodeURIComponent(segments[3] || "");
      const input = body && typeof body === "object" && body.input && typeof body.input === "object" ? body.input : (body || {});
      if (rpcID !== "antigravity-local") {
        // Other built-in plugins (goal, etc.) are not simulated; answer harmlessly.
        return jsonResponse({ output: null });
      }
      try {
        const output = rpcResult(methodName, input);
        if (output && output.error) return jsonResponse({ _tag: "RpcError", type: "rpc.invalid_input", message: output.error }, 400);
        log({ rpc: methodName, input });
        return jsonResponse({ output });
      } catch (e) {
        log({ rpcError: methodName, message: String(e.message || e) });
        return jsonResponse({ _tag: "RpcError", type: "rpc.error", message: String(e.message || e) }, 500);
      }
    }
    // session-scoped endpoints
    if (segments[0] === "api" && segments[1] === "session" && segments[2]) {
      const sid = decodeURIComponent(segments[2]);
      const rest = segments.slice(3);
      const session = state.sessions.find((s) => s.id === sid);
      if (rest.length === 0 && method === "GET") return session ? jsonResponse({ data: sessionInfo(session) }) : jsonResponse({ _tag: "NotFoundError", message: "Session not found" }, 404);
      if (rest.length === 0 && method === "DELETE") {
        const idx = state.sessions.findIndex((s) => s.id === sid);
        if (idx < 0) return new Response(null, { status: 204 });
        const [removed] = state.sessions.splice(idx, 1);
        broadcast("session.deleted", { sessionID: sid }, { location: { directory: removed.location.directory }, durable: { aggregateID: sid, seq: 9, version: 10 } });
        return new Response(null, { status: 204 });
      }
      if (rest.length === 0 && method === "PATCH") {
        if (!session) return jsonResponse({ _tag: "NotFoundError", message: "Session not found" }, 404);
        if (body && typeof body.title === "string") session.title = body.title;
        if (body && typeof body.archived === "boolean") session.archived = body.archived;
        session.time.updated = Date.now();
        return new Response(null, { status: 204 });
      }
      if (rest[0] === "message" && !rest[1] && method === "GET") {
        if (!session) return jsonResponse({ _tag: "NotFoundError", message: "Session not found" }, 404);
        const key = keyForSession(sid);
        let items = key ? F.messages[key].items.slice() : [];
        if (session._messages) items = session._messages.slice();
        return jsonResponse({ data: items });
      }
      if (rest[0] === "context" && method === "GET") {
        if (!session) return jsonResponse({ _tag: "NotFoundError", message: "Session not found" }, 404);
        const key = keyForSession(sid);
        const items = key ? F.messages[key].items : [];
        return jsonResponse({ data: items });
      }
      if (rest[0] === "inbox" && method === "GET") return jsonResponse({ data: [] });
      if (rest[0] === "message" && rest[1] && method === "GET") {
        const mid = decodeURIComponent(rest[1]);
        const key = keyForSession(sid);
        const items = (session && session._messages) || (key ? F.messages[key].items : []);
        const found = items.find((m) => m.id === mid);
        return found ? jsonResponse({ data: found }) : jsonResponse({ _tag: "NotFoundError", message: "Message not found" }, 404);
      }
      if (rest[0] === "permission" && method === "GET") return jsonResponse({ data: [] });
      if (rest[0] === "form" && method === "GET") return jsonResponse({ data: [] });
      if (rest[0] === "diff" && method === "GET") return jsonResponse({ data: [] });
      if (rest[0] === "view" && method === "POST") return jsonResponse({ data: { ok: true } });
      if (rest[0] === "model" && method === "POST") {
        if (session && body && body.model) { session.model = body.model; }
        return new Response(null, { status: 204 });
      }
      if (rest[0] === "agent" && method === "POST") {
        if (session && body && body.agent) { session.agent = body.agent; }
        return new Response(null, { status: 204 });
      }
      if (rest[0] === "prompt" && method === "POST") return handlePrompt(session, body, url);
      if (rest[0] === "interrupt" && method === "POST") return jsonResponse({ data: { ok: true } });
    }
    if (path === "api/experimental/flag") return jsonResponse(locWrap(url, F.flags));
    log({ unhandled: method + " " + path });
    return jsonResponse({ _tag: "NotFoundError", message: "Mock route not implemented: " + method + " /" + path }, 404);
  }

  function handlePrompt(session, body, url) {
    if (!session) return jsonResponse({ _tag: "NotFoundError", message: "Session not found" }, 404);
    const text = body && typeof body.text === "string" ? body.text : "";
    const now = Date.now();
    const requestedID = body && typeof body.id === "string" && /^msg_/.test(body.id) ? body.id : "";
    const inboxID = requestedID || "msg_in_" + now.toString(36);
    const delivery = body && (body.delivery === "queue" || body.delivery === "steer") ? body.delivery : "steer";
    if (!session._messages) {
      const key = keyForSession(session.id);
      session._messages = key ? F.messages[key].items.slice() : [];
    }
    const payload = { text, files: Array.isArray(body && body.files) ? body.files : [], agents: Array.isArray(body && body.agents) ? body.agents : [] };
    const user = { ...F.userMsg(inboxID, text, now), files: payload.files, agents: payload.agents };
    const inbox = { id: inboxID, sessionID: session.id, time: { created: now }, type: "user", payload, delivery };
    // Replace a duplicate optimistic message with the same ID if the client retried.
    session._messages = [user, ...session._messages.filter((m) => m.id !== inboxID)];
    session.time.updated = now;
    session.time.busy = now;
    broadcast("session.inbox.enqueued", { sessionID: session.id, inboxID, item: { type: "user", payload, delivery } }, { location: { directory: session.location.directory } });
    broadcast("session.inbox.delivered", { sessionID: session.id, inboxID }, { location: { directory: session.location.directory } });
    // Simulated answer after a short delay.
    setTimeout(() => simulateTurn(session, text, now), 450);
    return jsonResponse({ data: inbox });
  }

  let assistantSeq = 1;
  function simulateTurn(session, prompt, started) {
    const assistantID = "msg_asst_" + (assistantSeq++).toString(16) + "_" + Date.now().toString(36);
    const reply = simulatedReply(prompt, session);
    const loc = { directory: session.location.directory };
    const model = session.model || { id: "deepseek-v4.1-flash-free", providerID: "opencode", variant: "high" };
    broadcast("session.execution.started", { sessionID: session.id }, { location: loc });
    broadcast("session.step.started", { sessionID: session.id, assistantMessageID: assistantID, agent: session.agent || "build", model, started: Date.now() }, { location: loc, durable: { aggregateID: session.id, seq: 1, version: 2 } });
    broadcast("session.text.started", { sessionID: session.id, assistantMessageID: assistantID, ordinal: 0 }, { location: loc });
    const chunks = reply.match(/.{1,26}(\s|$)/g) || [reply];
    let delay = 120;
    for (const delta of chunks) {
      setTimeout(() => broadcast("session.text.delta", { sessionID: session.id, assistantMessageID: assistantID, ordinal: 0, delta }, { location: loc }), delay);
      delay += 35;
    }
    setTimeout(() => {
      const now = Date.now();
      broadcast("session.text.ended", { sessionID: session.id, assistantMessageID: assistantID, ordinal: 0, text: reply }, { location: loc, durable: { aggregateID: session.id, seq: 2, version: 3 } });
      broadcast("session.step.ended", { sessionID: session.id, assistantMessageID: assistantID, finish: "stop", rawFinish: "STOP", cost: 0, tokens: F.tokens(820 + prompt.length * 2, reply.length, 0, 0) }, { location: loc, durable: { aggregateID: session.id, seq: 3, version: 4 } });
      broadcast("session.execution.succeeded", { sessionID: session.id }, { location: loc, durable: { aggregateID: session.id, seq: 4, version: 5 } });
      broadcast("session.idle", { sessionID: session.id }, { location: loc });
      // Update in-memory messages for reloads / re-opens.
      const assistant = F.assistantMsg(assistantID, reply, now, model, 0, F.tokens(820 + prompt.length * 2, reply.length, 0, 0), null);
      assistant.time.created = now;
      const key = keyForSession(session.id);
      const messages = session._messages || (key ? F.messages[key].items : []);
      // newest-first list already has the user message at index 0
      messages.unshift(assistant);
      messages.unshift({ id: "msg_idle_" + now.toString(36), time: { created: now + 10 }, type: "idle", outcome: "succeeded" });
      session._messages = messages;
      session.time.updated = now;
      session.time.idle = now;
      delete session.time.busy;
      session.outcome = "succeeded";
      broadcast("session.usage.updated", { sessionID: session.id }, { location: loc });
    }, delay + 120);
  }

  function simulatedReply(prompt, session) {
    const p = prompt.toLowerCase();
    if (/quota|limit|usage/.test(p)) return "Quota check (simulated from the demo fixture): Gemini Weekly 71.2% left and resets in 4d 23h; Gemini 5-hour 60.3% left. The Claude/GPT weekly bucket is at 0%, and its 5-hour bucket is disabled on this plan.\n\nThis answer is generated locally by the ATool demo's mock backend — no model, network request, or Antigravity account was used.";
    if (/acp|direct|tos|terms|transport|mode/.test(p)) return "Current transport: " + (state.mode === "acp" ? "ACP" : "Direct") + ".\n\nDirect keeps OpenCode's prompt, tools, MCP, compaction and cache affinity, but using Antigravity OAuth inside OpenCode's loop is not ToS-compliant. ACP runs agy acp's own harness and is the supported route. Use the titlebar pill, the composer control, or /agy-acp to switch.\n\nThis is a simulated reply from the browser demo's mock backend.";
    if (/sync|import|mirror/.test(p)) return "Session sync is currently " + state.sync.scope + " (overwrite " + (state.sync.overwrite ? "on" : "off") + "). Antigravity stores are read-only; linked mirrors refresh when the watcher is enabled.\n\nSimulated reply — no Antigravity store was read or modified.";
    if (/update|upgrade|version|rollback/.test(p)) return "ATool v" + state.updates.installed + " is installed in this demo. Check the ATool panel for the simulated update center, release notes, logs and rollback.\n\nSimulated reply — nothing was downloaded or installed.";
    return "Simulation only — the real OpenCode UI is running against a mock backend inside your browser. No model was called for “" + prompt.slice(0, 80) + "”.\n\nIn a real OpenCode setup this is where DeepSeek V4.1 Flash Free (or your selected Antigravity model) would stream a response. Try asking about quota, ACP mode, sync, or updates for a state-aware simulated answer.";
  }

  async function handleRequest(event) {
    const url = new URL(event.request.url);
    if (url.origin !== self.location.origin) return;
    const rel = relPath(url);
    if (!rel.startsWith("api/") && !rel.startsWith("auth/")) return;
    event.respondWith(handle(event.request, url, rel));
  }

  self.addEventListener("fetch", handleRequest);
  self.addEventListener("message", (event) => {
    const data = event.data || {};
    const port = event.ports && event.ports[0];
    if (data.type === "MOCK_RESET") {
      resetState();
      if (port) port.postMessage({ ok: true });
      return;
    }
    if (data.type === "MOCK_STATE") {
      if (port) port.postMessage({ ok: true, logs: logs.slice(-200), state: { mode: state.mode, task: state.task, sync: state.sync, updates: state.updates, orchestrator: state.orchestrator, sessions: state.sessions.map((s) => ({ id: s.id, title: s.title })) } });
    }
  });

  // Expose minimal helpers for tests.
  self.OC_MOCK = { logs, state, broadcast, resetState };
})();
