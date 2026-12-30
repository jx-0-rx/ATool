// ATool for OpenCode Desktop (Rune, plugin API contract 1.22+).
// Window half: titlebar status pill, composer pill + limits/mode popover,
// ATool side panel, Home welcome card, Settings page and palette commands.
// It talks to the ATool server plugin over its existing RPC
// (`antigravity-local/{mode,setMode,taskMode,setTaskMode,usage,status,catalog,reloadModels,updateInfo,checkUpdate}`).

const plugin = require("@opencode/plugin");
const fmt = require("./format.js");
const render = require("./render.js");

const REFRESH_INTERVALS = Object.freeze([15, 30, 60, 120, 300]);
const DEFAULT_PREFS = Object.freeze({
  showTitlebar: true,
  titlebarContent: "both",
  composerPlacement: "inside",
  pillContent: "full",
  showHomeCard: true,
  quotaMetric: "weekly",
  quotaPrecision: "one",
  showDisabledBuckets: true,
  autoRefresh: true,
  refreshIntervalSec: 60,
  density: "comfortable",
  showPanelSession: true,
  showPanelProvider: true,
  showPanelUpdates: true,
});

function pickChoice(value, allowed, fallback) {
  return typeof value === "string" && allowed.indexOf(value) !== -1 ? value : fallback;
}

function sanitizePrefs(raw) {
  const value = raw && typeof raw === "object" ? raw : {};
  const interval = Number(value.refreshIntervalSec);
  const legacyPlacement =
    typeof value.showComposerPill === "boolean"
      ? value.showComposerPill
        ? "inside"
        : "hidden"
      : DEFAULT_PREFS.composerPlacement;
  return {
    showTitlebar: typeof value.showTitlebar === "boolean" ? value.showTitlebar : DEFAULT_PREFS.showTitlebar,
    titlebarContent: pickChoice(value.titlebarContent, ["both", "mode", "quota"], DEFAULT_PREFS.titlebarContent),
    composerPlacement: pickChoice(value.composerPlacement, ["above", "inside", "hidden"], legacyPlacement),
    pillContent: pickChoice(value.pillContent, ["full", "compact", "quota", "icon"], DEFAULT_PREFS.pillContent),
    showHomeCard: typeof value.showHomeCard === "boolean" ? value.showHomeCard : DEFAULT_PREFS.showHomeCard,
    quotaMetric: pickChoice(value.quotaMetric, ["weekly", "fiveHour", "lowest"], DEFAULT_PREFS.quotaMetric),
    quotaPrecision: pickChoice(value.quotaPrecision, ["one", "whole"], DEFAULT_PREFS.quotaPrecision),
    showDisabledBuckets:
      typeof value.showDisabledBuckets === "boolean" ? value.showDisabledBuckets : DEFAULT_PREFS.showDisabledBuckets,
    autoRefresh: typeof value.autoRefresh === "boolean" ? value.autoRefresh : DEFAULT_PREFS.autoRefresh,
    refreshIntervalSec: REFRESH_INTERVALS.indexOf(interval) !== -1 ? interval : DEFAULT_PREFS.refreshIntervalSec,
    density: pickChoice(value.density, ["comfortable", "compact"], DEFAULT_PREFS.density),
    showPanelSession:
      typeof value.showPanelSession === "boolean" ? value.showPanelSession : DEFAULT_PREFS.showPanelSession,
    showPanelProvider:
      typeof value.showPanelProvider === "boolean" ? value.showPanelProvider : DEFAULT_PREFS.showPanelProvider,
    showPanelUpdates:
      typeof value.showPanelUpdates === "boolean" ? value.showPanelUpdates : DEFAULT_PREFS.showPanelUpdates,
  };
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error && error.message ? error.message : error);
}

function summarizeErrors(errors) {
  if (!errors || errors.length === 0) return "";
  let first = String(errors[0] || "Unknown error");
  const lower = first.toLowerCase();
  if (lower.indexOf("rpc is unavailable") !== -1 || lower.indexOf("rpc.unavailable") !== -1) {
    first = "ATool server plugin is not active on this OpenCode server. Reload OpenCode with ATool installed and press Retry.";
  }
  if (errors.length > 1) first += " (" + (errors.length - 1) + " more check" + (errors.length > 2 ? "s" : "") + " failed)";
  return first;
}

module.exports = plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server");
  const Servers = ctx.GetService("Servers");
  const Sessions = ctx.GetService("Sessions");
  const Composer = ctx.GetService("Composer");
  const Layout = ctx.GetService("Layout");
  const Store = ctx.GetService("Store");
  const Toast = ctx.GetService("Toast");
  const Popover = ctx.GetService("Popover");
  const Dialog = ctx.GetService("Dialog");
  const Tabs = ctx.GetService("Tabs");
  const System = ctx.GetService("System");
  const changed = ctx.CreateSignal();
  const prefsStore = Store.Value("prefs", Object.assign({}, DEFAULT_PREFS));
  const STAR_URL = "https://github.com/jx-0-rx/ATool";
  // Reactive in-memory tick: slot renders read it so the host repaints slot
  // content whenever state changes (signals alone do not always invalidate
  // slot roots such as composer.toolbar in Desktop 1.1.1).
  const renderTick = typeof Store.Memory === "function" ? Store.Memory("render-tick", 0) : null;

  function readRenderTick() {
    if (!renderTick) return 0;
    try {
      return renderTick.Get() || 0;
    } catch (error) {
      return 0;
    }
  }

  let disposed = false;
  let pendingRefreshTimer = null;
  let periodicTimer = null;
  let refreshPromise = null;
  let refreshQueued = false;
  let startupKickScheduled = false;
  let introTimer = null;
  let introScheduledFor = "";
  let windowMetrics = { width: 0, height: 0 };
  const startupKickTimers = [];
  const contributionHandles = [];

  function track(handle) {
    if (handle && typeof handle.Refresh === "function") contributionHandles.push(handle);
    return handle;
  }

  function currentRoutedId() {
    try {
      const routed = Sessions.Routed();
      return routed && typeof routed.id === "string" ? routed.id : "";
    } catch (error) {
      return "";
    }
  }

  function currentRoutedDirectory() {
    try {
      const routed = Sessions.Routed();
      return routed && typeof routed.directory === "string" ? routed.directory : "";
    } catch (error) {
      return "";
    }
  }

  function isLive() {
    try {
      return Server.IsLive() === true;
    } catch (error) {
      return false;
    }
  }

  const state = {
    loaded: false,
    loading: false,
    refreshing: false,
    mode: "acp",
    taskMode: null,
    usage: null,
    status: null,
    catalog: null,
    updateInfo: null,
    updateCheck: null,
    checkingUpdate: false,
    updateBusy: "",
    updateMessage: "",
    releases: null,
    selectedRelease: "",
    updateLog: null,
    sync: null,
    syncBusy: false,
    sessions: null,
    sessionsLoading: false,
    sessionsError: "",
    importingId: "",
    orchestrator: null,
    orchestratorDraft: null,
    orchestratorDirty: false,
    orchestratorSaving: false,
    quotaPosting: false,
    switching: false,
    reloadingModels: false,
    taskTarget: "session",
    error: "",
    lastUpdated: 0,
    lastAutoAttempt: 0,
    routedSessionId: currentRoutedId(),
    routedDirectory: currentRoutedDirectory(),
    prefs: sanitizePrefs(prefsStore.Get()),
  };

  function fire() {
    if (disposed) return;
    if (renderTick) {
      try {
        renderTick.Set(readRenderTick() + 1);
      } catch (error) {}
    }
    changed.Fire();
    for (const handle of contributionHandles) {
      try {
        handle.Refresh();
      } catch (error) {}
    }
  }

  function rpc(method, input) {
    return fmt.rpcCall(Server, method, input || {});
  }

  function settle(method, input) {
    return rpc(method, input).then(
      (data) => ({ ok: true, data: data }),
      (error) => ({ ok: false, error: errorMessage(error) })
    );
  }

  function normalizeRefreshArgs(arg) {
    if (typeof arg === "boolean") return { force: arg };
    if (arg && typeof arg === "object") return arg;
    return {};
  }

  function refresh(arg) {
    const options = normalizeRefreshArgs(arg);
    if (disposed) return Promise.resolve(state);
    if (!isLive()) {
      state.error = "OpenCode server is not connected.";
      state.loading = false;
      state.refreshing = false;
      fire();
      return Promise.resolve(state);
    }
    const now = Date.now();
    if (!options.force && now - state.lastAutoAttempt < (options.minIntervalMs || 6000)) {
      return refreshPromise || Promise.resolve(state);
    }
    if (refreshPromise) {
      // Never let an older in-flight read clobber a forced refresh issued after
      // a user action (mode switch, manual Retry, reload). Wait for it, then re-read,
      // coalescing repeated forced calls into a single follow-up refresh.
      if (!options.force) return refreshPromise;
      if (refreshQueued) return refreshPromise;
      refreshQueued = true;
      return refreshPromise.then(function () {
        refreshQueued = false;
        return refresh(options);
      });
    }
    if (!options.force) state.lastAutoAttempt = now;
    state.loading = !state.loaded;
    state.refreshing = true;
    fire();

    const sessionId = options.sessionId !== undefined ? options.sessionId : state.routedSessionId;
    const jobs = [
      { key: "mode", method: "mode", input: {} },
      { key: "usage", method: "usage", input: {} },
      { key: "status", method: "status", input: {} },
      { key: "catalog", method: "catalog", input: {} },
      { key: "updateInfo", method: "updateInfo", input: {} },
      { key: "sync", method: "sessionSync", input: {} },
      { key: "orchestrator", method: "orchestrator", input: {} },
    ];
    if (sessionId) jobs.push({ key: "taskMode", method: "taskMode", input: { sessionID: sessionId } });

    refreshPromise = Promise.all(jobs.map((job) => settle(job.method, job.input)))
      .then((results) => {
        const errors = [];
        const byKey = {};
        jobs.forEach((job, index) => {
          byKey[job.key] = results[index];
        });
        if (byKey.mode.ok) {
          const mode = fmt.normalizeMode(byKey.mode.data && byKey.mode.data.transport);
          if (mode) state.mode = mode;
        } else {
          errors.push(byKey.mode.error);
        }
        if (byKey.usage.ok) {
          const data = byKey.usage.data;
          if (data && typeof data === "object" && Array.isArray(data.groups) && Array.isArray(data.sessions)) state.usage = data;
        } else {
          errors.push(byKey.usage.error);
        }
        if (byKey.status.ok) {
          if (byKey.status.data && typeof byKey.status.data === "object") state.status = byKey.status.data;
        } else {
          errors.push(byKey.status.error);
        }
        if (byKey.catalog.ok) {
          if (byKey.catalog.data && typeof byKey.catalog.data === "object" && Array.isArray(byKey.catalog.data.models)) {
            state.catalog = byKey.catalog.data;
          }
        } else {
          errors.push(byKey.catalog.error);
        }
        if (byKey.updateInfo.ok) {
          if (byKey.updateInfo.data && typeof byKey.updateInfo.data === "object") state.updateInfo = byKey.updateInfo.data;
        } else {
          errors.push(byKey.updateInfo.error);
        }
        if (byKey.sync) {
          state.sync =
            byKey.sync.ok && byKey.sync.data && typeof byKey.sync.data === "object" ? byKey.sync.data : null;
        }
        if (byKey.orchestrator) {
          if (byKey.orchestrator.ok && byKey.orchestrator.data && typeof byKey.orchestrator.data === "object") {
            state.orchestrator = byKey.orchestrator.data;
            if (!state.orchestratorDirty || !state.orchestratorDraft) {
              state.orchestratorDraft = draftFromOrchestrator(state.orchestrator);
              state.orchestratorDirty = false;
            }
          } else if (!state.orchestratorDirty) {
            state.orchestrator = null;
            state.orchestratorDraft = null;
          }
        }
        if (byKey.taskMode) {
          // Ignore a stale answer if the user switched sessions mid-refresh.
          if (sessionId === state.routedSessionId) {
            if (byKey.taskMode.ok) state.taskMode = byKey.taskMode.data && typeof byKey.taskMode.data === "object" ? byKey.taskMode.data : null;
            else if (sessionId) errors.push(byKey.taskMode.error);
          }
        } else if (!sessionId) {
          state.taskMode = null;
        }
        state.error = summarizeErrors(errors);
        state.loaded = true;
        state.loading = false;
        state.refreshing = false;
        state.lastUpdated = Date.now();
        refreshPromise = null;
        fire();
        // Repaint plugin slots once more after the frame that delivered the data
        // and shortly after startup, when the composer toolbar has mounted.
        if (typeof task !== "undefined" && typeof task.defer === "function") {
          task.defer(function () {
            if (!disposed) fire();
          });
        }
        scheduleStartupKick();
        maybeShowInstallIntro();
        return state;
      })
      .catch((error) => {
        state.error = summarizeErrors([errorMessage(error)]);
        state.loading = false;
        state.refreshing = false;
        refreshPromise = null;
        fire();
        return state;
      });
    return refreshPromise;
  }

  function refreshTaskMode(sessionId) {
    if (disposed) return Promise.resolve();
    if (!sessionId) {
      state.taskMode = null;
      fire();
      return Promise.resolve();
    }
    return settle("taskMode", { sessionID: sessionId }).then((result) => {
      if (disposed || state.routedSessionId !== sessionId) return;
      if (result.ok) {
        state.taskMode = result.data && typeof result.data === "object" ? result.data : null;
        fire();
      }
    });
  }

  function setMode(next) {
    const target = fmt.normalizeMode(next);
    if (!target || disposed || state.switching) return Promise.resolve();
    state.switching = true;
    fire();
    return rpc("setMode", { transport: target })
      .then((data) => {
        const mode = fmt.normalizeMode(data && data.transport) || target;
        state.mode = mode;
        if (state.status && typeof state.status === "object") {
          const nextStatus = Object.assign({}, state.status, { transport: mode });
          if (data && typeof data.modelCount === "number") nextStatus.modelCount = data.modelCount;
          state.status = nextStatus;
        }
        Toast.Success(
          "ATool mode",
          mode === "direct"
            ? "Switched to Direct — OpenCode keeps its tools, MCP and context."
            : "Switched to ACP — agy acp runs its own agent loop and tools."
        );
        return refresh({ force: true, sessionId: state.routedSessionId });
      })
      .catch((error) => {
        Toast.Error("ATool mode", "Could not switch mode: " + errorMessage(error));
      })
      .then(() => {
        state.switching = false;
        fire();
      });
  }

  function flipTaskMode() {
    if (disposed || state.switching) return Promise.resolve();
    const task = fmt.describeTaskState(state.taskMode);
    const sessionId = state.routedSessionId;
    const flipped = task && task.active ? fmt.flipPlan(task.plan) : "";
    if (!sessionId || !flipped) return setMode(state.mode === "acp" ? "direct" : "acp");
    state.switching = true;
    fire();
    return rpc("setTaskMode", { sessionID: sessionId, plan: flipped })
      .then((data) => {
        state.taskMode = data && typeof data === "object" ? data : state.taskMode;
        const effective = fmt.modeLabel(data && data.effective);
        Toast.Success("ATool task plan", "Task plan flipped to " + fmt.planLabel(flipped) + " (effective " + effective + ").");
      })
      .catch((error) => {
        Toast.Error("ATool task plan", "Could not flip the task plan: " + errorMessage(error));
      })
      .then(() => {
        state.switching = false;
        fire();
      });
  }

  function clearTaskOverride() {
    if (disposed || state.switching) return Promise.resolve();
    const sessionId = state.routedSessionId;
    if (!sessionId) return Promise.resolve();
    state.switching = true;
    fire();
    return rpc("setTaskMode", { sessionID: sessionId, plan: "off" })
      .then((data) => {
        state.taskMode = data && typeof data === "object" ? data : null;
        Toast.Info("ATool task plan", "Task override cleared. Global mode is " + fmt.modeLabel(state.mode) + ".");
      })
      .catch((error) => {
        Toast.Error("ATool task plan", "Could not clear the task override: " + errorMessage(error));
      })
      .then(() => {
        state.switching = false;
        fire();
      });
  }

  const TASK_PLANS = ["off", "direct", "acp", "direct->acp", "acp->direct", "direct<->acp", "acp<->direct"];

  function setTaskTarget(target) {
    const next = target === "next" ? "next" : "session";
    if (disposed || state.taskTarget === next) return;
    state.taskTarget = next;
    fire();
  }

  function applyTaskPlan(plan, target) {
    if (disposed || state.switching) return Promise.resolve();
    const normalized = TASK_PLANS.indexOf(plan) !== -1 ? plan : "off";
    const useNext = target === "next" || (target === undefined && state.taskTarget === "next");
    const sessionId = state.routedSessionId || currentRoutedId();
    if (!useNext && !sessionId) {
      Toast.Error("ATool task plan", "Open a session before assigning a task plan to it.");
      return Promise.resolve();
    }
    state.switching = true;
    fire();
    const input = useNext ? { plan: normalized } : { sessionID: sessionId, plan: normalized };
    return rpc("setTaskMode", input)
      .then((data) => {
        if (useNext) {
          Toast.Success(
            "ATool task plan",
            normalized === "off"
              ? "Pending next-task plan cleared."
              : "The next task will start with " + fmt.planLabel(normalized) + "."
          );
          return refreshTaskMode(sessionId);
        }
        state.taskMode = data && typeof data === "object" ? data : null;
        Toast.Success(
          "ATool task plan",
          normalized === "off"
            ? "Task override cleared. Global mode is " + fmt.modeLabel(state.mode) + "."
            : "Task plan set to " + fmt.planLabel(normalized) + " (effective " + fmt.modeLabel(data && data.effective) + ")."
        );
        return data;
      })
      .catch((error) => {
        Toast.Error("ATool task plan", "Could not update the task plan: " + errorMessage(error));
      })
      .then(() => {
        state.switching = false;
        fire();
      });
  }

  function confirmAction(options) {
    return new Promise(function (resolve) {
      try {
        if (Dialog && typeof Dialog.ConfirmAsync === "function") {
          Promise.resolve(Dialog.ConfirmAsync(options)).then(
            function (value) {
              resolve(value === true);
            },
            function () {
              resolve(false);
            }
          );
          return;
        }
      } catch (error) {}
      Toast.Error("ATool", "The confirmation dialog is unavailable.");
      resolve(false);
    });
  }

  function draftFromOrchestrator(payload) {
    const current = payload && payload.current && typeof payload.current === "object" ? payload.current : {};
    return {
      plannerModelID: String(current.plannerModelID || ""),
      plannerEffort: String(current.plannerEffort || ""),
      executorModelID: String(current.executorModelID || ""),
      executorEffort: String(current.executorEffort || ""),
    };
  }

  function refreshUpdateInfoFromServer() {
    return settle("updateInfo", {}).then(function (result) {
      if (result.ok && result.data && typeof result.data === "object") state.updateInfo = result.data;
      fire();
      return result;
    });
  }

  function downloadUpdate() {
    if (disposed || state.updateBusy) return Promise.resolve();
    state.updateBusy = "download";
    state.updateMessage = "";
    fire();
    return rpc("downloadUpdate", {})
      .then(function (data) {
        const version = data && (data.latestVersion || data.installedVersion) ? data.latestVersion || data.installedVersion : "";
        state.updateMessage = version ? "v" + version + " downloaded and verified." : "Update downloaded and verified.";
        Toast.Success("ATool update downloaded", state.updateMessage + " Install it from the ATool panel.");
        return refreshUpdateInfoFromServer();
      })
      .catch(function (error) {
        Toast.Error("ATool update download", "Could not download the update: " + errorMessage(error));
      })
      .then(function () {
        state.updateBusy = "";
        fire();
      });
  }

  function installUpdate() {
    if (disposed || state.updateBusy) return Promise.resolve();
    const info = state.updateInfo || {};
    const check = state.updateCheck || {};
    const version = info.stagedVersion || check.latestVersion || "";
    return confirmAction({
      title: version ? "Install ATool v" + version + "?" : "Install ATool update?",
      body: "The installed ATool files are replaced. Reload or restart OpenCode afterwards. Your settings are preserved.",
      confirmLabel: "Install update",
      cancelLabel: "Cancel",
    }).then(function (ok) {
      if (!ok || disposed) return;
      state.updateBusy = "install";
      state.updateMessage = "";
      fire();
      return rpc("installUpdate", {})
        .then(function (data) {
          const installed =
            data && (data.installedVersion || data.latestVersion) ? data.installedVersion || data.latestVersion : version;
          state.updateMessage = installed
            ? "Installed v" + installed + ". Reload or restart OpenCode to use it."
            : "Update installed. Reload or restart OpenCode to use it.";
          Toast.Success("ATool updated", state.updateMessage);
          return refreshUpdateInfoFromServer();
        })
        .catch(function (error) {
          Toast.Error("ATool update install", "Could not install the update: " + errorMessage(error));
        })
        .then(function () {
          state.updateBusy = "";
          fire();
        });
    });
  }

  function rollbackUpdate() {
    if (disposed || state.updateBusy) return Promise.resolve();
    const info = state.updateInfo || {};
    return confirmAction({
      title: "Roll back ATool?",
      body:
        "Restore the previous ATool version" +
        (info.previousVersion ? " (v" + info.previousVersion + ")" : "") +
        "? Reload or restart OpenCode afterwards.",
      confirmLabel: "Roll back",
      cancelLabel: "Cancel",
      destructive: true,
    }).then(function (ok) {
      if (!ok || disposed) return;
      state.updateBusy = "rollback";
      state.updateMessage = "";
      fire();
      return rpc("rollbackUpdate", {})
        .then(function (data) {
          const installed = data && data.installedVersion ? data.installedVersion : "";
          state.updateMessage = installed
            ? "Rolled back to v" + installed + ". Reload or restart OpenCode to use it."
            : "Rollback complete. Reload or restart OpenCode to use it.";
          Toast.Success("ATool rolled back", state.updateMessage);
          return refreshUpdateInfoFromServer();
        })
        .catch(function (error) {
          Toast.Error("ATool rollback", "Could not roll back: " + errorMessage(error));
        })
        .then(function () {
          state.updateBusy = "";
          fire();
        });
    });
  }

  function toggleReleases() {
    if (disposed || state.updateBusy) return Promise.resolve();
    if (Array.isArray(state.releases)) {
      state.releases = null;
      state.selectedRelease = "";
      fire();
      return Promise.resolve();
    }
    state.updateBusy = "releases";
    fire();
    return rpc("releaseNotes", { limit: 6 })
      .then(function (data) {
        const list = data && Array.isArray(data.releases) ? data.releases : [];
        state.releases = list;
        state.selectedRelease = list.length > 0 && list[0].tag ? String(list[0].tag) : "";
      })
      .catch(function (error) {
        Toast.Error("ATool releases", "Could not load release notes: " + errorMessage(error));
      })
      .then(function () {
        state.updateBusy = "";
        fire();
      });
  }

  function selectRelease(tag) {
    if (disposed) return;
    const next = String(tag || "");
    state.selectedRelease = state.selectedRelease === next ? "" : next;
    fire();
  }

  function toggleUpdateLog() {
    if (disposed || state.updateBusy) return Promise.resolve();
    if (state.updateLog) {
      state.updateLog = null;
      fire();
      return Promise.resolve();
    }
    state.updateBusy = "log";
    fire();
    return rpc("readUpdateLog", {})
      .then(function (data) {
        state.updateLog =
          data && typeof data === "object"
            ? { path: String(data.path || ""), content: String(data.content || "") }
            : null;
      })
      .catch(function (error) {
        Toast.Error("ATool log", "Could not read the ATool log: " + errorMessage(error));
      })
      .then(function () {
        state.updateBusy = "";
        fire();
      });
  }

  function openUpdateLog() {
    if (disposed || state.updateBusy) return Promise.resolve();
    return rpc("openUpdateLog", {})
      .then(function (data) {
        if (!data || data.opened !== true) {
          Toast.Info("ATool log", "ATool log: " + ((data && data.path) || "path unavailable"));
        }
      })
      .catch(function (error) {
        Toast.Error("ATool log", "Could not open the ATool log: " + errorMessage(error));
      });
  }

  function uninstallAtool() {
    if (disposed || state.updateBusy) return Promise.resolve();
    return confirmAction({
      title: "Uninstall ATool?",
      body:
        "Removes the Antigravity provider, companion plugin, Desktop GUI link, Antigravity bridge plugin and ATool data files from this machine. Reload or restart OpenCode afterwards.",
      confirmLabel: "Uninstall ATool",
      cancelLabel: "Cancel",
      destructive: true,
    }).then(function (ok) {
      if (!ok || disposed) return;
      state.updateBusy = "uninstall";
      state.updateMessage = "";
      fire();
      return rpc("uninstallAtool", {})
        .then(function (data) {
          const removed = data && data.removed === true;
          state.updateMessage = removed
            ? "ATool uninstalled. Reload or restart OpenCode to finish."
            : "Uninstall finished. Reload or restart OpenCode.";
          Toast.Success("ATool uninstalled", state.updateMessage);
        })
        .catch(function (error) {
          Toast.Error("ATool uninstall", "Could not uninstall ATool: " + errorMessage(error));
        })
        .then(function () {
          state.updateBusy = "";
          fire();
        });
    });
  }

  const SYNC_SCOPES = ["off", "cli", "app", "all"];

  function syncScopeLabel(scope) {
    if (scope === "cli") return "Antigravity CLI";
    if (scope === "app") return "Antigravity App/IDE";
    if (scope === "all") return "Antigravity CLI + App/IDE";
    return "Off";
  }

  function setSyncScope(scope) {
    if (disposed || state.syncBusy) return Promise.resolve();
    const value = SYNC_SCOPES.indexOf(scope) !== -1 ? scope : "off";
    state.syncBusy = true;
    fire();
    return rpc("setSessionSync", { scope: value })
      .then(function (data) {
        if (data && typeof data === "object") state.sync = data;
        Toast.Success(
          "ATool session sync",
          value === "off"
            ? "Antigravity session sync disabled."
            : "Session sync enabled for " + syncScopeLabel(value) + ". Watching for new and updated Antigravity conversations."
        );
      })
      .catch(function (error) {
        Toast.Error("ATool session sync", "Could not update session sync: " + errorMessage(error));
      })
      .then(function () {
        state.syncBusy = false;
        fire();
      });
  }

  function setSyncOverwrite(enabled) {
    if (disposed || state.syncBusy) return Promise.resolve();
    const flag = enabled === true;
    state.syncBusy = true;
    fire();
    return rpc("setSessionSync", { overwrite: flag })
      .then(function (data) {
        if (data && typeof data === "object") state.sync = data;
        Toast.Info(
          "ATool session sync",
          flag
            ? "Overwrite mode enabled: Antigravity replaces linked OpenCode mirrors (paused links retry once the mirror is closed). Antigravity stores stay read-only."
            : "Overwrite mode disabled: conflicting changes pause the mirror again."
        );
      })
      .catch(function (error) {
        Toast.Error("ATool session sync", "Could not update overwrite mode: " + errorMessage(error));
      })
      .then(function () {
        state.syncBusy = false;
        fire();
      });
  }

  function loadAntigravitySessionList() {
    if (disposed || state.sessionsLoading) return Promise.resolve();
    state.sessionsLoading = true;
    state.sessionsError = "";
    fire();
    return rpc("sessions", { limit: 15 })
      .then(function (data) {
        state.sessions = data && Array.isArray(data.sessions) ? data.sessions : [];
      })
      .catch(function (error) {
        state.sessionsError = errorMessage(error);
        Toast.Error("ATool import", "Could not list Antigravity sessions: " + state.sessionsError);
      })
      .then(function () {
        state.sessionsLoading = false;
        fire();
      });
  }

  function importAntigravitySession(session) {
    if (disposed || state.importingId || !session || !session.id) return Promise.resolve();
    const title = session.title ? String(session.title) : "(untitled)";
    const storeLabel = session.store === "antigravity-cli" ? "Antigravity CLI" : "Antigravity App/IDE";
    const steps = Number.isFinite(Number(session.stepCount)) ? Math.max(0, Math.round(Number(session.stepCount))) : 0;
    const targetDir = state.routedDirectory || "OpenCode's default project";
    return confirmAction({
      title: "Import Antigravity session?",
      body:
        'Import "' +
        title +
        '" from ' +
        storeLabel +
        " (" +
        steps +
        " steps) into " +
        targetDir +
        "? The original Antigravity conversation is read-only and stays unchanged.",
      confirmLabel: "Import session",
      cancelLabel: "Cancel",
    }).then(function (ok) {
      if (!ok || disposed) return;
      state.importingId = String(session.id);
      fire();
      const input = { id: String(session.id), store: session.store };
      if (state.routedDirectory) input.directory = state.routedDirectory;
      return rpc("importSession", input)
        .then(function (data) {
          const sessionID = data && data.sessionID ? String(data.sessionID) : "";
          const users = data && Number.isFinite(Number(data.userMessages)) ? Number(data.userMessages) : 0;
          const assistants = data && Number.isFinite(Number(data.assistantMessages)) ? Number(data.assistantMessages) : 0;
          Toast.Success(
            "ATool import",
            "Imported " + users + " user and " + assistants + " assistant messages into OpenCode."
          );
          if (sessionID) {
            try {
              Tabs.Open({ sessionId: sessionID });
            } catch (error) {}
          }
          scheduleRefresh(0.6);
        })
        .catch(function (error) {
          Toast.Error("ATool import", "Could not import the session: " + errorMessage(error));
        })
        .then(function () {
          state.importingId = "";
          fire();
        });
    });
  }

  function maybeShowInstallIntro() {
    if (disposed || !state.loaded || introScheduledFor) return;
    introScheduledFor = "checking";
    rpc("intro", {}).then(
      function (data) {
        if (disposed || introScheduledFor === "shown") return;
        if (data && data.shown === true) {
          introScheduledFor = "shown";
          return;
        }
        const body = data && typeof data.body === "string" ? data.body : "";
        const info = state.updateInfo || {};
        const version = String(info.installedVersion || info.currentVersion || "");
        introScheduledFor = "scheduled";
        try {
          introTimer = task.delay(1.4, function () {
            introTimer = null;
            if (disposed) return;
            introScheduledFor = "shown";
            rpc("markIntroShown", { version: version }).catch(function () {});
            showIntroDialog(body);
          });
        } catch (error) {
          introScheduledFor = "";
        }
      },
      function () {
        if (!disposed) introScheduledFor = "";
      }
    );
  }

  function showIntroDialog(body) {
    if (disposed) return Promise.resolve();
    const text =
      body && typeof body === "string" && body.trim()
        ? body.trim()
        : "ATool - local hub for OpenCode, Google Antigravity, Claude Code and Codex.\n\n★ Star ATool on GitHub: " + STAR_URL;
    const openStar = function () {
      try {
        openUrl(STAR_URL);
      } catch (error) {}
    };
    try {
      if (Dialog && typeof Dialog.ConfirmAsync === "function") {
        return Promise.resolve(
          Dialog.ConfirmAsync({
            title: "Welcome to ATool",
            body: text,
            confirmLabel: "★ Star ATool",
            cancelLabel: "Close",
          })
        ).then(
          function (star) {
            if (star) openStar();
          },
          function () {}
        );
      }
      if (Dialog && typeof Dialog.AlertAsync === "function") {
        return Promise.resolve(
          Dialog.AlertAsync({ title: "Welcome to ATool", body: text + "\n\n★ Star ATool on GitHub: " + STAR_URL })
        ).catch(function () {});
      }
    } catch (error) {}
    Toast.Info("Welcome to ATool", "ATool - open the ATool panel or Settings for details.");
    return Promise.resolve();
  }

  function showIntroFromServer() {
    if (disposed) return Promise.resolve();
    if (introTimer) {
      try {
        task.cancel(introTimer);
      } catch (error) {}
      introTimer = null;
    }
    introScheduledFor = "shown";
    const info = state.updateInfo || {};
    const version = String(info.installedVersion || info.currentVersion || "");
    return rpc("intro", {}).then(
      function (data) {
        if (disposed) return;
        rpc("markIntroShown", { version: version }).catch(function () {});
        return showIntroDialog(data && typeof data.body === "string" ? data.body : "");
      },
      function () {
        if (disposed) return;
        rpc("markIntroShown", { version: version }).catch(function () {});
        return showIntroDialog("");
      }
    );
  }

  function draftOrchestrator(field, value) {
    if (disposed) return;
    const allowed = ["plannerModelID", "plannerEffort", "executorModelID", "executorEffort"];
    if (allowed.indexOf(field) === -1) return;
    const payload = state.orchestrator;
    if (!payload) return;
    const draft = Object.assign({}, state.orchestratorDraft || draftFromOrchestrator(payload));
    draft[field] = String(value || "");
    if (field === "plannerModelID" || field === "executorModelID") {
      const candidate = (Array.isArray(payload.candidates) ? payload.candidates : []).find(
        (entry) => entry.id === draft[field]
      );
      const variants = candidate && Array.isArray(candidate.variants) ? candidate.variants : [];
      const effortField = field === "plannerModelID" ? "plannerEffort" : "executorEffort";
      draft[effortField] =
        variants.length > 0
          ? variants.indexOf(draft[effortField]) !== -1
            ? draft[effortField]
            : candidate.defaultVariant || variants[0]
          : "";
    }
    state.orchestratorDraft = draft;
    state.orchestratorDirty = true;
    fire();
  }

  function resetOrchestratorDraft() {
    if (disposed) return;
    if (state.orchestrator) state.orchestratorDraft = draftFromOrchestrator(state.orchestrator);
    state.orchestratorDirty = false;
    fire();
  }

  function reloadOrchestratorFromServer() {
    return settle("orchestrator", {}).then(function (result) {
      if (result.ok && result.data && typeof result.data === "object") {
        state.orchestrator = result.data;
        state.orchestratorDraft = draftFromOrchestrator(result.data);
        state.orchestratorDirty = false;
      }
      fire();
      return result;
    });
  }

  function saveOrchestrator() {
    if (disposed || state.orchestratorSaving) return Promise.resolve();
    const draft = state.orchestratorDraft || {};
    if (!draft.plannerModelID || !draft.executorModelID) {
      Toast.Error("ATool orchestrator", "Choose both a planner model and an executor model first.");
      return Promise.resolve();
    }
    state.orchestratorSaving = true;
    fire();
    return rpc("setOrchestrator", {
      plannerModelID: draft.plannerModelID,
      ...(draft.plannerEffort ? { plannerEffort: draft.plannerEffort } : {}),
      executorModelID: draft.executorModelID,
      ...(draft.executorEffort ? { executorEffort: draft.executorEffort } : {}),
    })
      .then(function (data) {
        const planner = data && data.planner ? String(data.planner) : "";
        const executor = data && data.executor ? String(data.executor) : "";
        const written = data && data.written === true;
        Toast.Success(
          "ATool orchestrator",
          "Saved Planner " +
            planner +
            " \u00b7 Executor " +
            executor +
            (written ? "." : " (Antigravity settings unchanged).")
        );
        return reloadOrchestratorFromServer();
      })
      .catch(function (error) {
        Toast.Error("ATool orchestrator", "Could not save orchestrator settings: " + errorMessage(error));
      })
      .then(function () {
        state.orchestratorSaving = false;
        fire();
      });
  }

  function postQuotaReport() {
    if (disposed || state.quotaPosting) return Promise.resolve();
    const sessionId = currentRoutedId() || state.routedSessionId;
    if (!sessionId) {
      Toast.Error("ATool quota", "Open a session before posting quota notices to chat.");
      return Promise.resolve();
    }
    state.quotaPosting = true;
    fire();
    return rpc("quotaReport", { sessionID: sessionId })
      .then(function (data) {
        const posted = data && Number.isFinite(Number(data.posted)) ? Number(data.posted) : 0;
        Toast.Success("ATool quota", "Posted " + posted + " quota notice" + (posted === 1 ? "" : "s") + " to this chat.");
      })
      .catch(function (error) {
        Toast.Error("ATool quota", "Could not post quota notices: " + errorMessage(error));
      })
      .then(function () {
        state.quotaPosting = false;
        fire();
      });
  }

  function toggleMode() {
    if (disposed || state.switching) return Promise.resolve();
    const task = fmt.describeTaskState(state.taskMode);
    if (task && task.active && task.plan) return flipTaskMode();
    return setMode(state.mode === "acp" ? "direct" : "acp");
  }

  function reloadModels() {
    if (disposed || state.reloadingModels) return Promise.resolve();
    state.reloadingModels = true;
    fire();
    return rpc("reloadModels", {})
      .then((data) => {
        const count = data && typeof data.modelCount === "number" ? data.modelCount : null;
        Toast.Success("ATool models", count != null ? "Reloaded " + count + " models from agy acp." : "Model catalog reloaded.");
        return refresh({ force: true, sessionId: state.routedSessionId });
      })
      .catch((error) => {
        Toast.Error("ATool models", "Could not reload models: " + errorMessage(error));
      })
      .then(() => {
        state.reloadingModels = false;
        fire();
      });
  }

  function checkForUpdates() {
    if (disposed || state.checkingUpdate) return Promise.resolve();
    state.checkingUpdate = true;
    fire();
    return rpc("checkUpdate", {})
      .then((data) => {
        state.updateCheck = data && typeof data === "object" ? data : null;
        if (data && data.updateAvailable) {
          Toast.Info("ATool update available", "v" + data.latestVersion + " is available (you have v" + data.currentVersion + "). Open the ATool panel for the release link.");
        } else {
          Toast.Success("ATool is up to date", "You are running v" + ((data && (data.currentVersion || data.latestVersion)) || "?") + ".");
        }
      })
      .catch((error) => {
        Toast.Error("ATool update check", "Could not check GitHub releases: " + errorMessage(error));
      })
      .then(() => {
        state.checkingUpdate = false;
        fire();
      });
  }

  function closePopover() {
    try {
      Popover.Close();
    } catch (error) {}
  }

  // Rune/Desktop 1.1.1 cannot resolve Popover anchorKey values rendered from a
  // shell slot (composer.toolbar) and its press event carries no pointer
  // coordinates. Compute the composer box and the inline control position
  // inside its toolbar so the popover always sits right above the button.
  function popoverPoint() {
    const width = windowMetrics.width > 0 ? windowMetrics.width : 1536;
    const height = windowMetrics.height > 0 ? windowMetrics.height : 820;
    const routed = state.routedSessionId || currentRoutedId();
    const draft = !routed;
    let leftWidth = width;
    if (!draft) {
      try {
        const regionOpen =
          typeof Layout.RegionOpen === "function"
            ? Layout.RegionOpen(routed)
            : Layout.PanelState("panel") === "visible";
        if (regionOpen) {
          const side = Layout.SideWidth();
          if (Number.isFinite(side) && side > 0) leftWidth = Math.max(320, width - side - 10);
        }
      } catch (error) {}
    }
    const baseWidth = draft ? 880 : 720;
    const composerWidth = Math.min(baseWidth, Math.max(240, leftWidth - 24));
    const composerLeft = Math.max(12, (leftWidth - composerWidth) / 2);
    const composerTop = draft ? Math.max(120, height / 2 - 36) : Math.max(120, height - 115);
    // The inline control sits after the agent and model pickers in the
    // composer toolbar; its centre is ~330 pt from the composer's left edge
    // and its top is ~60 pt below the composer's top edge. The popover card is
    // ~406 x 338 pt (360 pt content plus padding/border) at comfortable
    // density, so centre it on the button and end it just above it.
    const buttonCenterX = composerLeft + (draft ? 328 : 335);
    const menuWidth = 406;
    const menuHeight = state.prefs.density === "compact" ? 310 : 338;
    const x = Math.max(8, Math.min(width - menuWidth - 8, buttonCenterX - menuWidth / 2));
    const y = Math.max(8, composerTop + 60 - 8 - menuHeight);
    return { x: Math.round(x), y: Math.round(y) };
  }

  function toggleMenu() {
    if (disposed) return;
    try {
      if (Popover.IsOpen("menu") === true) {
        Popover.Close();
        return;
      }
      const data = { sessionId: state.routedSessionId || currentRoutedId() };
      const point = popoverPoint();
      Popover.Open({ id: "menu", x: point.x, y: point.y, data: data });
    } catch (error) {
      Toast.Error("ATool", "Could not open the ATool menu: " + errorMessage(error));
    }
  }

  function openUrl(url) {
    closePopover();
    try {
      System.OpenExternal(String(url));
    } catch (error) {
      Toast.Error("ATool", "Could not open link: " + errorMessage(error));
    }
  }

  function openPanel() {
    closePopover();
    try {
      Layout.OpenPanel("panel");
      refresh({ force: false, minIntervalMs: 2000, sessionId: state.routedSessionId });
    } catch (error) {
      Toast.Error("ATool", "Could not open the ATool panel: " + errorMessage(error));
    }
  }

  function openSettings() {
    closePopover();
    try {
      Layout.OpenSettings("settings");
    } catch (error) {
      Toast.Error("ATool", "Could not open ATool settings: " + errorMessage(error));
    }
  }

  function setPref(key, value) {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_PREFS, key)) return;
    const next = Object.assign({}, sanitizePrefs(prefsStore.Get()));
    next[key] = value;
    const sanitized = sanitizePrefs(next);
    const before = JSON.stringify(state.prefs);
    if (key === "composerPlacement") closePopover();
    try {
      prefsStore.Set(sanitized);
    } catch (error) {
      Toast.Error("ATool settings", "Could not save preference: " + errorMessage(error));
      return;
    }
    // Store.Changed normally applies the update; call applyPrefs too so hosts
    // that batch the signal still get the new prefs immediately.
    applyPrefs(sanitized);
    if (JSON.stringify(state.prefs) !== before) fire();
  }

  const actions = {
    refresh: refresh,
    setMode: setMode,
    toggleMode: toggleMode,
    flipTaskMode: flipTaskMode,
    clearTaskOverride: clearTaskOverride,
    setTaskTarget: setTaskTarget,
    applyTaskPlan: applyTaskPlan,
    reloadModels: reloadModels,
    checkForUpdates: checkForUpdates,
    downloadUpdate: downloadUpdate,
    installUpdate: installUpdate,
    rollbackUpdate: rollbackUpdate,
    toggleReleases: toggleReleases,
    selectRelease: selectRelease,
    toggleUpdateLog: toggleUpdateLog,
    openUpdateLog: openUpdateLog,
    uninstallAtool: uninstallAtool,
    setSyncScope: setSyncScope,
    setSyncOverwrite: setSyncOverwrite,
    loadSessions: loadAntigravitySessionList,
    importSession: importAntigravitySession,
    draftOrchestrator: draftOrchestrator,
    resetOrchestratorDraft: resetOrchestratorDraft,
    saveOrchestrator: saveOrchestrator,
    postQuotaReport: postQuotaReport,
    toggleMenu: toggleMenu,
    openPanel: openPanel,
    openSettings: openSettings,
    openUrl: openUrl,
    setPref: setPref,
  };

  const env = {
    state: state,
    actions: actions,
    format: fmt,
    hasSession: function () {
      return Boolean(state.routedSessionId || currentRoutedId());
    },
    currentSessionId: function () {
      return state.routedSessionId || currentRoutedId();
    },
  };

  function scheduleRefresh(seconds) {
    if (disposed) return;
    if (pendingRefreshTimer) {
      try {
        task.cancel(pendingRefreshTimer);
      } catch (error) {}
    }
    pendingRefreshTimer = task.delay(seconds, () => {
      pendingRefreshTimer = null;
      if (!disposed) refresh({ force: false, sessionId: state.routedSessionId });
    });
  }

  function schedulePeriodic() {
    if (disposed) return;
    const seconds = state.prefs.refreshIntervalSec || 60;
    periodicTimer = task.delay(seconds, () => {
      periodicTimer = null;
      if (disposed) return;
      if (state.prefs.autoRefresh) refresh({ force: true, sessionId: state.routedSessionId });
      schedulePeriodic();
    });
  }

  function reschedulePeriodic() {
    if (disposed) return;
    if (periodicTimer) {
      try {
        task.cancel(periodicTimer);
      } catch (error) {}
      periodicTimer = null;
    }
    schedulePeriodic();
  }

  // The composer slot can mount just after the first refresh resolves; kick the
  // host twice shortly after startup so its label reflects the loaded mode/quota.
  function scheduleStartupKick() {
    if (disposed || startupKickScheduled) return;
    startupKickScheduled = true;
    for (const seconds of [0.6, 1.8]) {
      const handle = task.delay(seconds, function () {
        const index = startupKickTimers.indexOf(handle);
        if (index !== -1) startupKickTimers.splice(index, 1);
        if (!disposed) fire();
      });
      startupKickTimers.push(handle);
    }
  }

  function applyPrefs(raw) {
    const previous = state.prefs;
    const next = sanitizePrefs(raw);
    if (JSON.stringify(previous) === JSON.stringify(next)) {
      state.prefs = next;
      return false;
    }
    state.prefs = next;
    const timerChanged =
      previous.autoRefresh !== next.autoRefresh || previous.refreshIntervalSec !== next.refreshIntervalSec;
    if (timerChanged) {
      reschedulePeriodic();
      if (next.autoRefresh) refresh({ force: true, sessionId: state.routedSessionId });
    }
    return true;
  }

  // ---------- Contributions ----------

  track(ctx.AddTitlebarItem({
    id: "status",
    alwaysInTitlebar: true,
    show: function () {
      return render.titlebarView(env);
    },
    run: function () {
      if (state.error && !state.loaded) return refresh({ force: true });
      return toggleMode();
    },
  }));

  track(ctx.AddPopover({
    id: "menu",
    title: "ATool mode and limits",
    width: 360,
    render: function (view, props) {
      readRenderTick();
      const sid =
        props && props.data && typeof props.data.sessionId === "string" ? props.data.sessionId : state.routedSessionId;
      return view.Memo("atool-pill-menu", sid + ":" + changed.Version(), function () {
        return render.pillMenu(env, view, props, true);
      });
    },
  }));

  track(ctx.AddComposerPill({
    id: "mode",
    order: 20,
    show: function () {
      return render.pillView(env);
    },
    renderMenu: function (view, props) {
      readRenderTick();
      const sid = props && typeof props.sessionId === "string" ? props.sessionId : state.routedSessionId;
      return view.Memo("atool-pill-menu", sid + ":" + changed.Version(), function () {
        return render.pillMenu(env, view, props, false);
      });
    },
  }));

  track(ctx.AddSlot({
    id: "composer-toolbar",
    at: "composer.toolbar",
    order: 30,
    render: function (view, props) {
      // No view.Memo here: the inline toolbar control must repaint whenever
      // quota/mode state changes, even while the composer keeps its layout.
      readRenderTick();
      return render.composerToolbar(env, view, props);
    },
  }));

  track(ctx.AddSlot({
    id: "window-metrics",
    at: "window.overlay",
    order: 900,
    render: function (view, props) {
      if (props && Number.isFinite(props.width) && Number.isFinite(props.height) && props.width > 0 && props.height > 0) {
        windowMetrics = { width: props.width, height: props.height };
      }
      return null;
    },
  }));

  track(ctx.AddPanel({
    id: "panel",
    title: "ATool",
    description: "Limits, Direct/ACP mode and provider status",
    icon: "atool",
    order: 25,
    mobile: { title: "ATool", order: 45, kind: "tab", icon: "atool" },
    render: function (view, props) {
      readRenderTick();
      const live = isLive();
      return view.Memo(
        "atool-panel",
        (props && props.sessionId ? props.sessionId : "") + ":" + (props && props.width ? props.width : 0) + ":" + (props && props.active ? 1 : 0) + ":" + (live ? 1 : 0) + ":" + changed.Version(),
        function () {
          return render.panel(env, view, props);
        }
      );
    },
    onFocus: function () {
      refresh({ force: false, sessionId: state.routedSessionId, minIntervalMs: 3000 });
    },
  }));

  track(ctx.AddSlot({
    id: "home-card",
    at: "home.main",
    order: 40,
    render: function (view, props) {
      readRenderTick();
      const live = isLive();
      return view.Memo("atool-home-card", (live ? 1 : 0) + ":" + changed.Version(), function () {
        return render.homeCard(env, view, props);
      });
    },
  }));

  track(ctx.AddSettingsPage({
    id: "settings",
    title: "ATool",
    description: "Limits, Direct/ACP mode and Desktop integration",
    icon: "atool",
    entries: [
      { id: "atool-show-titlebar", title: "Titlebar status", description: "Show the ATool pill in the titlebar.", keywords: "atool antigravity titlebar quota mode" },
      { id: "atool-titlebar-content", title: "Titlebar content", description: "Choose whether the titlebar pill shows mode and quota, mode only, or quota only.", keywords: "atool antigravity titlebar content mode quota compact" },
      { id: "atool-composer-placement", title: "Composer control", description: "Show the ATool composer control above the text box, inside the composer toolbar, or hidden.", keywords: "atool antigravity composer toolbar inline pill above hidden placement" },
      { id: "atool-pill-content", title: "Composer pill content", description: "Choose full, compact, quota-only or icon-only display for the ATool composer control.", keywords: "atool antigravity composer pill content compact quota icon inline" },
      { id: "atool-show-home-card", title: "Home welcome card", description: "Show the ATool welcome and limits card on Home.", keywords: "atool antigravity home welcome limits" },
      { id: "atool-density", title: "Layout density", description: "Choose comfortable or compact spacing for ATool surfaces.", keywords: "atool antigravity density compact layout spacing" },
      { id: "atool-quota-metric", title: "Primary quota metric", description: "Choose weekly, 5-hour or lowest bucket for summary labels.", keywords: "atool antigravity quota metric weekly 5-hour lowest primary" },
      { id: "atool-quota-precision", title: "Quota precision", description: "Show quota percentages with one decimal or whole numbers.", keywords: "atool antigravity quota precision decimal percent" },
      { id: "atool-show-disabled-buckets", title: "Disabled buckets", description: "List quota buckets disabled on the current plan.", keywords: "atool antigravity quota disabled buckets plan" },
      { id: "atool-auto-refresh", title: "Auto-refresh", description: "Refresh limits and status on a timer and after turns finish.", keywords: "atool antigravity refresh polling quota" },
      { id: "atool-refresh-interval", title: "Refresh interval", description: "Choose how often auto-refresh runs (15s to 5m).", keywords: "atool antigravity refresh interval timer polling" },
      { id: "atool-panel-session", title: "Panel: This session", description: "Show the open session's usage and cost in the ATool panel.", keywords: "atool antigravity panel session context tokens cost" },
      { id: "atool-panel-provider", title: "Panel: Provider status", description: "Show the model catalog and agy controls in the ATool panel.", keywords: "atool antigravity panel provider status models" },
      { id: "atool-panel-updates", title: "Panel: Updates", description: "Show version, rollback and GitHub release checks in the ATool panel.", keywords: "atool antigravity panel updates releases" },
    ],
    render: function (view) {
      readRenderTick();
      const live = isLive();
      return view.Memo("atool-settings", (live ? 1 : 0) + ":" + changed.Version(), function () {
        return render.settingsPage(env, view);
      });
    },
  }));

  ctx.AddCommand({
    id: "toggle",
    title: "ATool: Toggle Direct / ACP",
    description: "Switch the Antigravity transport (flips an active task plan when one is set)",
    keywords: "antigravity agy acp direct mode transport",
    group: "ATool",
    run: function () {
      return toggleMode();
    },
  });
  ctx.AddCommand({
    id: "refresh",
    title: "ATool: Refresh limits and status",
    description: "Re-read Antigravity quota, mode, models and provider status",
    keywords: "antigravity agy quota usage limit refresh",
    group: "ATool",
    run: function () {
      return refresh({ force: true, sessionId: state.routedSessionId });
    },
  });
  ctx.AddCommand({
    id: "panel",
    title: "ATool: Open provider panel",
    description: "Open the ATool limits, mode and provider panel for this session",
    keywords: "antigravity agy panel limits quota direct acp",
    group: "ATool",
    requiresSession: true,
    enabled: function () {
      return Boolean(currentRoutedId());
    },
    run: function () {
      openPanel();
    },
  });
  ctx.AddCommand({
    id: "reload",
    title: "ATool: Reload Antigravity models",
    description: "Re-discover models and limits from agy acp (takes a few seconds)",
    keywords: "antigravity agy models reload catalog",
    group: "ATool",
    run: function () {
      return reloadModels();
    },
  });
  ctx.AddCommand({
    id: "settings",
    title: "ATool: Open settings",
    description: "Open ATool settings, limits and Desktop integration options",
    keywords: "antigravity agy settings desktop titlebar composer home",
    group: "ATool",
    run: function () {
      openSettings();
    },
  });
  ctx.AddCommand({
    id: "check-updates",
    title: "ATool: Check for updates",
    description: "Check GitHub releases for a newer ATool version",
    keywords: "antigravity agy update upgrade check github release",
    group: "ATool",
    run: function () {
      return checkForUpdates();
    },
  });
  ctx.AddCommand({
    id: "download-update",
    title: "ATool: Download available update",
    description: "Download and verify the latest ATool update in the background",
    keywords: "antigravity agy update download upgrade stage",
    group: "ATool",
    run: function () {
      return downloadUpdate();
    },
  });
  ctx.AddCommand({
    id: "install-update",
    title: "ATool: Install downloaded update",
    description: "Install the downloaded and verified ATool update (asks for confirmation)",
    keywords: "antigravity agy update install upgrade reload",
    group: "ATool",
    enabled: function () {
      return Boolean(state.updateInfo && state.updateInfo.stagedVersion);
    },
    run: function () {
      return installUpdate();
    },
  });
  ctx.AddCommand({
    id: "rollback-update",
    title: "ATool: Roll back last update",
    description: "Restore the previous ATool version from the rollback backup (asks for confirmation)",
    keywords: "antigravity agy update rollback downgrade restore backup",
    group: "ATool",
    enabled: function () {
      return Boolean(state.updateInfo && state.updateInfo.rollbackAvailable);
    },
    run: function () {
      return rollbackUpdate();
    },
  });
  ctx.AddCommand({
    id: "post-quota",
    title: "ATool: Post quota summary to chat",
    description: "Post compact Antigravity quota notices into the open session (same as /atool-quota)",
    keywords: "antigravity agy quota usage limits chat mobile remote notice",
    group: "ATool",
    requiresSession: true,
    enabled: function () {
      return Boolean(currentRoutedId());
    },
    run: function () {
      return postQuotaReport();
    },
  });
  ctx.AddCommand({
    id: "intro",
    title: "ATool: Welcome intro",
    description: "Open the ATool overview and the GitHub star shortcut",
    keywords: "antigravity agy intro welcome overview about star github",
    group: "ATool",
    run: function () {
      return showIntroFromServer();
    },
  });

  // ---------- Reactive wiring ----------

  prefsStore.Changed.Connect(function () {
    if (applyPrefs(prefsStore.Get())) fire();
  });

  Sessions.RoutedChanged.Connect(function (session) {
    const id = session && typeof session.id === "string" ? session.id : "";
    state.routedSessionId = id;
    state.routedDirectory = session && typeof session.directory === "string" ? session.directory : "";
    fire();
    refreshTaskMode(id);
    scheduleRefresh(0.35);
  });

  Server.Connected.Connect(function () {
    scheduleRefresh(0.3);
  });

  if (Servers && typeof Servers.Changed === "object" && Servers.Changed && typeof Servers.Changed.Connect === "function") {
    Servers.Changed.Connect(function () {
      scheduleRefresh(0.5);
    });
  }

  if (Composer && typeof Composer.Submitted === "object" && Composer.Submitted && typeof Composer.Submitted.Connect === "function") {
    Composer.Submitted.Connect(function () {
      if (state.prefs.autoRefresh) scheduleRefresh(2.5);
    });
  }

  for (const eventName of ["session.idle", "session.execution.succeeded", "session.usage.updated"]) {
    try {
      Server.OnEvent(eventName).Connect(function () {
        if (state.prefs.autoRefresh) scheduleRefresh(1.2);
      });
    } catch (error) {}
  }

  ctx.Disposing.Connect(function () {
    disposed = true;
    if (pendingRefreshTimer) {
      try {
        task.cancel(pendingRefreshTimer);
      } catch (error) {}
      pendingRefreshTimer = null;
    }
    if (periodicTimer) {
      try {
        task.cancel(periodicTimer);
      } catch (error) {}
      periodicTimer = null;
    }
    if (introTimer) {
      try {
        task.cancel(introTimer);
      } catch (error) {}
      introTimer = null;
    }
    while (startupKickTimers.length > 0) {
      const handle = startupKickTimers.pop();
      try {
        task.cancel(handle);
      } catch (error) {}
    }
  });

  refresh({ force: true, sessionId: state.routedSessionId });
  schedulePeriodic();
});
