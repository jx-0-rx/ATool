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
    sync: { enabled: false, scope: "off", stores: [], overwrite: false, links: 0, paused: 0, watcher: false, baselineAt: F.now, updatedAt: F.now },
    updates: { installed: "0.6.12", previous: "", rollbackAvailable: false, staged: "", latest: "0.6.12", checked: null, message: "" },
    introShown: false,
    orchestrator: {
      current: { plannerLabel: "", executorLabel: "", plannerModelID: "", plannerEffort: "", executorModelID: "", executorEffort: "" },
      candidates: [
        { id: "demo-model-a", name: "Demo Model A", label: "Demo Model A", variants: ["low", "medium", "high"], defaultVariant: "medium" },
        { id: "demo-model-b", name: "Demo Model B", label: "Demo Model B", variants: ["low", "medium", "high"], defaultVariant: "medium" },
      ],
    },
    imported: [],
    sessions: JSON.parse(JSON.stringify(F.sessions)),
    nextSeq: 100,
  };

  function resetState() {
    state.mode = "direct";
    state.task = { plan: "", pending: "", sessionID: "" };
    state.sync = { enabled: false, scope: "off", stores: [], overwrite: false, links: 0, paused: 0, watcher: false, baselineAt: F.now, updatedAt: F.now };
    state.updates = { installed: "0.6.12", previous: "", rollbackAvailable: false, staged: "", latest: "0.6.12", checked: null, message: "" };
    state.introShown = false;
    state.orchestrator.current = { plannerLabel: "", executorLabel: "", plannerModelID: "", plannerEffort: "", executorModelID: "", executorEffort: "" };
    state.imported = [];
    state.sessions = JSON.parse(JSON.stringify(F.sessions));
    state.nextSeq = 100;
    logs.length = 0;
  }

  // -------- helpers --------
  const jsonResponse = (data, status = 200, extra = {}) =>
    new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra } });
  const relPath = (url) => url.pathname.startsWith(PREFIX) ? url.pathname.slice(PREFIX.length) : url.pathname.replace(/^\//, "");
  const projectByDir = (dir) => F.projects.find((p) => p.canonical === dir) || F.P1;
  const queryDir = (url) => url.searchParams.get("location[directory]") || url.searchParams.get("location%5Bdirectory%5D") || "";
  const defaultSession = () => state.sessions[0];
  const baseLocation = (url) => ({ directory: queryDir(url) || F.ROOT });
  const locWrap = (url, data) => ({ location: baseLocation(url), data });

  function usagePayload() {
    // Public demo: no quota or usage plan data is simulated or displayed.
    return { groups: [], sessions: [] };
  }

  function updateInfoPayload() {
    return {
      currentVersion: state.updates.installed,
      installedVersion: state.updates.installed,
      previousVersion: state.updates.previous,
      rollbackAvailable: state.updates.rollbackAvailable,
      stagedVersion: state.updates.staged || undefined,
      logPath: "/demo/atool/update.log",
      stateFile: "/demo/atool/update-state.json",
      backupDir: "/demo/atool/backups",
    };
  }

  function taskModePayload(sessionID) {
    const plan = state.task.plan;
    let effective = state.mode;
    if (plan) {
      if (plan.startsWith("acp")) effective = "acp";
      else if (plan.startsWith("direct")) effective = "direct";
    }
    return { transport: state.mode, effective, plan: state.task.plan, pending: state.task.pending, sessionID: sessionID || state.task.sessionID || (defaultSession() && defaultSession().id) || "", active: Boolean(plan) };
  }

  function rpcResult(method, input) {
    switch (method) {
      case "mode": return { transport: state.mode };
      case "setMode": {
        const next = input.transport === "acp" ? "acp" : "direct";
        state.mode = next;
        log({ rpc: method, next });
        return { transport: next, modelCount: 2 };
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
        return taskModePayload(state.task.sessionID || (defaultSession() && defaultSession().id) || "");
      }
      case "usage": return usagePayload();
      case "status": return { connected: true, modelCount: 2, binary: "/demo/agy", agyVersion: "demo", transport: state.mode };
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
            F.assistantMsg("msg_imp_a_" + now.toString(36), "Imported from Antigravity: " + (item.preview || item.title) + ".\n\nThis simulated import keeps the original Antigravity conversation read-only. The copied transcript contains " + item.stepCount + " steps and two messages.", now - 1000, { id: "demo-model", providerID: "opencode", variant: "high" }, 0, F.tokens(900, 70, 0, 0), null),
            F.userMsg("msg_imp_u_" + now.toString(36), "Continue the Antigravity conversation: " + item.title, now - 2000),
          ];
          const imported = {
            id: sid, projectID: F.P1.id, agent: "build",
            model: { id: "demo-model", providerID: "opencode", variant: "high" },
            cost: 0, tokens: F.tokens(900, 70, 0, 0), outcome: "succeeded",
            time: { created: now, updated: now, idle: now, viewed: now },
            title: item.title + " (imported)", location: { directory: F.ROOT }, _messages: messages, imported: true,
          };
          state.sessions.unshift(imported);
          broadcast("session.created", { sessionID: sid, slug: "imported", version: F.info.version, projectID: F.P1.id, location: { directory: F.ROOT }, subpath: "", title: imported.title, agent: "build", model: imported.model }, { location: { directory: F.ROOT }, durable: { aggregateID: sid, seq: 0, version: 1 } });
        }
        return { sessionID: sid, userMessages: 2, assistantMessages: 2 };
      }
      case "reloadModels": return { modelCount: 2 };
      case "checkUpdate": {
        const updateAvailable = state.updates.installed !== state.updates.latest;
        state.updates.checked = updateAvailable ? { latestVersion: state.updates.latest, updateAvailable: true } : { latestVersion: state.updates.latest, updateAvailable: false };
        return {
          currentVersion: state.updates.installed, latestVersion: state.updates.latest, updateAvailable,
          releaseName: "ATool v" + state.updates.latest + " - Interactive website demo (simulated feed)",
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
        const prev = state.updates.previous || "0.5.6";
        state.updates.installed = prev;
        state.updates.previous = "";
        state.updates.rollbackAvailable = false;
        state.updates.staged = "";
        state.updates.checked = null;
        return { installedVersion: prev };
      }
      case "releaseNotes": return { releases: releaseNotes() };
      case "readUpdateLog": return { path: "/demo/atool/update.log", content: logText() };
      case "openUpdateLog": return { opened: false, path: "/demo/atool/update.log" };
      case "intro": return {
        shown: Boolean(state.introShown),
        body: "ATool v" + state.updates.installed + " - local hub for OpenCode, Google Antigravity, Claude Code and Codex.\n\n" +
          "What it does\n- Shares models and conversations across the four apps; each app keeps its own harness, tools and permissions.\n" +
          "- /use in Claude Code, the Claude app, Remote Control and Antigravity chat; Codex app menu with atool connect codex-app; All providers in the ATool Providers panel.\n\n" +
          "Requirements\n- Node.js 18+ is the only hard requirement. agy is optional and needed only for Antigravity's own models in OpenCode, Claude Code and Codex.\n\n" +
          "★ Star ATool on GitHub: https://github.com/jx-0-rx/ATool\nWebsite and docs: https://jx-0-rx.github.io/ATool/\n\n" +
          "ATool is an unofficial community project, not affiliated with Google or OpenCode.",
      };
      case "markIntroShown": state.introShown = true; return { shown: true };
      case "openRepository": return { opened: false, url: "https://github.com/jx-0-rx/ATool" };
      case "uninstallAtool": return { removed: false, simulated: true, message: "Uninstall is disabled in this browser demo." };
      case "quotaReport": return { posted: 0 };
      default: throw Object.assign(new Error("Unknown mock RPC: " + method), { status: 404 });
    }
  }

  function catalogPayload() {
    return {
      models: F.models.map((model) => ({
        id: model.id,
        name: model.name,
        variants: (model.variants || []).map((variant) => variant.id),
        defaultVariant: (model.experimental && model.experimental.defaultVariant) || "medium",
      })),
    };
  }

  function antigravitySessions() {
    // No Antigravity conversations are included in the public demo.
    return [];
  }

  function releaseNotes() {
    return [
      {
        tag: "v0.6.12",
        version: "0.6.12",
        name: "ATool v0.6.12 - Public release notes (simulated feed)",
        url: "https://github.com/jx-0-rx/ATool/releases/tag/v0.6.12",
        publishedAt: new Date(F.now).toISOString(),
        prerelease: false,
        notes: "Simulated release notes for the browser demo. No download or installation happens in this demo.",
      },
    ];
  }

  function logText() {
    return [
      "2026-01-01T00:00:00Z [update] OK version=0.6.12 source=demo",
      "2026-01-01T00:00:00Z [mode] OK transport=direct",
      "2026-01-01T00:00:00Z [demo] INFO in-browser mock backend (no real commands were executed)",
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
  // Sessions are created empty in this public demo. Messages exist only after
  // the visitor sends a prompt, and live in memory until reset.
  function sessionInfo(s) {
    if (!s || typeof s !== "object") return s;
    const { _messages, ...rest } = s;
    return rest;
  }
  function messagesFor(session) {
    if (!session) return [];
    if (!Array.isArray(session._messages)) session._messages = [];
    return session._messages;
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
    if (path === "api/shell" && method === "GET") return jsonResponse(locWrap(url, []));
    if (path === "api/worktree/refresh" && method === "POST") return jsonResponse([{ directory: F.P1.canonical }]);
    if (path === "api/vcs/diff" && method === "GET") return jsonResponse(locWrap(url, []));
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
      const sorted = list.slice().sort((a, b) => b.time.updated - a.time.updated).map(sessionInfo);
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
        model: (body && body.model) || { id: "demo-model", providerID: "opencode", variant: "high" },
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
        return jsonResponse({ data: messagesFor(session).slice() });
      }
      if (rest[0] === "context" && method === "GET") {
        if (!session) return jsonResponse({ _tag: "NotFoundError", message: "Session not found" }, 404);
        return jsonResponse({ data: messagesFor(session).slice() });
      }
      if (rest[0] === "inbox" && method === "GET") return jsonResponse({ data: [] });
      if (rest[0] === "message" && rest[1] && method === "GET") {
        const mid = decodeURIComponent(rest[1]);
        const found = messagesFor(session).find((m) => m.id === mid);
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
    const existing = messagesFor(session);
    const payload = { text, files: Array.isArray(body && body.files) ? body.files : [], agents: Array.isArray(body && body.agents) ? body.agents : [] };
    const user = { ...F.userMsg(inboxID, text, now), files: payload.files, agents: payload.agents };
    const inbox = { id: inboxID, sessionID: session.id, time: { created: now }, type: "user", payload, delivery };
    // Replace a duplicate optimistic message with the same ID if the client retried.
    session._messages = [user, ...existing.filter((m) => m.id !== inboxID)];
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
    const model = session.model || { id: "demo-model", providerID: "opencode", variant: "high" };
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
      const messages = messagesFor(session);
      // newest-first list already has the user message at index 0
      messages.unshift(assistant);
      messages.unshift({ id: "msg_idle_" + now.toString(36), time: { created: now + 10 }, type: "idle", outcome: "succeeded" });
      session.time.updated = now;
      session.time.idle = now;
      delete session.time.busy;
      session.outcome = "succeeded";
      broadcast("session.usage.updated", { sessionID: session.id }, { location: loc });
    }, delay + 120);
  }

  function simulatedReply(prompt, session) {
    const p = String(prompt || "").toLowerCase();
    if (/quota|limit|usage/.test(p)) {
      return "Quota data is intentionally not included in this public demo. No account, plan or usage information is simulated or displayed.\n\nThis answer is generated locally by the ATool demo's mock backend — no model, network request, or Antigravity account was used.";
    }
    if (/acp|direct|tos|terms|transport|mode/.test(p)) {
      return "Current transport in this demo: " + (state.mode === "acp" ? "ACP" : "Direct") + ".\n\nDirect keeps OpenCode's prompt, tools, MCP, compaction and cache affinity, but using Antigravity OAuth inside OpenCode's loop is not ToS-compliant. ACP runs agy acp's own harness and is the supported route. This is a simulated reply from the browser demo's mock backend.";
    }
    if (/sync|import|mirror/.test(p)) {
      return "Session sync is currently " + state.sync.scope + " (overwrite " + (state.sync.overwrite ? "on" : "off") + "). No imported conversations are included in this public demo.\n\nSimulated reply — no Antigravity store was read or modified.";
    }
    if (/update|upgrade|version|rollback/.test(p)) {
      return "ATool v" + state.updates.installed + " is installed in this demo. Check the ATool panel for the simulated update center and release notes.\n\nSimulated reply — nothing was downloaded or installed.";
    }
    return "Simulation only — the OpenCode UI is running against a mock backend inside your browser. No model was called for “" + String(prompt || "").slice(0, 80) + "”.\n\nThis public demo starts with no chat history and no quota data. This answer is generated locally by the ATool demo's mock backend.";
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
