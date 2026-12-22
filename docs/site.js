/* ATool website interactive layer: desktop playground, TUI terminal, delegation
   chain demo, install configurator and guided tour. Everything is simulated in
   the browser: no credentials, network requests, shell commands or model calls. */
(() => {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = (value) =>
    String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
  const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
  const STORAGE_KEY = "atool-site-demo-v1";
  const VERSION = "0.5.2";

  const QUOTA_GROUPS = [
    {
      name: "Gemini Models",
      buckets: [
        { id: "gemini-weekly", label: "Weekly", window: "weekly", remaining: 0.712, reset: "4d 23h" },
        { id: "gemini-5h", label: "5-hour", window: "5h", remaining: 0.603, reset: "2h 53m" },
      ],
    },
    {
      name: "Claude and GPT models",
      buckets: [
        { id: "claude-weekly", label: "Weekly", window: "weekly", remaining: 0, reset: "20h 2m" },
        { id: "claude-5h", label: "5-hour", window: "5h", remaining: 1, reset: "", disabled: true },
      ],
    },
  ];

  const METRIC_LABELS = { weekly: "Weekly", fiveHour: "5-hour", lowest: "Lowest" };
  const MODE_LABELS = { direct: "Direct", acp: "ACP" };
  const PLAN_LABELS = {
    off: "Off",
    direct: "Direct",
    acp: "ACP",
    "direct->acp": "Direct \u2192 ACP",
    "acp->direct": "ACP \u2192 Direct",
    "direct<->acp": "Direct \u2194 ACP",
    "acp<->direct": "ACP \u2194 Direct",
  };
  const FLIP_PLANS = {
    direct: "acp",
    acp: "direct",
    "direct->acp": "acp->direct",
    "acp->direct": "direct->acp",
    "direct<->acp": "acp<->direct",
    "acp<->direct": "direct<->acp",
  };
  const TASK_PLAN_KEYS = ["off", "direct", "acp", "direct->acp", "acp->direct", "direct<->acp", "acp<->direct"];
  const ORCHESTRATOR_MODELS = [
    { id: "gemini-4-neon", label: "Gemini 4 Neon", efforts: ["low", "medium", "high", "xhigh"] },
    { id: "gemini-4-carbon", label: "Gemini 4 Carbon", efforts: ["low", "medium", "high"] },
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen", efforts: ["low", "medium", "high", "xhigh"] },
    { id: "gemini-helium", label: "Gemini 4 Helium", efforts: ["low", "medium", "high", "xhigh"] },
    { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", efforts: ["low", "medium", "high"] },
    { id: "claude-opus-5-5", label: "Claude Opus 5.5", efforts: ["low", "medium", "high"] },
  ];
  const EFFORT_LABELS = { minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max" };
  const EFFORT_TEXT = { minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max" };

  const ADVANCE_PLANS = {
    "direct->acp": "acp",
    "acp->direct": "direct",
    "direct<->acp": "acp<->direct",
    "acp<->direct": "direct<->acp",
  };
  const CONTEXT_WINDOW = 1000000;
  const SESSION_MODEL = "gemini-4-neon";
  const SESSION_MODEL_LABEL = "Gemini 4 Neon";

  const CONVERSATIONS = [
    { id: "conv-1", title: "Minecraft chain · hop 2", store: "antigravity-cli", storeLabel: "CLI", steps: 10, date: "2026-12-21", workspace: "minecraft-atool-chain" },
    { id: "conv-2", title: "Minecraft chain · hop 4", store: "antigravity-cli", storeLabel: "CLI", steps: 6, date: "2026-12-21", workspace: "minecraft-atool-chain" },
    { id: "conv-3", title: "VoxelCraft Web Game Development", store: "antigravity-cli", storeLabel: "CLI", steps: 41, date: "2026-12-20", workspace: "neon-game-bench" },
    { id: "conv-4", title: "Análisis De Proyecto", store: "antigravity", storeLabel: "App/IDE", steps: 28, date: "2026-12-21", workspace: "DiscordX" },
    { id: "conv-5", title: "What Is Opencode", store: "antigravity", storeLabel: "App/IDE", steps: 6, date: "2026-12-21", workspace: "" },
  ];

  const RELEASES = [
    { tag: "v0.5.2", version: "0.5.2", date: "2026-12-22", name: "ATool v0.5.2 - Dynamic Antigravity CLI detection, interactive site and Real UI Beta demo", notes: "Detects the installed agy version and embedded client build (cl) for /agy-status, welcome intro, Desktop surfaces and Direct/model-catalog User-Agent headers (validated with 1.6.2); interactive website with lightweight simulation and the in-browser Real UI Beta demo." },
    { tag: "v0.5.1", version: "0.5.1", date: "2026-12-21", name: "ATool v0.5.1 — Desktop GUI, delegation without MCP, sync overwrite and auto intro", notes: "Native OpenCode Desktop GUI plugin (titlebar pill, inline composer control, panel with task plans, import/sync, orchestrator and full update center), MCP-free OpenCode ↔ Antigravity delegation, `/agy-sync overwrite on|off`, automatic install/update intro (no `/agy-intro` command), `/agy-quota` and quota notices for Remote/Mobile." },
    { tag: "v0.5.0", version: "0.5.0", date: "2026-12-20", name: "ATool v0.5.0 — Sync, update center, customizable UI and Gemini tool calling", notes: "Antigravity session import & sync, update center with rollback, sidebar/UI customization, native reasoning variants, remote/mobile commands and Gemini tool-calling hardening." },
    { tag: "v0.4.1", version: "0.4.1", date: "2026-12-20", name: "ATool v0.4.1 — Configurable TUI entries and custom shortcuts", notes: "Configurable TUI visibility, palette/slash/shortcut overrides and custom shortcut bindings." },
    { tag: "v0.4.0", version: "0.4.0", date: "2026-12-20", name: "ATool v0.4.0 — Built-in updater", notes: "SHA-256 verified updates, rollback backups and TUI update notifications." },
  ];

  const DEFAULT_PREFS = {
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
  };

  const PREF_META = [
    { key: "showTitlebar", group: "Desktop integration", title: "Titlebar status", desc: "Show the ATool pill in the titlebar.", keywords: "titlebar status pill visibility" },
    { key: "titlebarContent", group: "Desktop integration", title: "Titlebar content", desc: "Mode + quota, mode only, or quota only.", keywords: "titlebar content both mode quota", choices: [["both", "Both"], ["mode", "Mode"], ["quota", "Quota"]] },
    { key: "composerPlacement", group: "Desktop integration", title: "Composer control", desc: "Above the text box, inside the composer toolbar, or hidden.", keywords: "composer toolbar inline above hidden placement", choices: [["above", "Above"], ["inside", "Inside"], ["hidden", "Hidden"]] },
    { key: "pillContent", group: "Desktop integration", title: "Composer pill content", desc: "Full mode + quota, Compact mode, Quota %, or Icon only.", keywords: "composer pill content full compact quota icon", choices: [["full", "Full"], ["compact", "Compact"], ["quota", "Quota"], ["icon", "Icon"]] },
    { key: "showHomeCard", group: "Desktop integration", title: "Home welcome card", desc: "Show the ATool welcome and limits card on Home.", keywords: "home welcome card" },
    { key: "density", group: "Desktop integration", title: "Layout density", desc: "Comfortable or compact spacing for ATool surfaces.", keywords: "density layout compact comfortable", choices: [["comfortable", "Comfortable"], ["compact", "Compact"]] },
    { key: "quotaMetric", group: "Quota display", title: "Primary quota metric", desc: "Which bucket drives summary labels.", keywords: "quota metric weekly five-hour lowest primary", choices: [["weekly", "Weekly"], ["fiveHour", "5-hour"], ["lowest", "Lowest"]] },
    { key: "quotaPrecision", group: "Quota display", title: "Quota precision", desc: "One decimal (71.2%) or whole numbers (71%).", keywords: "quota precision decimal whole percent", choices: [["one", "1 decimal"], ["whole", "Whole"]] },
    { key: "showDisabledBuckets", group: "Quota display", title: "Disabled buckets", desc: "List quota buckets disabled on the current plan.", keywords: "disabled buckets quota plan" },
    { key: "autoRefresh", group: "Refresh", title: "Auto-refresh", desc: "Refresh limits and status on a timer and after turns.", keywords: "refresh polling timer auto" },
    { key: "refreshIntervalSec", group: "Refresh", title: "Refresh interval", desc: "How often auto-refresh runs.", keywords: "refresh interval timer 15 30 60 120 300", choices: [["15", "15s"], ["30", "30s"], ["60", "60s"], ["120", "2m"], ["300", "5m"]] },
    { key: "showPanelSession", group: "ATool panel", title: "Panel: This session", desc: "Show the open session usage and cost card.", keywords: "panel session context tokens cost" },
    { key: "showPanelProvider", group: "ATool panel", title: "Panel: Provider status", desc: "Show the model catalog and agy runtime card.", keywords: "panel provider status models" },
    { key: "showPanelUpdates", group: "ATool panel", title: "Panel: Updates", desc: "Show version, rollback and release checks.", keywords: "panel updates releases" },
  ];

  const HERO_MODES = {
    direct: {
      name: "Direct (Antigravity OAuth)",
      badge: ["Not ToS-compliant", "danger"],
      text: "OpenCode owns the agent loop, tools, MCP and compaction, then calls Antigravity endpoints with your Antigravity OAuth token. Google's Antigravity Additional Terms prohibit using those credentials in third-party software outside the official runtime. Header changes do not fix this.",
      link: "#tos",
    },
    acp: {
      name: "ACP (agy acp)",
      badge: ["ToS-compliant", "success"],
      text: "ATool wraps the unmodified Antigravity harness through the Agent Client Protocol. Antigravity keeps its own agent loop, tools and session; OpenCode is the client UI. This is the supported route for using your Antigravity plan inside OpenCode.",
      link: "#tos",
    },
    delegation: {
      name: "Delegation without MCP",
      badge: ["ToS-compliant", "success"],
      text: "OpenCode stays the main agent and calls antigravity_delegate (agy --print) when it needs Antigravity; the installed opencode-delegate Antigravity skill can call OpenCode back. Permitted as tool/subagent use — no model picker integration and no proxy.",
      link: "#delegation",
    },
    official: {
      name: "Official Gemini API",
      badge: ["ToS-compliant · API billing", "success"],
      text: "For a fully direct-style loop with OpenCode owning the prompt, tools, streaming and compaction, use a Google AI Studio Gemini API key or Vertex AI. Billed by API, not Antigravity quota; Gemini models only.",
      link: "#tos",
    },
  };

  const ARTIFACTS = {
    "SPEC.md": `# Minecraft-like 2D Block-Sandbox Browser Game Spec

## Overview
A playable Minecraft-like 2D side-view block-sandbox game in a single folder using pure HTML, CSS and JavaScript with HTML5 <canvas>.

## Constraints
- Single folder (index.html with inline CSS and JavaScript).
- No external libraries, assets or network requests.
- Runs offline by opening index.html.

## World Generation
- Procedural 120 x 50 tile grid, 32 px tiles.
- Blocks: grass, dirt, stone, wood, leaves, sand. Trees and drifting clouds.

## Player & Physics
- Gravity, AABB collision (separate X/Y), jump and world bounds.
- A/D or arrows move, Space/W jump, LMB mine, RMB place, 1-5 hotbar, R reset.`,
    "HOP3_TASK.md": `You are hop 3 of 5 (OpenCode). Read SPEC.md in your workspace.
Call the tool antigravity_delegate ONCE with these arguments:
- model: "gemini-helium-low"
- mode: "accept-edits"
- allowCommands: false
- timeoutSec: 900
- depth: 2
- workdir: <workspace>
- prompt: "You are hop 4 of 5 (final Antigravity hop). Read SPEC.md and implement the complete playable Minecraft-like browser game directly by writing index.html (inline CSS and JavaScript) so it runs offline. Do not delegate again and do not run terminal commands. Reply with a concise summary."

After the tool returns, verify the game files exist and reply with the tool's answer plus the list of files.`,
    "index.html": `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>2D Block Sandbox</title>
  <style>/* inline CSS: sky gradient, hotbar, controls overlay, canvas */</style>
</head>
<body>
  <canvas id="game"></canvas>
  <div id="hotbar"></div>
  <!-- inline JS: procedural 120x50 world, trees, clouds, physics,
       AABB collision, mining, placing, particles, hotbar, reset -->
</body>
</html>
<!-- 32,689 bytes · 1,012 lines · zero external URLs -->`,
  };

  const DELEGATION_STEPS = [
    {
      hop: 1,
      actor: "OpenCode",
      model: "DeepSeek V4.1 Flash",
      title: "Plan the chain",
      logs: [
        "Session: ATool chain hop 1 (OpenCode)",
        "Tool call: antigravity_delegate { mode: \"accept-edits\", allowCommands: true, depth: 1, timeoutSec: 900 }",
        "Waiting for Antigravity hop 2…",
      ],
    },
    {
      hop: 2,
      actor: "Antigravity",
      modelKey: true,
      title: "Spec + reverse bridge",
      logs: [
        "Conversation started (depth 1, allowCommands: true)",
        "Wrote SPEC.md (2,407 bytes)",
        "Wrote HOP3_TASK.md (977 bytes)",
        "Loaded skill: opencode-delegate",
        "Ran: node scripts/opencode-delegate.mjs --title \"ATool chain hop 3\" --depth 2 --prompt-file HOP3_TASK.md",
        "Nested OpenCode is running hop 3…",
      ],
      artifact: "SPEC.md",
    },
    {
      hop: 3,
      actor: "OpenCode",
      model: "DeepSeek V4.1 Flash",
      title: "Nested OpenCode calls Antigravity again",
      logs: [
        "Session: ATool chain hop 3 (OpenCode)",
        "Read SPEC.md",
        "Tool call: antigravity_delegate { model: <selected>, depth: 2, allowCommands: false, workdir: <workspace> }",
        "Waiting for Antigravity hop 4…",
      ],
      artifact: "HOP3_TASK.md",
    },
    {
      hop: 4,
      actor: "Antigravity",
      modelKey: true,
      title: "Implement the Minecraft-like game",
      logs: [
        "Conversation started (depth 2, final Antigravity hop)",
        "Read SPEC.md",
        "Wrote index.html (32,689 bytes, 1,012 lines)",
        "Pure HTML/CSS/JS canvas: world gen, physics, mining, placing, hotbar",
        "Replied with a concise summary of files and controls",
      ],
      artifact: "index.html",
    },
    {
      hop: 5,
      actor: "OpenCode",
      model: "DeepSeek V4.1 Flash",
      title: "Verify files & report",
      logs: [
        "Verified SPEC.md, HOP3_TASK.md and index.html",
        "Static checks: no external URLs, canvas + requestAnimationFrame, 5-slot hotbar",
        "Reported the final result to the user",
      ],
      artifact: "",
    },
  ];

  const DELEGATION_MODELS = [
    ["gemini-helium-low", "Gemini Helium · Low"],
    ["gemini-helium-medium", "Gemini Helium · Medium"],
    ["gemini-4-neon-medium", "Gemini 4 Neon · Medium"],
    ["claude-sonnet-5-5-low", "Claude Sonnet 5.5 · Low"],
  ];

  const TOUR_STEPS = [
    {
      title: "Titlebar pill",
      target: "#titlebar-pill",
      text: "Click the titlebar pill to switch Direct ↔ ACP (or flip an active task plan). The pill, inline control and panel all read the same state.",
      run: () => {
        state.tab = "session";
        const next = state.mode === "direct" ? "acp" : "direct";
        setMode(next, true);
        toast("success", "ATool mode", next === "direct" ? "Switched to Direct — OpenCode keeps its tools, MCP and context." : "Switched to ACP — agy acp runs its own agent loop and tools.");
      },
    },
    {
      title: "Composer popover",
      target: "#composer-zone",
      text: "The inline control opens its popover directly above the button (centered on it, not fixed to a screen corner). It shows mode, task override, quota bars and actions.",
      run: () => {
        state.tab = "session";
        state.popoverOpen = true;
      },
    },
    {
      title: "Composer placement",
      target: "#open-settings-btn",
      text: "Settings → ATool controls the 14 preferences. This step moves the composer control Above the text box. Open Settings yourself afterwards to try Inside, Hidden and Full / Compact / Quota / Icon content live.",
      run: () => {
        state.prefs.composerPlacement = "above";
        state.popoverOpen = false;
        toast("info", "Composer control", "Moved Above the text box. Switch back to Inside in Settings — the mock updates live.");
      },
    },
    {
      title: "Task plan editor",
      target: "#panel-task",
      text: "Assign Off, Direct, ACP or a handoff plan (Direct → ACP, ACP → Direct, Direct ↔ ACP, ACP ↔ Direct) to this session or to the next task.",
      run: () => {
        state.task.target = "next";
        state.task.pending = "direct<->acp";
        toast("success", "ATool task plan", "The next task will start with Direct ↔ ACP.");
      },
    },
    {
      title: "Antigravity sessions",
      target: "#panel-sessions",
      text: "Load Antigravity CLI and App/IDE conversations into the browser demo and import one. In the real app the source conversation stays read-only and the imported session opens in a new tab.",
      run: () => {
        state.sync.sessionsLoaded = true;
        importConversation("conv-1", true);
      },
    },
    {
      title: "Real-time sync + overwrite",
      target: "#panel-sessions",
      text: "Watch Antigravity stores and mirror changes into OpenCode. Overwrite mode lets Antigravity replace linked OpenCode mirrors; Antigravity’s own stores remain read-only.",
      run: () => {
        state.sync.scope = "all";
        state.sync.lastEvent = "Watcher running for Antigravity CLI + App/IDE.";
        state.sync.lastEventKind = "ok";
        const result = setSyncOverwrite(true, true);
        toast("success", "ATool session sync", `${result.message} Use “Simulate Antigravity edit” to see overwrite mode react.`);
      },
    },
    {
      title: "Orchestrator & updates",
      target: "#panel-orchestrator",
      text: "The Orchestrator card writes planner/executor models and effort to Antigravity CLI settings (with a backup). The Updates card handles download, install, rollback, release notes, logs and uninstall.",
      run: () => {
        state.orch.draft = { plannerModel: "gemini-4-neon", plannerEffort: "high", executorModel: "claude-sonnet-5-5", executorEffort: "high" };
        state.orch.saved = { ...state.orch.draft };
        state.updates.checked = true;
        state.updates.message = `ATool v${state.updates.available} is available (you have v${state.updates.installed}).`;
        state.updates.showReleases = true;
        state.updates.selectedRelease = "v0.5.2";
        toast("success", "ATool orchestrator", "Saved Planner Gemini 4 Neon (High) · Executor Claude Sonnet 5.5 (High).");
      },
    },
  ];

  function defaultState() {
    return {
      prefs: { ...DEFAULT_PREFS },
      theme: "dark",
      mode: "direct",
      task: { plan: "", pending: "", target: "session" },
      sync: { scope: "off", overwrite: false, links: 1, paused: 0, sessionsLoaded: false, imported: [], lastEvent: "", lastEventKind: "" },
      orch: {
        saved: null,
        draft: { plannerModel: "", plannerEffort: "", executorModel: "", executorEffort: "" },
      },
      updates: {
        installed: VERSION,
        previous: "",
        staged: "",
        available: "0.5.3",
        checked: false,
        rollbackAvailable: false,
        selectedRelease: "v0.5.2",
        showReleases: false,
        showLog: false,
        message: "",
      },
      tab: "session",
      popoverOpen: false,
      settingsOpen: false,
      settingsFocus: "",
      paletteOpen: false,
      paletteQuery: "",
      tour: { active: false, step: 0, completed: false, applied: false },
      heroMode: "acp",
      demoMode: "real",
      labClient: "app",
      startMenuOpen: false,
      notices: [],
      session: {
        seq: 1,
        title: "Hola",
        turns: 1,
        contextTokens: 6300,
        inputTokens: 6300,
        outputTokens: 40,
        cacheHit: 0,
        cost: 0.019,
        lastCost: 0.019,
        messages: [
          { role: "user", text: "Hola" },
          { role: "assistant", text: "¡Hola! ¿En qué te puedo ayudar hoy?", meta: "seed conversation · simulation only" },
        ],
        imported: [],
      },
      lastUpdated: "just now",
      terminal: [],
      install: {
        os: "windows",
        method: "online",
        transport: "current",
        configDir: "",
        checklist: { install: false, models: false, desktop: false, settings: false, tos: false },
      },
      delegation: {
        completed: 0,
        playing: false,
        model: "gemini-helium-low",
        previewName: "index.html",
        timer: null,
      },
    };
  }

  let state = defaultState();
  let paletteEntriesCache = [];
  let demoHover = false;

  // ---------- Visual Lab: real OpenCode UI, CLI bridge and Remote views ----------
  // The App/Remote views share one iframe running the real OpenCode V2 web UI
  // + real ATool Rune plugin with the in-browser mock Service Worker. The CLI
  // view is an interactive terminal front-end that talks to the same mock
  // backend through bridge.html. No real backend, credentials or model exist.
  const LAB_CLIENTS = {
    app: { label: "OpenCode App", task: "OpenCode App · ATool plugin", note: "Real UI · synthetic data" },
    cli: { label: "OpenCode CLI", task: "OpenCode CLI · official TUI look", note: "Browser recreation · shared mock state" },
    remote: { label: "OpenCode Remote", task: "OpenCode Remote · Android UI", note: "Browser recreation · shared mock state" },
  };
  const LAB_MODEL_NAMES = {
    "gemini-4-neon": "Gemini 4 Neon",
    "gemini-4-carbon": "Gemini 4 Carbon",
    "gemini-helium": "Gemini 4 Helium",
    "gemini-4-hydrogen": "Gemini 4 Hydrogen",
    "gemini-pro-orchestrator-neon": "Orchestrator (Neon)",
    "gemini-pro-orchestrator": "Orchestrator (Carbon)",
    "claude-opus-5-5": "Claude Opus 5.5",
    "claude-sonnet-5-5": "Claude Sonnet 5.5",
    "deepseek-v4.1-flash-free": "DeepSeek V4.1 Flash Free",
  };
  const LAB_PLANS = ["off", "direct", "acp", "direct->acp", "acp->direct", "direct<->acp", "acp<->direct"];
  const LAB_SLASH = [
    "/help", "/new", "/sessions", "/models", "/agents", "/clear",
    "/agy-status", "/agy-usage", "/agy-stats", "/agy-mode", "/agy-task", "/agy-sync",
    "/agy-quota", "/agy-update", "/agy-import", "/agy-reload",
  ];

  const realDemo = {
    started: false,
    ready: false,
    supported: true,
    registration: null,
    registrationPromise: null,
    poll: null,
    resetting: false,
    toastTimer: null,
    state: "idle",
    loadingStatus: "",
    frameLoaded: false,
    frameBound: false,
    inView: false,
    observer: null,
  };

  const labBridge = {
    loaded: false,
    loading: false,
    ready: false,
    failed: false,
    error: "",
    seq: 0,
    pending: new Map(),
    readyWaiters: [],
    timer: null,
  };

  const labCli = {
    booted: false,
    booting: null,
    busy: false,
    sessions: [],
    currentSession: null,
    mode: "direct",
    effective: "direct",
    plan: "",
    pendingPlan: "",
    weeklyRemaining: 0.712,
    history: [],
    historyIndex: 0,
    agent: "Build",
    model: "Gemini 4 Neon",
    variant: "medium",
  };

  const labAndroid = {
    booted: false,
    ready: false,
    view: "home",
    sessions: [],
    allSessions: [],
    unread: new Set(),
    unreadInitialized: false,
    currentSession: null,
    currentTitle: "",
    currentSubtitle: "atool-workspace",
    messages: [],
    busy: false,
    draftPrompt: "",
    theme: "dark",
    query: "",
    searchOpen: false,
    sheet: null,
    mode: "direct",
    effective: "direct",
    plan: "",
    weeklyRemaining: 0.712,
    callTitle: "",
    sheetTimer: null,
    callSeconds: 0,
    callSession: null,
    callActive: true,
    projectFilter: "all",
    attachment: null,
    toastTimer: null,
    pollToken: 0,
  };

  const TUI_LOGO = {
    left: ["                   ", "█▀▀█ █▀▀█ █▀▀█ █▀▀▄", "█__█ █__█ █^^^ █__█", "▀▀▀▀ █▀▀▀ ▀▀▀▀ ▀~~▀"],
    right: ["             ▄     ", "█▀▀▀ █▀▀█ █▀▀█ █▀▀█", "█___ █__█ █__█ █^^^", "▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀"],
  };

  function renderTuiLogoLine(line, tone) {
    return Array.from(line)
      .map((ch) => {
        if (ch === "_") return `<span class="tui-logo-cell shadow-bg ${tone}-bg"> </span>`;
        if (ch === "^") return `<span class="tui-logo-cell ${tone}-fg shadow-bg ${tone}-bg">▀</span>`;
        if (ch === "~") return `<span class="tui-logo-cell ${tone}-fg shadow-fg">▀</span>`;
        if (ch === ",") return `<span class="tui-logo-cell ${tone}-fg shadow-fg">▄</span>`;
        return `<span class="tui-logo-cell ${tone}-fg">${ch === " " ? "&nbsp;" : ch}</span>`;
      })
      .join("");
  }

  function renderTuiLogoHtml() {
    const rows = TUI_LOGO.left
      .map((left, index) => `<div class="tui-logo-row">${renderTuiLogoLine(left, "muted")}<span class="tui-logo-gap">&nbsp;</span>${renderTuiLogoLine(TUI_LOGO.right[index], "bright")}</div>`)
      .join("");
    return `<div class="tui-home-logo" role="img" aria-label="OpenCode">${rows}</div>`;
  }

  function normalizeLabClient(client) {
    return LAB_CLIENTS[client] ? client : "app";
  }

  function realDemoSupportReason() {
    if (!window.isSecureContext) return "This page is not in a secure context (HTTPS or localhost is required for Service Workers).";
    if (!("serviceWorker" in navigator)) return "This browser does not support Service Workers.";
    if (typeof WebAssembly !== "object" || typeof WebAssembly.instantiate !== "function") return "This browser does not support WebAssembly.";
    if (!$("#real-demo-frame")) return "The real UI container is missing from the page.";
    return "";
  }

  function updateRealClock() {
    const el = $("#real-demo-clock");
    if (!el) return;
    try {
      el.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
    } catch {
      el.textContent = "--:--";
    }
    updateAndroidClock();
  }

  function realToast(message) {
    const el = $("#real-demo-toast");
    if (!el) return;
    el.textContent = message;
    el.classList.remove("hidden");
    if (realDemo.toastTimer) clearTimeout(realDemo.toastTimer);
    realDemo.toastTimer = setTimeout(() => el.classList.add("hidden"), 4200);
  }

  function applyRealStatus(kind, text) {
    const wrap = $("#real-demo-status");
    const label = $("#real-demo-status-text");
    if (wrap) {
      wrap.classList.toggle("ready", kind === "ready");
      wrap.classList.toggle("error", kind === "error");
      wrap.title = text;
    }
    if (label) label.textContent = text;
  }

  function refreshLabStatus() {
    const client = normalizeLabClient(state.labClient);
    if (client === "cli") {
      if (labBridge.ready) applyRealStatus("ready", "CLI recreation ready · local mock");
      else if (labBridge.failed) applyRealStatus("error", "CLI backend unavailable");
      else applyRealStatus("loading", "Connecting CLI…");
      return;
    }
    if (client === "remote") {
      if (labBridge.ready) applyRealStatus("ready", "Android recreation ready · local mock");
      else if (labBridge.failed) applyRealStatus("error", "Remote backend unavailable");
      else applyRealStatus("loading", "Connecting Remote…");
      return;
    }
    if (!realDemo.supported || realDemo.state === "blocked") applyRealStatus("error", "Not supported");
    else if (realDemo.state === "ready") applyRealStatus("ready", "Ready · local mock backend");
    else if (realDemo.state === "error") applyRealStatus("error", "Load error");
    else if (realDemo.state === "loading") applyRealStatus("loading", "Loading UI…");
    else applyRealStatus("loading", "Preparing UI…");
  }

  function setRealProgress(percent) {
    const bar = $("#real-demo-progress");
    if (bar) bar.style.width = `${clamp(percent, 0, 100)}%`;
  }

  function setRealStep(id, stateName) {
    const el = document.getElementById(id);
    if (!el) return;
    el.classList.toggle("active", stateName === "active");
    el.classList.toggle("done", stateName === "done");
    el.classList.toggle("error", stateName === "error");
  }

  function syncLabVisibility() {
    const client = normalizeLabClient(state.labClient);
    const stage = $("#real-demo-stage");
    const win = $("#real-demo-window");
    if (stage) stage.dataset.client = client;
    if (win) win.dataset.client = client;
    $$(".lab-client").forEach((btn) => {
      const active = btn.dataset.client === client;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    });
    $$(".lab-menu-item[data-client]").forEach((btn) => btn.classList.toggle("active", btn.dataset.client === client));
    const meta = LAB_CLIENTS[client] || LAB_CLIENTS.app;
    const taskLabel = $("#lab-task-label");
    if (taskLabel) taskLabel.textContent = meta.task;
    const taskMode = $("#lab-task-mode");
    if (taskMode) taskMode.textContent = meta.note;
    const menu = $("#lab-start-menu");
    if (menu) menu.classList.toggle("hidden", !state.startMenuOpen);
    const startBtn = $("#lab-start-btn");
    if (startBtn) startBtn.setAttribute("aria-expanded", state.startMenuOpen ? "true" : "false");

    const showLoading = client === "app" && realDemo.supported && realDemo.state !== "ready" && realDemo.state !== "error" && realDemo.state !== "blocked";
    const loading = $("#real-demo-loading");
    if (loading) loading.classList.toggle("hidden", !showLoading);
    const showBlocked = client === "app" && (!realDemo.supported || realDemo.state === "error" || realDemo.state === "blocked");
    const blocked = $("#real-demo-blocked");
    if (blocked) blocked.classList.toggle("hidden", !showBlocked);
    const showFrame = realDemo.state === "ready";
    const frame = $("#real-demo-frame");
    if (frame) {
      frame.hidden = !showFrame;
      frame.style.visibility = showFrame ? "visible" : "hidden";
    }
    updateCliBackendUi();
    refreshLabStatus();
  }

  function showRealLoading(text, step = 1) {
    const label = $("#real-demo-loading-text");
    if (label) label.textContent = text;
    setRealStep("real-step-sw", step > 1 ? "done" : step === 1 ? "active" : "");
    setRealStep("real-step-ui", step > 2 ? "done" : step === 2 ? "active" : "");
    setRealStep("real-step-ready", step > 3 ? "done" : step === 3 ? "active" : "");
    setRealProgress(step >= 3 ? 88 : step === 2 ? 48 : 10);
    syncLabVisibility();
  }

  function waitForWorkerActive(reg, timeoutMs = 12000) {
    return new Promise((resolve) => {
      const active = reg.active;
      if (active && active.state === "activated" && !reg.installing && !reg.waiting) return resolve(active);
      const worker = reg.installing || reg.waiting || active;
      if (!worker) return resolve(active || null);
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve(reg.active || worker);
      };
      worker.addEventListener("statechange", () => {
        if (worker.state === "activated" || worker.state === "redundant") finish();
        else if (reg.active && reg.active.state === "activated") finish();
      });
      setTimeout(finish, timeoutMs);
    });
  }

  async function ensureServiceWorker() {
    if (realDemo.registration) return realDemo.registration;
    if (!realDemo.registrationPromise) {
      realDemo.registrationPromise = (async () => {
        const reg = await navigator.serviceWorker.register("./demo/opencode/sw.js", {
          scope: "./demo/opencode/",
          updateViaCache: "none",
        });
        await waitForWorkerActive(reg, 12000);
        realDemo.registration = reg;
        return reg;
      })();
      realDemo.registrationPromise.catch(() => {
        realDemo.registrationPromise = null;
      });
    }
    return realDemo.registrationPromise;
  }

  function frameLooksReady() {
    const frame = $("#real-demo-frame");
    let doc = null;
    try {
      doc = frame && frame.contentDocument;
    } catch {
      return false;
    }
    if (!doc || !doc.body) return false;
    const text = (doc.body.innerText || "").replace(/\s+/g, " ").trim();
    if (text.length < 40) return false;
    const appShell = /(Inicio|Buscar sesiones|Pestañas|Nueva sesi[oó]n|New session|Add images|Habilitar el plugin|Enable the .*plugin|Welcome to ATool)/i;
    if (!appShell.test(text)) return false;
    const interactive = Boolean(doc.querySelector("textarea, input[type='text'], input:not([type]), [contenteditable='true']"));
    return interactive || /(Habilitar el plugin|Enable the .*plugin|Welcome to ATool)/i.test(text);
  }

  function finishRealLoad(timedOut) {
    if (realDemo.poll) {
      clearInterval(realDemo.poll);
      realDemo.poll = null;
    }
    realDemo.ready = true;
    realDemo.state = "ready";
    realDemo.loadingStatus = "";
    setRealProgress(100);
    setRealStep("real-step-ui", "done");
    setRealStep("real-step-ready", "done");
    syncLabVisibility();
    ensureBridge();
    if (timedOut) realToast("The real UI is still booting in the background. Press Reset demo if it stays blank.");
  }

  function startRealLoadPolling() {
    if (realDemo.poll) clearInterval(realDemo.poll);
    const started = Date.now();
    realDemo.ready = false;
    realDemo.poll = setInterval(() => {
      if (frameLooksReady()) {
        finishRealLoad(false);
        return;
      }
      if (Date.now() - started > 60000) finishRealLoad(true);
    }, 220);
  }

  async function ensureRealDemo() {
    if (realDemo.started || state.demoMode !== "real") return;
    if (normalizeLabClient(state.labClient) !== "app") return;
    const reason = realDemoSupportReason();
    if (reason) {
      realDemo.supported = false;
      realDemo.state = "blocked";
      const blockedText = $("#real-demo-blocked-text");
      if (blockedText) blockedText.textContent = `${reason} The lightweight simulation is the best fit here.`;
      setRealStep("real-step-sw", "error");
      syncLabVisibility();
      return;
    }
    realDemo.started = true;
    realDemo.state = "loading";
    realDemo.ready = false;
    realDemo.loadingStatus = "Starting…";
    showRealLoading("Registering the in-browser mock backend (Service Worker)…", 1);
    try {
      const reg = await ensureServiceWorker();
      realDemo.registration = reg;
      setRealStep("real-step-sw", "done");
      setRealStep("real-step-ui", "active");
      setRealProgress(52);
      const label = $("#real-demo-loading-text");
      if (label) label.textContent = "Loading the real OpenCode V2 UI and ATool plugin (about 15 MB compressed on the first visit)…";
      const frame = $("#real-demo-frame");
      if (!frame) throw new Error("Missing iframe");
      if (!realDemo.frameBound) {
        realDemo.frameBound = true;
        frame.addEventListener("load", () => {
          realDemo.frameLoaded = true;
          if (realDemo.state === "loading") setRealProgress(78);
        });
        frame.addEventListener("error", () => {
          realDemo.state = "error";
          realDemo.ready = false;
          if (realDemo.poll) {
            clearInterval(realDemo.poll);
            realDemo.poll = null;
          }
          const blockedText = $("#real-demo-blocked-text");
          if (blockedText) blockedText.textContent = "The real OpenCode UI bundle could not be loaded. Check your connection and press Reset demo, or use the lightweight simulation.";
          syncLabVisibility();
        });
      }
      realDemo.frameLoaded = false;
      frame.src = `./demo/opencode/index.html?embed=atool-site&_=${Date.now()}`;
      startRealLoadPolling();
      syncLabVisibility();
    } catch (error) {
      realDemo.started = true;
      realDemo.state = "error";
      realDemo.ready = false;
      setRealStep("real-step-sw", "error");
      const blockedText = $("#real-demo-blocked-text");
      if (blockedText) blockedText.textContent = `The in-browser mock backend could not start: ${error && error.message ? error.message : String(error)}. The lightweight simulation works without Service Workers.`;
      syncLabVisibility();
    }
  }

  async function resetRealDemo() {
    if (realDemo.resetting || !realDemo.supported) return;
    realDemo.resetting = true;
    try {
      const reg = await ensureServiceWorker();
      realDemo.registration = reg;
      try {
        if (reg.active) reg.active.postMessage({ type: "MOCK_RESET" });
      } catch {}
      resetCliAfterMockReset();
      resetAndroidAfterReset();
      if (realDemo.started) {
        const frame = $("#real-demo-frame");
        realDemo.state = "loading";
        realDemo.ready = false;
        realDemo.loadingStatus = "Restarting UI…";
        showRealLoading("Resetting the mock backend and clearing local UI tabs…", 2);
        if (frame) frame.src = "about:blank";
        await new Promise((resolve) => setTimeout(resolve, 160));
        try {
          const keepPrefixes = ["plugin.srv:", "rune.plugin_trust:", "rune.dev:plugins.contributions", "atool-site-demo-v1"];
          const remove = [];
          for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (!key || keepPrefixes.some((prefix) => key.startsWith(prefix))) continue;
            if (key.startsWith("opencode.") || key.startsWith("opencode.window.") || key.startsWith("rune.copies:") || key === "rune.dev:plugins.contributions") remove.push(key);
          }
          for (const key of remove) localStorage.removeItem(key);
        } catch {}
        setRealStep("real-step-sw", "done");
        setRealStep("real-step-ui", "active");
        setRealStep("real-step-ready", "");
        setRealProgress(56);
        const label = $("#real-demo-loading-text");
        if (label) label.textContent = "Rebooting the real OpenCode V2 UI with fresh demo data…";
        if (frame) {
          realDemo.frameLoaded = false;
          frame.src = `./demo/opencode/index.html?embed=atool-site&reset=${Date.now()}`;
        }
        syncLabVisibility();
        startRealLoadPolling();
        realToast("Demo reset: mock backend, CLI, Android view and App tabs restored. ATool stays enabled.");
      } else {
        realToast("Demo reset: mock backend and CLI state restored.");
        syncLabVisibility();
      }
    } catch (error) {
      realToast(`Reset failed: ${error && error.message ? error.message : String(error)}`);
    } finally {
      realDemo.resetting = false;
    }
  }

  function toggleRealFullscreen() {
    const win = $("#real-demo-window");
    if (!win) return;
    if (document.fullscreenElement) {
      try {
        document.exitFullscreen();
      } catch {}
      return;
    }
    if (typeof win.requestFullscreen !== "function") {
      realToast("Fullscreen is not available in this browser.");
      return;
    }
    win.requestFullscreen().catch(() => realToast("Fullscreen was blocked by the browser."));
  }

  function updateFullscreenUi() {
    const active = Boolean(document.fullscreenElement && document.fullscreenElement.id === "real-demo-window");
    const btn = $("#real-demo-fullscreen-btn");
    if (!btn) return;
    const label = btn.querySelector(".tool-label");
    if (label) label.textContent = active ? "Exit fullscreen" : "Fullscreen";
    btn.title = active ? "Exit fullscreen" : "Toggle fullscreen";
    btn.setAttribute("aria-label", btn.title);
  }

  function maybeStartRealUi() {
    if (state.demoMode !== "real" || !realDemo.supported) return;
    if (normalizeLabClient(state.labClient) !== "app") return;
    if (!realDemo.inView) return;
    ensureRealDemo();
  }

  function setDemoMode(mode) {
    const next = mode === "sim" ? "sim" : "real";
    if (next === "real" && !realDemo.supported) {
      state.demoMode = "sim";
      renderAll();
      return;
    }
    state.demoMode = next;
    state.startMenuOpen = false;
    renderAll();
    if (next === "real") {
      if (state.labClient === "cli") ensureBridge();
      else {
        maybeStartRealUi();
        setTimeout(maybeStartRealUi, 120);
      }
    }
  }

  function renderDemoMode() {
    const real = state.demoMode !== "sim";
    const realBtn = $("#demo-tab-real");
    const simBtn = $("#demo-tab-sim");
    if (realBtn) {
      realBtn.classList.toggle("active", real);
      realBtn.setAttribute("aria-selected", real ? "true" : "false");
      realBtn.disabled = !realDemo.supported;
      if (!realDemo.supported) realBtn.title = "Your browser cannot run the real OpenCode UI (WebAssembly + Service Worker required).";
    }
    if (simBtn) {
      simBtn.classList.toggle("active", !real);
      simBtn.setAttribute("aria-selected", real ? "false" : "true");
    }
    const realPanel = $("#demo-mode-real");
    const simPanel = $("#demo-mode-sim");
    if (realPanel) realPanel.classList.toggle("hidden", !real);
    if (simPanel) simPanel.classList.toggle("hidden", real);
    updateRealClock();
    syncLabVisibility();
  }

  // ---------- Mock backend bridge (same-origin iframe inside SW scope) ----------
  function updateCliBackendUi() {
    const el = $("#cli-backend");
    if (!el) return;
    let kind = "loading";
    let text = "Mock backend · connecting…";
    if (labBridge.ready) {
      kind = "ready";
      text = "Mock backend · connected";
    } else if (labBridge.failed) {
      kind = "error";
      text = `Mock backend · offline${labBridge.error ? ` (${labBridge.error})` : ""}`;
    }
    el.classList.toggle("ready", kind === "ready");
    el.classList.toggle("error", kind === "error");
    el.replaceChildren(Object.assign(document.createElement("i")), document.createTextNode(` ${text}`));
  }

  function ensureBridge() {
    if (labBridge.loaded || labBridge.loading) return;
    if (!realDemo.supported) {
      labBridge.failed = true;
      labBridge.error = "unsupported browser";
      updateCliBackendUi();
      return;
    }
    labBridge.loading = true;
    const frame = $("#lab-bridge");
    if (!frame) {
      labBridge.failed = true;
      labBridge.error = "bridge missing";
      labBridge.loading = false;
      updateCliBackendUi();
      return;
    }
    const finishFail = (message) => {
      if (labBridge.ready) return;
      labBridge.failed = true;
      labBridge.error = message;
      labBridge.loading = false;
      if (labBridge.timer) {
        clearTimeout(labBridge.timer);
        labBridge.timer = null;
      }
      const error = new Error(message);
      for (const waiter of labBridge.readyWaiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      for (const [, pending] of labBridge.pending) {
        clearTimeout(pending.timer);
        pending.reject(error);
      }
      labBridge.pending.clear();
      updateCliBackendUi();
      refreshLabStatus();
    };
    ensureServiceWorker()
      .then(() => {
        if (labBridge.loaded) return;
        labBridge.loaded = true;
        labBridge.timer = setTimeout(() => finishFail("timed out starting the mock backend"), 15000);
        frame.addEventListener("load", () => {
          // The bridge page posts "ready" itself; this listener is only a nudge
          // for browsers that restore iframes from the back/forward cache.
          if (labBridge.ready) return;
        });
        frame.src = `./demo/opencode/bridge.html?t=${Date.now()}`;
      })
      .catch((error) => {
        finishFail(error && error.message ? error.message : String(error));
      });
  }

  function bridgeReady(timeout = 15000) {
    if (labBridge.ready) return Promise.resolve();
    if (labBridge.failed) return Promise.reject(new Error(labBridge.error || "Mock backend unavailable"));
    ensureBridge();
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const index = labBridge.readyWaiters.indexOf(waiter);
        if (index >= 0) labBridge.readyWaiters.splice(index, 1);
        reject(new Error("Mock backend did not respond"));
      }, timeout);
      labBridge.readyWaiters.push(waiter);
    });
  }

  function handleBridgeMessage(event) {
    if (event.origin !== location.origin) return;
    const frame = $("#lab-bridge");
    if (!frame || event.source !== frame.contentWindow) return;
    const data = event.data || {};
    if (data.source !== "oc-bridge") return;
    if (data.type === "ready") {
      labBridge.ready = true;
      labBridge.failed = false;
      labBridge.error = "";
      labBridge.loading = false;
      if (labBridge.timer) {
        clearTimeout(labBridge.timer);
        labBridge.timer = null;
      }
      for (const waiter of labBridge.readyWaiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.resolve();
      }
      updateCliBackendUi();
      refreshLabStatus();
      onBridgeReady();
      return;
    }
    if (data.type === "error") {
      labBridge.failed = true;
      labBridge.error = data.message || "bridge error";
      labBridge.loading = false;
      if (labBridge.timer) {
        clearTimeout(labBridge.timer);
        labBridge.timer = null;
      }
      const error = new Error(labBridge.error);
      for (const waiter of labBridge.readyWaiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
      updateCliBackendUi();
      refreshLabStatus();
      return;
    }
    if (data.type === "response" && data.id) {
      const pending = labBridge.pending.get(data.id);
      if (!pending) return;
      labBridge.pending.delete(data.id);
      clearTimeout(pending.timer);
      if (data.ok) {
        pending.resolve(data);
      } else {
        const message = (data.json && (data.json.message || data.json._tag)) || data.error || `Request failed (${data.status})`;
        const error = new Error(message);
        error.status = data.status;
        error.payload = data.json;
        pending.reject(error);
      }
    }
  }

  function bridgeRequest(path, opts = {}) {
    return bridgeReady().then(() => {
      const frame = $("#lab-bridge");
      if (!frame || !frame.contentWindow) return Promise.reject(new Error("Mock backend bridge is not available"));
      const id = `b${++labBridge.seq}`;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          labBridge.pending.delete(id);
          reject(new Error("Mock backend request timed out"));
        }, opts.timeout || 15000);
        labBridge.pending.set(id, {
          resolve,
          reject,
          timer,
        });
        frame.contentWindow.postMessage(
          {
            source: "atool-shell",
            type: "fetch",
            id,
            path,
            method: opts.method || "GET",
            body: opts.body,
          },
          location.origin
        );
      });
    });
  }

  async function bridgeJson(path, opts = {}) {
    const response = await bridgeRequest(path, opts);
    if (response.json !== null && response.json !== undefined) return response.json;
    return response.text;
  }

  async function bridgeRpc(method, input = {}) {
    const payload = await bridgeJson(`api/rpc/antigravity-local/${encodeURIComponent(method)}`, {
      method: "POST",
      body: { input },
    });
    if (payload && typeof payload === "object" && Object.prototype.hasOwnProperty.call(payload, "output")) return payload.output;
    return payload;
  }

  function onBridgeReady() {
    if (labAndroid.booted) {
      refreshAndroidSessions();
      refreshAndroidStatus();
    }
    if (!labCli.booted) return;
    // Refresh everything that comes from the mock backend once it is reachable.
    if (!labCli.busy) {
      refreshCliSessions();
      refreshCliStatus(false);
    }
    if (labCli.currentSession && $("#cli-transcript")?.dataset.view === "session" && !$("#cli-transcript")?.children.length) {
      selectCliSession(labCli.currentSession);
    }
  }

  // ---------- OpenCode CLI terminal view ----------
  function cliScrollBottom() {
    const scroller = $("#cli-scroll");
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }

  function cliTranscript() {
    return $("#cli-transcript");
  }

  function cliResetTranscript() {
    const root = cliTranscript();
    if (!root) return null;
    root.replaceChildren();
    delete root.dataset.view;
    return root;
  }

  function cliOut(lines) {
    const root = cliTranscript();
    if (!root) return null;
    const wrap = document.createElement("div");
    wrap.className = "cli-out";
    for (const item of lines) {
      const line = typeof item === "string" ? { text: item, cls: "" } : item;
      const row = document.createElement("div");
      row.className = `cli-line${line.cls ? ` ${line.cls}` : ""}`;
      row.textContent = line.text == null ? "" : String(line.text);
      wrap.appendChild(row);
    }
    root.appendChild(wrap);
    cliScrollBottom();
    return wrap;
  }

  function cliEcho(text) {
    const root = cliTranscript();
    if (!root) return null;
    if (root.dataset.view === "home") {
      root.replaceChildren();
      setCliView("session");
    }
    const row = document.createElement("div");
    row.className = "cli-echo";
    const mark = document.createElement("span");
    mark.textContent = "›";
    const body = document.createElement("span");
    body.textContent = text;
    row.append(mark, body);
    root.appendChild(row);
    cliScrollBottom();
    return row;
  }

  function setCliView(view) {
    const tui = $("#lab-cli");
    if (tui) tui.dataset.view = view;
    const root = cliTranscript();
    if (root) root.dataset.view = view;
  }

  function updateCliHomeSnapshot() {
    const el = $("#cli-home-snapshot");
    if (!el) return;
    const mode = labCli.effective === "acp" ? "ACP" : "Direct";
    const pct = Math.round(labCli.weeklyRemaining * 100);
    el.innerHTML = `<b>ATool ${mode}</b> · ${pct}% weekly · ${labCli.sessions.length} session${labCli.sessions.length === 1 ? "" : "s"} · mock backend`;
  }

  function renderCliWelcome() {
    const root = cliTranscript();
    if (!root) return;
    setCliView("home");
    root.innerHTML =
      `<div class="tui-home">` +
      renderTuiLogoHtml() +
      `<div class="tui-home-snapshot" id="cli-home-snapshot"></div>` +
      `</div>`;
    updateCliHomeSnapshot();
    cliScrollBottom();
  }

  function cliModelLabel(model) {
    if (!model || typeof model !== "object") return labCli.model;
    const id = model.id || "";
    const name = LAB_MODEL_NAMES[id] || id || labCli.model;
    const provider = model.providerID === "antigravity" ? "Antigravity" : model.providerID === "opencode" ? "OpenCode" : model.providerID || "";
    const variant = model.variant ? ` · ${model.variant}` : "";
    return `${name}${provider ? ` · ${provider}` : ""}${variant}`;
  }

  function cliMessageElement(item) {
    const wrap = document.createElement("div");
    if (item.type === "user") {
      wrap.className = "cli-msg user";
      const role = document.createElement("div");
      role.className = "cli-msg-role";
      role.textContent = "You";
      const text = document.createElement("div");
      text.className = "cli-msg-text";
      text.textContent = item.text || "";
      wrap.append(role, text);
      return wrap;
    }
    if (item.type === "assistant") {
      wrap.className = "cli-msg assistant";
      const role = document.createElement("div");
      role.className = "cli-msg-role";
      const who = document.createElement("span");
      who.textContent = "OpenCode";
      const meta = document.createElement("small");
      const agent = item.agent ? item.agent.charAt(0).toUpperCase() + item.agent.slice(1) : "Build";
      meta.textContent = `${agent} · ${cliModelLabel(item.model)}`;
      role.append(who, meta);
      wrap.appendChild(role);
      const content = Array.isArray(item.content) ? item.content : [];
      const reasoning = content.filter((part) => part && part.type === "reasoning").map((part) => part.text || "").filter(Boolean).join("\n\n");
      const text = content.filter((part) => part && part.type === "text").map((part) => part.text || "").join("\n");
      if (reasoning) {
        const details = document.createElement("details");
        details.className = "cli-reason";
        const summary = document.createElement("summary");
        summary.textContent = "Reasoning summary";
        const body = document.createElement("p");
        body.textContent = reasoning;
        details.append(summary, body);
        wrap.appendChild(details);
      }
      const textNode = document.createElement("div");
      textNode.className = "cli-msg-text";
      textNode.textContent = text || "(no text content)";
      wrap.appendChild(textNode);
      return wrap;
    }
    return null;
  }

  function renderCliMessages(items) {
    const root = cliTranscript();
    if (!root) return;
    root.replaceChildren();
    setCliView("session");
    // The API returns messages newest-first; the terminal reads chronologically.
    const chronological = (Array.isArray(items) ? items.slice() : []).reverse();
    let shown = 0;
    for (const item of chronological) {
      if (!item || item.type === "idle") continue;
      const node = cliMessageElement(item);
      if (!node) continue;
      root.appendChild(node);
      shown += 1;
    }
    if (shown === 0) {
      const empty = document.createElement("div");
      empty.className = "cli-line dim";
      empty.textContent = "This session has no messages yet. Type a prompt below to start it.";
      root.appendChild(empty);
    }
    cliScrollBottom();
  }

  function renderCliSessions() {
    // The TUI recreation has no sidebar; sessions are listed by /sessions and opened with /open.
  }

  async function refreshCliSessions() {
    if (!labBridge.ready) {
      renderCliSessions();
      return;
    }
    try {
      const payload = await bridgeJson("api/session");
      const list = payload && Array.isArray(payload.data) ? payload.data : [];
      labCli.sessions = list;
      renderCliSessions();
      updateCliHomeSnapshot();
    } catch {
      renderCliSessions();
    }
  }

  function updateCliQuickState(list) {
    // Reserved for future quick-state hints; keeps sessions list as the single source.
    return list;
  }

  function formatCliReset(iso) {
    if (!iso) return "";
    const target = new Date(iso).getTime();
    if (!Number.isFinite(target)) return "";
    let ms = target - Date.now();
    if (ms <= 0) return "now";
    const days = Math.floor(ms / 86400000);
    ms -= days * 86400000;
    const hours = Math.floor(ms / 3600000);
    ms -= hours * 3600000;
    const mins = Math.floor(ms / 60000);
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m`;
  }

  function cliPct(value, digits = 1) {
    return `${(Number(value) * 100).toFixed(digits)}%`;
  }

  async function refreshCliStatus(showError = false) {
    if (!labBridge.ready) {
      updateCliFooter();
      return;
    }
    try {
      const [mode, usage, task] = await Promise.all([
        bridgeRpc("mode").catch(() => null),
        bridgeRpc("usage").catch(() => null),
        bridgeRpc("taskMode", labCli.currentSession ? { sessionID: labCli.currentSession } : {}).catch(() => null),
      ]);
      if (mode && mode.transport) labCli.mode = mode.transport === "acp" ? "acp" : "direct";
      if (task) {
        labCli.effective = task.effective === "acp" ? "acp" : "direct";
        labCli.plan = task.plan || "";
        labCli.pendingPlan = task.pending || "";
      }
      if (usage && Array.isArray(usage.groups)) {
        const first = usage.groups[0]?.buckets?.find((bucket) => !bucket.disabled);
        if (first && typeof first.remaining === "number") labCli.weeklyRemaining = first.remaining;
      }
      updateCliFooter();
      updateCliHomeSnapshot();
    } catch (error) {
      if (showError) cliOut([{ text: `ATool status unavailable: ${error.message || error}`, cls: "warn" }]);
    }
  }

  function updateCliFooter() {
    const pill = $("#cli-atool-pill");
    if (pill) {
      const modeLabel = labCli.effective === "acp" ? "ACP" : "Direct";
      const planNote = labCli.plan && LAB_PLANS.includes(labCli.plan) ? ` · task ${labCli.plan}` : "";
      pill.textContent = `ATool ${modeLabel} · ${Math.round(labCli.weeklyRemaining * 100)}% left${planNote}`;
      pill.classList.toggle("acp", labCli.effective === "acp");
    }
    const tui = $("#lab-cli");
    if (tui) tui.dataset.mode = labCli.effective === "acp" ? "acp" : "direct";
    const agent = $("#cli-agent");
    if (agent) agent.textContent = labCli.agent;
    updateAndroidAtoolHint();
  }

  function initCliUi() {
    if (labCli.booted) return;
    labCli.booted = true;
    renderCliWelcome();
    updateCliFooter();
    updateCliBackendUi();
    renderCliSessions();
    ensureBridge();
  }

  function resetCliAfterMockReset() {
    labCli.busy = false;
    labCli.sessions = [];
    labCli.currentSession = null;
    labCli.mode = "direct";
    labCli.effective = "direct";
    labCli.plan = "";
    labCli.pendingPlan = "";
    labCli.weeklyRemaining = 0.712;
    labCli.history = [];
    labCli.historyIndex = 0;
    if (labCli.booted) {
      renderCliWelcome();
      renderCliSessions();
      updateCliFooter();
    }
    setTimeout(() => {
      if (!labBridge.ready) return;
      refreshCliSessions();
      refreshCliStatus(false);
    }, 160);
  }

  async function createCliSession(title) {
    const payload = await bridgeJson("api/session", {
      method: "POST",
      body: {
        title: title || "New CLI session",
        agent: "build",
        model: { id: "gemini-4-neon", providerID: "antigravity", variant: "medium" },
      },
    });
    const session = payload && payload.data;
    if (!session || !session.id) throw new Error("The mock backend did not return a session");
    return session;
  }

  async function selectCliSession(id) {
    if (!id) return;
    labCli.currentSession = id;
    labCli.busy = false;
    renderCliSessions();
    try {
      const payload = await bridgeJson(`api/session/${encodeURIComponent(id)}/message`);
      renderCliMessages(payload && payload.data);
      await refreshCliStatus(false);
    } catch (error) {
      cliResetTranscript();
      cliOut([{ text: `Could not load the session: ${error.message || error}`, cls: "err" }]);
    }
    focusCliInput();
  }

  function focusCliInput() {
    if (normalizeLabClient(state.labClient) !== "cli") return;
    const input = $("#cli-input");
    if (!input) return;
    try {
      input.focus({ preventScroll: true });
    } catch {}
  }

  function cliHistoryPush(text) {
    if (!text) return;
    if (labCli.history[labCli.history.length - 1] !== text) labCli.history.push(text);
    if (labCli.history.length > 80) labCli.history = labCli.history.slice(-80);
    labCli.historyIndex = labCli.history.length;
  }

  async function sendCliPrompt(text) {
    const prompt = text.trim();
    if (!prompt) return;
    if (labCli.busy) {
      cliEcho(prompt);
      cliOut([{ text: "Wait for the current reply to finish, or press Reset demo to restart the mock backend.", cls: "dim" }]);
      return;
    }
    labCli.busy = true;
    let pending = null;
    try {
      let sessionId = labCli.currentSession;
      if (!sessionId) {
        const title = prompt.replace(/\s+/g, " ").slice(0, 58);
        const session = await createCliSession(title);
        sessionId = session.id;
        labCli.currentSession = sessionId;
        cliResetTranscript();
        setCliView("session");
        refreshCliSessions();
      } else {
        const root = cliTranscript();
        if (root && root.dataset.view === "home") {
          root.replaceChildren();
          setCliView("session");
        }
      }
      const root = cliTranscript();
      if (!root) return;
      root.appendChild(cliMessageElement({ type: "user", text: prompt }));
      const pendingNode = document.createElement("div");
      pendingNode.className = "cli-msg assistant cli-pending-wrap";
      const role = document.createElement("div");
      role.className = "cli-msg-role";
      role.textContent = "OpenCode";
      const pendingText = document.createElement("div");
      pendingText.className = "cli-msg-text cli-pending";
      pendingText.textContent = "Thinking";
      pendingNode.append(role, pendingText);
      root.appendChild(pendingNode);
      pending = pendingNode;
      cliScrollBottom();

      const before = await bridgeJson(`api/session/${encodeURIComponent(sessionId)}/message`)
        .then((payload) => new Set((payload && payload.data ? payload.data : []).map((item) => item.id)))
        .catch(() => new Set());
      await bridgeJson(`api/session/${encodeURIComponent(sessionId)}/prompt`, {
        method: "POST",
        body: { text: prompt, delivery: "steer" },
      });
      let reply = null;
      const started = Date.now();
      while (Date.now() - started < 15000) {
        await new Promise((resolve) => setTimeout(resolve, 220));
        const payload = await bridgeJson(`api/session/${encodeURIComponent(sessionId)}/message`).catch(() => null);
        const items = payload && Array.isArray(payload.data) ? payload.data : [];
        const found = items.find((item) => item.type === "assistant" && !before.has(item.id));
        if (found) {
          reply = found;
          break;
        }
      }
      if (!pending || !pending.isConnected) return;
      pending.remove();
      pending = null;
      if (!reply) {
        cliOut([{ text: "The mock backend did not return an assistant message in time. Try Reset demo.", cls: "warn" }]);
      } else {
        root.appendChild(cliMessageElement(reply));
        cliScrollBottom();
      }
      await refreshCliSessions();
      await refreshCliStatus(false);
    } catch (error) {
      if (pending && pending.isConnected) pending.remove();
      cliOut([{ text: `Prompt failed: ${error && error.message ? error.message : String(error)}`, cls: "err" }]);
    } finally {
      labCli.busy = false;
    }
  }

  function cliUsageLines(usage) {
    const lines = [];
    if (!usage || !Array.isArray(usage.groups)) return [{ text: "No quota data from the mock backend.", cls: "warn" }];
    for (const group of usage.groups) {
      lines.push({ text: group.name, cls: "accent" });
      const buckets = Array.isArray(group.buckets) ? group.buckets : [];
      for (const bucket of buckets) {
        const label = bucket.window === "5h" ? "5-hour" : "Weekly";
        if (bucket.disabled) {
          lines.push({ text: `  ${label.padEnd(7)} disabled on this plan`, cls: "dim" });
          continue;
        }
        const remaining = Number(bucket.remaining) || 0;
        const filled = Math.round(clamp(remaining, 0, 1) * 10);
        const bar = "█".repeat(filled) + "░".repeat(10 - filled);
        const reset = formatCliReset(bucket.resetAt);
        lines.push({
          text: `  ${label.padEnd(7)} [${bar}] ${cliPct(remaining)} left · ${cliPct(1 - remaining)} used${reset ? ` · resets in ${reset}` : ""}`,
          cls: remaining <= 0 ? "warn" : "",
        });
      }
    }
    return lines;
  }

  function cliCompactQuotaLines(usage) {
    const lines = [];
    if (!usage || !Array.isArray(usage.groups)) return lines;
    for (const group of usage.groups) {
      const shortGroup = /Claude/i.test(group.name) ? "Claude/GPT" : /Gemini/i.test(group.name) ? "Gemini" : group.name;
      for (const bucket of Array.isArray(group.buckets) ? group.buckets : []) {
        const windowLabel = bucket.window === "5h" ? "5-hour" : "Weekly";
        if (bucket.disabled) {
          lines.push(`  ${shortGroup} ${windowLabel}: disabled`);
          continue;
        }
        const reset = formatCliReset(bucket.resetAt);
        lines.push(`  ${shortGroup} ${windowLabel}: ${Math.round((Number(bucket.remaining) || 0) * 100)}% left${reset ? ` · ${reset}` : ""}`);
      }
    }
    return lines;
  }

  async function runCliCommand(raw) {
    const text = raw.trim();
    if (!text) return;
    const parts = text.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const args = parts.slice(1);
    cliHistoryPush(text);
    cliEcho(text);
    try {
      switch (cmd) {
        case "/help": {
          cliOut([
            { text: "OpenCode CLI · interactive demo commands", cls: "accent" },
            { text: "  /help                     Show this help" },
            { text: "  /new [title]              Start a new session" },
            { text: "  /sessions                 List sessions from the mock backend" },
            { text: "  /open <number|id>         Open a session by list number or id" },
            { text: "  /models                   Show the available models and variants" },
            { text: "  /agents                   Show the primary agents" },
            { text: "  /clear                    Clear the terminal scrollback" },
            { text: "  /agy-status               ATool provider, transport, agy version and sync" },
            { text: "  /agy-usage                Quota buckets and reset countdowns" },
            { text: "  /agy-stats                Token, cache and cost stats for the current session" },
            { text: "  /agy-mode [direct|acp]    Show or switch the global ATool transport" },
            { text: "  /agy-task [next|session] [plan]  Show or assign a task plan" },
            { text: "  /agy-sync [off|cli|app|all] [overwrite on|off]  Session sync" },
            { text: "  /agy-quota                Post compact display-only quota notices" },
            { text: "  /agy-update [check|download|install|rollback|notes|status|log]" },
            { text: "  /agy-import [id]          List or import an Antigravity conversation" },
            { text: "  /agy-reload               Reload the model catalog" },
            { text: "" },
            { text: "Plain text is sent to the in-browser mock backend; !cmd simulates a shell command.", cls: "dim" },
          ]);
          break;
        }
        case "/clear": {
          cliResetTranscript();
          setCliView("session");
          break;
        }
        case "/new": {
          const title = args.length ? args.join(" ") : "New CLI session";
          const session = await createCliSession(title);
          labCli.currentSession = session.id;
          cliResetTranscript();
          setCliView("session");
          cliOut([
            { text: `Started new session: ${session.title || title}`, cls: "ok" },
            { text: `  id ${session.id}` },
            { text: "Type a prompt below, or run /sessions to list and open sessions.", cls: "dim" },
          ]);
          await refreshCliSessions();
          await refreshCliStatus(false);
          break;
        }
        case "/sessions": {
          const payload = await bridgeJson("api/session");
          const list = payload && Array.isArray(payload.data) ? payload.data : [];
          const lines = [{ text: `${list.length} session${list.length === 1 ? "" : "s"} in the mock backend`, cls: "accent" }];
          for (let i = 0; i < Math.min(list.length, 12); i++) {
            const session = list[i];
            const active = session.id === labCli.currentSession ? "●" : "○";
            lines.push({ text: `${active} ${String(i + 1).padStart(2)}  ${(session.title || "(untitled)").slice(0, 46)}`, cls: session.id === labCli.currentSession ? "ok" : "" });
          }
          if (!list.length) lines.push({ text: "No sessions yet. Type a prompt to create one.", cls: "dim" });
          else lines.push({ text: "Run /open <number> to open a session, or /new [title] to start one.", cls: "dim" });
          cliOut(lines);
          break;
        }
        case "/open": {
          const key = args[0] || "";
          if (!key) {
            cliOut([{ text: "Usage: /open <number|session-id>", cls: "warn" }]);
            break;
          }
          const payload = await bridgeJson("api/session");
          const list = payload && Array.isArray(payload.data) ? payload.data : [];
          let session = /^\d+$/.test(key) ? list[Number(key) - 1] : list.find((item) => item.id === key || item.id.startsWith(key));
          if (!session) {
            cliOut([{ text: `No session matches "${key}". Run /sessions to see the numbered list.`, cls: "warn" }]);
            break;
          }
          await selectCliSession(session.id);
          break;
        }
        case "/models": {
          const catalog = await bridgeRpc("catalog");
          const models = catalog && Array.isArray(catalog.models) ? catalog.models : [];
          const lines = [{ text: `${models.length} models available in the mock catalog`, cls: "accent" }];
          for (const model of models) {
            const current = model.id === "gemini-4-neon" ? " (active)" : "";
            const variants = Array.isArray(model.variants) && model.variants.length ? ` · ${model.variants.join("/")}` : "";
            lines.push({ text: `  ${model.name}${current}${variants}` });
          }
          lines.push({ text: "The CLI view keeps Gemini 4 Neon for its prompts; switch models in the App composer.", cls: "dim" });
          cliOut(lines);
          break;
        }
        case "/agents": {
          cliOut([
            { text: "Primary agents", cls: "accent" },
            { text: "  Build (active)  Executes tools based on configured permissions" },
            { text: "  Plan            Read-only analysis before implementation" },
            { text: "The CLI view uses Build; switch agents in the App with Shift+Tab.", cls: "dim" },
          ]);
          break;
        }
        case "/agy-status": {
          const [status, mode, sync, task, info] = await Promise.all([
            bridgeRpc("status"),
            bridgeRpc("mode"),
            bridgeRpc("sessionSync"),
            bridgeRpc("taskMode", labCli.currentSession ? { sessionID: labCli.currentSession } : {}),
            bridgeRpc("updateInfo").catch(() => null),
          ]);
          const transport = mode && mode.transport === "acp" ? "ACP" : "Direct";
          const effective = task && task.effective === "acp" ? "ACP" : "Direct";
          const plan = task && task.plan ? task.plan : "off";
          const pending = task && task.pending ? task.pending : "";
          const syncLabel = sync && sync.scope && sync.scope !== "off" ? `${sync.scope}${sync.overwrite ? " · overwrite" : ""}` : "off";
          cliOut([
            { text: `ATool ${info && info.installedVersion ? "v" + info.installedVersion : "companion plugin"} · mock provider status`, cls: "accent" },
            { text: `  transport:   ${transport}${plan !== "off" ? ` · task plan ${plan} (effective ${effective})` : ""}${pending ? ` · next task ${pending}` : ""}` },
            { text: `  provider:    ${status && status.connected ? "connected" : "offline"} · ${status && status.modelCount ? status.modelCount : 0} models · agy ${status && status.agyVersion ? status.agyVersion : "unknown"}` },
            { text: `  binary:      ${status && status.binary ? status.binary : "unknown"}` },
            { text: `  session sync: ${syncLabel}${sync && sync.watcher ? " · watcher on" : ""}` },
            { text: `  updates:     installed v${info && info.installedVersion ? info.installedVersion : "0.5.2"} · rollback ${info && info.rollbackAvailable ? "available" : "none"}` },
            { text: "Simulated state from the in-browser mock backend; no provider was contacted.", cls: "dim" },
          ]);
          labCli.mode = mode && mode.transport === "acp" ? "acp" : "direct";
          labCli.effective = effective === "ACP" ? "acp" : "direct";
          labCli.plan = plan === "off" ? "" : plan;
          labCli.pendingPlan = pending;
          updateCliFooter();
          break;
        }
        case "/agy-usage": {
          const usage = await bridgeRpc("usage");
          const lines = cliUsageLines(usage);
          const first = usage && usage.groups && usage.groups[0] && usage.groups[0].buckets ? usage.groups[0].buckets.find((bucket) => !bucket.disabled) : null;
          if (first && typeof first.remaining === "number") labCli.weeklyRemaining = first.remaining;
          lines.push({ text: "Quota data is synthetic from the browser demo fixture.", cls: "dim" });
          cliOut(lines);
          updateCliFooter();
          break;
        }
        case "/agy-stats": {
          const usage = await bridgeRpc("usage");
          const sessions = usage && Array.isArray(usage.sessions) ? usage.sessions : [];
          const current = sessions.find((session) => session.sessionID === labCli.currentSession);
          const stats = current || sessions[0];
          if (!stats) {
            cliOut([{ text: "No session stats yet.", cls: "dim" }]);
            break;
          }
          const sample = current ? "" : " (sample session from the fixture)";
          cliOut([
            { text: `Session stats${sample}`, cls: "accent" },
            { text: `  model:   ${LAB_MODEL_NAMES[stats.modelID] || stats.modelID} · ${stats.variant || "medium"} · ${stats.transport === "acp" ? "ACP" : "Direct"}` },
            { text: `  context: ${formatTokens(stats.contextUsed)} / ${formatTokens(stats.contextSize)} tokens (${Number(stats.contextPercent || 0).toFixed(2)}%) · cache hit ${Number(stats.cacheHitPercent || 0).toFixed(1)}%` },
            { text: `  tokens:  input ${formatTokens(stats.inputTokens)} (cached ${formatTokens(stats.cacheReadInputTokens || 0)}) · output ${formatTokens(stats.outputTokens)} · reasoning ${formatTokens(stats.reasoningTokens || 0)} · total ${formatTokens(stats.totalTokens)}` },
            { text: `  cost:    $${Number(stats.costUsd || 0).toFixed(4)} equivalent API cost · ${stats.turns || 0} turn${stats.turns === 1 ? "" : "s"}` },
            { text: "Synthetic usage from the mock backend.", cls: "dim" },
          ]);
          break;
        }
        case "/agy-mode": {
          if (args.length === 0) {
            const mode = await bridgeRpc("mode");
            cliOut([{ text: `ATool transport: ${mode && mode.transport === "acp" ? "ACP" : "Direct"}` }]);
            break;
          }
          const next = args[0].toLowerCase() === "acp" ? "acp" : args[0].toLowerCase() === "direct" ? "direct" : "";
          if (!next) {
            cliOut([{ text: "Usage: /agy-mode [direct|acp]", cls: "warn" }]);
            break;
          }
          const result = await bridgeRpc("setMode", { transport: next });
          labCli.mode = result && result.transport === "acp" ? "acp" : "direct";
          await refreshCliStatus(false);
          cliOut([
            { text: `ATool transport switched to ${next === "acp" ? "ACP" : "Direct"} (${result && result.modelCount ? result.modelCount + " models" : "mock provider"}).`, cls: "ok" },
            { text: next === "acp" ? "ACP runs agy acp's own harness — the ToS-compliant route." : "Note: Direct uses Antigravity OAuth inside OpenCode's loop and is not ToS-compliant. Prefer ACP or an official Gemini API key.", cls: next === "acp" ? "dim" : "warn" },
            { text: "Shared state: open the ATool panel in the App view to see the same mode.", cls: "dim" },
          ]);
          break;
        }
        case "/agy-task": {
          let target = "session";
          let index = 0;
          if (args[0] === "next" || args[0] === "session") {
            target = args[0];
            index = 1;
          }
          const plan = args[index] ? args[index].toLowerCase() : "";
          if (!plan) {
            const task = await bridgeRpc("taskMode", labCli.currentSession ? { sessionID: labCli.currentSession } : {});
            cliOut([
              { text: "Task plan", cls: "accent" },
              { text: `  global transport: ${task && task.transport === "acp" ? "ACP" : "Direct"}` },
              { text: `  session plan:     ${task && task.plan ? task.plan : "off"} · effective ${task && task.effective === "acp" ? "ACP" : "Direct"}` },
              { text: `  next task:        ${task && task.pending ? task.pending : "off"}` },
              { text: "Usage: /agy-task [next|session] <off|direct|acp|direct->acp|acp->direct|direct<->acp|acp<->direct>", cls: "dim" },
            ]);
            break;
          }
          if (!LAB_PLANS.includes(plan)) {
            cliOut([{ text: `Unknown plan "${plan}". Use: ${LAB_PLANS.join(", ")}`, cls: "warn" }]);
            break;
          }
          const input = { plan };
          if (target === "session" && labCli.currentSession) input.sessionID = labCli.currentSession;
          const result = await bridgeRpc("setTaskMode", input);
          labCli.plan = result && result.plan ? result.plan : "";
          labCli.pendingPlan = result && result.pending ? result.pending : "";
          labCli.effective = result && result.effective === "acp" ? "acp" : "direct";
          updateCliFooter();
          cliOut([
            { text: `Task plan updated (${target === "next" || !labCli.currentSession ? "next task" : "this session"}): ${plan}.`, cls: "ok" },
            { text: `  global ${result && result.transport === "acp" ? "ACP" : "Direct"} · active plan ${result && result.plan ? result.plan : "off"} · effective ${result && result.effective === "acp" ? "ACP" : "Direct"}${result && result.pending ? ` · pending next ${result.pending}` : ""}` },
            { text: "Open the ATool panel in App to see the Task plan card in sync.", cls: "dim" },
          ]);
          break;
        }
        case "/agy-sync": {
          let scope;
          let overwrite;
          for (let i = 0; i < args.length; i++) {
            const arg = args[i].toLowerCase();
            if (["off", "cli", "app", "all"].includes(arg)) scope = arg;
            if (arg === "overwrite" && args[i + 1]) {
              const value = args[i + 1].toLowerCase();
              if (value === "on") overwrite = true;
              else if (value === "off") overwrite = false;
              i += 1;
            }
          }
          if (scope === undefined && overwrite === undefined) {
            const sync = await bridgeRpc("sessionSync");
            cliOut([
              { text: "Session sync", cls: "accent" },
              { text: `  scope: ${sync && sync.scope ? sync.scope : "off"} · enabled ${sync && sync.enabled ? "yes" : "no"} · watcher ${sync && sync.watcher ? "on" : "off"}` },
              { text: `  stores: ${sync && Array.isArray(sync.stores) && sync.stores.length ? sync.stores.join(", ") : "none"} · overwrite ${sync && sync.overwrite ? "on" : "off"} · linked ${sync && sync.links ? sync.links : 0}` },
              { text: "Usage: /agy-sync <off|cli|app|all> [overwrite on|off]", cls: "dim" },
            ]);
            break;
          }
          const input = {};
          if (scope !== undefined) input.scope = scope;
          if (overwrite !== undefined) input.overwrite = overwrite;
          const sync = await bridgeRpc("setSessionSync", input);
          cliOut([
            { text: `Session sync updated: scope ${sync && sync.scope ? sync.scope : "off"} · overwrite ${sync && sync.overwrite ? "on" : "off"} · watcher ${sync && sync.watcher ? "running" : "idle"}.`, cls: "ok" },
            { text: "Antigravity stores stay read-only; this is a simulated watcher state.", cls: "dim" },
          ]);
          break;
        }
        case "/agy-quota": {
          const [report, usage] = await Promise.all([bridgeRpc("quotaReport"), bridgeRpc("usage")]);
          const compact = cliCompactQuotaLines(usage);
          cliOut([
            { text: `Posted ${report && typeof report.posted === "number" ? report.posted : compact.length} display-only quota notices to the session (resume: false).`, cls: "ok" },
            ...compact.map((line) => ({ text: line })),
            { text: "This is the compact format Remote/Mobile clients receive from the server command.", cls: "dim" },
          ]);
          break;
        }
        case "/agy-update": {
          const op = (args[0] || "status").toLowerCase();
          if (op === "status" || op === "info") {
            const [info, checked] = await Promise.all([bridgeRpc("updateInfo"), bridgeRpc("checkUpdate").catch(() => null)]);
            cliOut([
              { text: "ATool update center (simulated)", cls: "accent" },
              { text: `  installed: v${info && info.installedVersion ? info.installedVersion : "?"} · previous v${info && info.previousVersion ? info.previousVersion : "-"} · rollback ${info && info.rollbackAvailable ? "available" : "none"}` },
              { text: `  staged:    ${info && info.stagedVersion ? "v" + info.stagedVersion : "none"} · latest v${checked && checked.latestVersion ? checked.latestVersion : "?"}${checked && checked.updateAvailable ? " (update available)" : " (up to date)"}` },
              { text: `  log:       ${info && info.logPath ? info.logPath : "C:\\AToolDemo\\config\\antigravity-update.log"}` },
            ]);
            break;
          }
          if (op === "check") {
            const result = await bridgeRpc("checkUpdate");
            cliOut([
              { text: result && result.updateAvailable ? `Update available: v${result.latestVersion} (installed v${result.currentVersion}).` : `ATool is up to date (v${result && result.currentVersion ? result.currentVersion : "?"}).`, cls: result && result.updateAvailable ? "ok" : "" },
              ...(result && result.releaseName ? [{ text: `  ${result.releaseName}` }, { text: `  ${result.releaseUrl || ""}`, cls: "dim" }] : []),
              { text: "Simulated check: nothing was downloaded from GitHub.", cls: "dim" },
            ]);
            break;
          }
          if (op === "download") {
            const result = await bridgeRpc("downloadUpdate");
            cliOut([{ text: `Downloaded and verified v${result && result.latestVersion ? result.latestVersion : "?"} into the simulated update cache.`, cls: "ok" }, { text: "Run /agy-update install to apply it.", cls: "dim" }]);
            break;
          }
          if (op === "install") {
            const result = await bridgeRpc("installUpdate");
            cliOut([{ text: `Installed v${result && result.installedVersion ? result.installedVersion : "?"} (was v${result && result.previousVersion ? result.previousVersion : "?"}).`, cls: "ok" }, { text: "The real UI keeps running the plugin files shipped in the bundle; this updates the mock state only.", cls: "dim" }]);
            break;
          }
          if (op === "rollback") {
            const result = await bridgeRpc("rollbackUpdate");
            cliOut([{ text: `Rolled back to v${result && result.installedVersion ? result.installedVersion : "?"}.`, cls: "ok" }]);
            break;
          }
          if (op === "notes" || op === "releases") {
            const payload = await bridgeRpc("releaseNotes");
            const releases = payload && Array.isArray(payload.releases) ? payload.releases : [];
            cliOut([{ text: "Recent releases (simulated feed)", cls: "accent" }, ...releases.slice(0, 4).map((release) => ({ text: `  ${release.tag || release.version}  ${release.name || ""}` }))]);
            break;
          }
          if (op === "log") {
            const payload = await bridgeRpc("readUpdateLog");
            const lines = String((payload && payload.content) || "").split("\n").slice(-8);
            cliOut([{ text: `Update log · ${payload && payload.path ? payload.path : ""}`, cls: "accent" }, ...lines.map((line) => ({ text: `  ${line}` }))]);
            break;
          }
          cliOut([{ text: `Update actions: check · download · install · rollback · notes · status · log`, cls: "warn" }]);
          break;
        }
        case "/agy-import": {
          const payload = await bridgeRpc("sessions", { limit: 12 });
          const list = payload && Array.isArray(payload.sessions) ? payload.sessions : [];
          if (!args.length) {
            cliOut([
              { text: `${list.length} Antigravity conversations available (read-only mock catalog)`, cls: "accent" },
              ...list.map((item) => ({ text: `  ${item.id}  ${item.store.padEnd(16)}  ${String(item.stepCount).padStart(2)} steps  ${item.title}` })),
              { text: "Import one with /agy-import <id>, or use the Antigravity sessions card in the App panel.", cls: "dim" },
            ]);
            break;
          }
          const id = args[0];
          const item = list.find((entry) => entry.id === id);
          if (!item) {
            cliOut([{ text: `Session "${id}" was not found. Run /agy-import to list available ids.`, cls: "warn" }]);
            break;
          }
          const result = await bridgeRpc("importSession", { id: item.id, store: item.store });
          await refreshCliSessions();
          if (result && result.sessionID) {
            cliOut([{ text: `Imported "${item.title}" as ${result.sessionID}. Opening it now.`, cls: "ok" }]);
            await selectCliSession(result.sessionID);
          } else {
            cliOut([{ text: "Import returned no session id.", cls: "warn" }]);
          }
          break;
        }
        case "/agy-reload": {
          const result = await bridgeRpc("reloadModels");
          cliOut([{ text: `Reloaded ${result && result.modelCount ? result.modelCount : "the"} models from the mock catalog.`, cls: "ok" }]);
          break;
        }
        default: {
          cliOut([{ text: `Unknown command "${cmd}". Type /help for the available commands.`, cls: "err" }]);
        }
      }
    } catch (error) {
      cliOut([{ text: `${cmd} failed: ${error && error.message ? error.message : String(error)}`, cls: "err" }]);
    }
  }

  function cliShellSim(command) {
    const cmd = command.trim();
    if (!cmd) {
      cliOut([{ text: "Usage: !<command> (for example !git status). Shell execution is simulated in this browser demo.", cls: "dim" }]);
      return;
    }
    if (/^git\s+status/i.test(cmd)) {
      cliOut([
        { text: "On branch main", cls: "dim" },
        { text: "Your branch is up to date with 'origin/main'.", cls: "dim" },
        { text: "nothing to commit, working tree clean", cls: "ok" },
        { text: "(simulated output — no shell was executed)", cls: "dim" },
      ]);
      return;
    }
    cliOut([
      { text: `simulated: ${cmd}: command not executed in the browser demo`, cls: "dim" },
      { text: "This terminal view has no shell access; use the in-browser mock API only.", cls: "dim" },
    ]);
  }

  async function submitCliInput(raw) {
    const text = String(raw == null ? "" : raw).trim();
    if (!text) return;
    focusCliInput();
    if (text.startsWith("/")) {
      await runCliCommand(text);
      return;
    }
    if (text.startsWith("!")) {
      cliHistoryPush(text);
      const root = cliTranscript();
      if (root && root.dataset.view === "home") {
        root.replaceChildren();
        setCliView("session");
      }
      cliEcho(text);
      cliShellSim(text.slice(1));
      return;
    }
    cliHistoryPush(text);
    await sendCliPrompt(text);
  }

  // ---------- Android Remote view: recreation of the official OpenCode Android app UI ----------
  // The official Android client is native Kotlin + Jetpack Compose. This view recreates its
  // Material 3 layout, palette and copy from anomalyco/opencode-mobile and talks to the same
  // in-browser mock backend through bridge.html (no APK, server, tunnel or account involved).
  const ANDROID_ICONS = {
    search: '<circle cx="11" cy="11" r="7"/><path d="M16.5 16.5L21 21"/>',
    dots: '<circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.3" fill="currentColor" stroke="none"/>',
    "dots-v": '<circle cx="12" cy="5" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.3" fill="currentColor" stroke="none"/>',
    layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 12l9 5 9-5"/><path d="M3 16l9 5 9-5"/>',
    "chevron-down": '<path d="M6 9l6 6 6-6"/>',
    pencil: '<path d="M12 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>',
    phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.4 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.7 2z"/>',
    gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.9.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.9 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.9l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.9.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.9-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.9v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3M8 22h8"/>',
    "arrow-up": '<path d="M12 19V5M5 12l7-7 7 7"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    check: '<path d="M20 6L9 17l-5-5"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6"/>',
    phoneend: '<path d="M3.5 8.5c5-3.5 12-3.5 17 0l-2.2 2.7-3.4-1.2-.7 2.1a12.7 12.7 0 0 0-4.4 0l-.7-2.1-3.4 1.2L3.5 8.5z" transform="rotate(135 12 12)"/>',
    pause: '<path d="M9 5v14M15 5v14"/>',
    play: '<path d="M8 5l11 7-11 7V5z"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/>',
  };

  function andIcon(name, cls = "") {
    const body = ANDROID_ICONS[name] || "";
    return `<svg${cls ? ` class="${cls}"` : ""} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  function updateAndroidClock() {
    const el = $("#android-clock");
    if (!el) return;
    try {
      el.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch {
      el.textContent = "10:50";
    }
  }

  function showAndroidToast(message) {
    const el = $("#and-toast");
    if (!el) return;
    el.textContent = message;
    el.hidden = false;
    if (labAndroid.toastTimer) clearTimeout(labAndroid.toastTimer);
    labAndroid.toastTimer = setTimeout(() => {
      el.hidden = true;
      labAndroid.toastTimer = null;
    }, 2800);
  }

  async function copyPlainText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        const ok = document.execCommand("copy");
        document.body.removeChild(area);
        return ok;
      } catch {
        return false;
      }
    }
  }

  function androidProjectName(session) {
    const dir = (session && session.location && session.location.directory) || "";
    if (/voxel/i.test(dir)) return "voxel-sandbox";
    return "atool-workspace";
  }

  function androidDictate() {
    const input = $("#android-input");
    if (!input) return;
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      showAndroidToast("Voice dictation isn't available in this browser. Type your message instead.");
      return;
    }
    try {
      const rec = new SR();
      rec.lang = "en-US";
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = (event) => {
        let text = "";
        for (let i = 0; i < event.results.length; i++) text += event.results[i][0].transcript;
        text = text.trim();
        if (!text) return;
        input.value = `${input.value}${input.value && !/\s$/.test(input.value) ? " " : ""}${text}`;
        labAndroid.draftPrompt = input.value;
        updateAndroidComposer();
      };
      rec.onerror = () => showAndroidToast("Voice dictation failed or was denied.");
      rec.start();
      showAndroidToast("Listening…");
    } catch {
      showAndroidToast("Voice dictation is unavailable.");
    }
  }

  function initAndroidUi() {
    if (labAndroid.booted) return;
    labAndroid.booted = true;
    const app = $("#android-app");
    if (!app) return;
    app.dataset.theme = labAndroid.theme;
    app.innerHTML =
      `<div class="and-view" id="and-view-home">` +
      `<div class="and-home">` +
      `<header class="and-home-head">` +
      `<button type="button" class="and-title-btn" data-action="android-server-picker" aria-label="Paired server and projects"><span id="and-server-title">Demo Server</span>${andIcon("chevron-down")}</button>` +
      `<div class="and-head-actions">` +
      `<button type="button" class="and-search-btn" data-action="android-toggle-search" aria-label="Search sessions" title="Search sessions">${andIcon("search")}</button>` +
      `<button type="button" class="and-dots-btn" data-action="android-toggle-menu" aria-label="More options" title="More options">${andIcon("dots")}</button>` +
      `</div></header>` +
      `<div class="and-search-row" id="and-search-row" hidden>` +
      `<input class="and-search-input" id="android-search-input" type="search" placeholder="Search sessions" aria-label="Search sessions" autocomplete="off">` +
      `<button type="button" class="and-search-cancel" data-action="android-toggle-search">Cancel</button>` +
      `</div>` +
      `<div class="and-scroll" id="and-scroll">` +
      `<button type="button" class="and-catchup" data-action="android-catchup">${andIcon("layers")}<span>Catch Up</span><span class="and-catchup-count" id="and-catchup-count"></span></button>` +
      `<div class="and-section-label" id="and-section-label">Recents</div>` +
      `<div class="and-sessions" id="and-sessions"></div>` +
      `</div>` +
      `<footer class="and-home-foot">` +
      `<button type="button" class="and-new-btn" data-action="android-new-session">${andIcon("pencil")}<span>New Session</span></button>` +
      `<div class="and-foot-group">` +
      `<button type="button" class="and-foot-btn" data-action="android-call" aria-label="Call a session" title="Call a session">${andIcon("phone")}</button>` +
      `<button type="button" class="and-foot-btn" data-action="android-settings" aria-label="Settings" title="Settings">${andIcon("gear")}</button>` +
      `</div></footer>` +
      `</div></div>` +
      `<div class="and-view" id="and-view-session" hidden>` +
      `<div class="and-session">` +
      `<header class="and-session-head">` +
      `<button type="button" class="and-head-icon" id="and-menu-btn" data-action="android-back-home" aria-label="Back to sessions">${andIcon("menu")}<i class="and-menu-dot"></i></button>` +
      `<div class="and-session-heading"><b id="and-session-title">Session</b><span id="and-session-sub">atool-workspace</span></div>` +
      `<button type="button" class="and-head-icon" id="and-session-more" data-action="android-session-menu" aria-label="Session options" title="Session options">${andIcon("dots-v")}</button>` +
      `</header>` +
      `<div class="and-transcript" id="and-transcript"><div class="and-transcript-inner" id="and-transcript-inner"></div></div>` +
      `<footer class="and-composer-dock">` +
      `<div class="and-attachments" id="and-attachments" hidden></div>` +
      `<form class="and-composer" id="android-form" autocomplete="off">` +
      `<button type="button" class="and-composer-icon" data-action="android-attach" aria-label="Attach a file" title="Attach a file">${andIcon("plus")}</button>` +
      `<textarea class="and-composer-input" id="android-input" rows="1" placeholder="Message" aria-label="Message"></textarea>` +
      `<button type="button" class="and-composer-icon" data-action="android-mic" aria-label="Dictate" title="Dictate">${andIcon("mic")}</button>` +
      `<button type="submit" class="and-send-btn" id="android-send" aria-label="Send message" title="Send message">${andIcon("phone", "icon-call")}${andIcon("arrow-up", "icon-send")}</button>` +
      `</form>` +
      `<input type="file" id="android-file-input" hidden>` +
      `</footer>` +
      `</div></div>` +
      `<div class="and-sheet-host" id="and-sheet-host"></div>` +
      `<div class="and-toast" id="and-toast" hidden></div>`;
    updateAndroidClock();
    setAndroidView("home");
    renderAndroidHome();
  }

  function setAndroidView(view) {
    labAndroid.view = view === "session" ? "session" : "home";
    const home = $("#and-view-home");
    const session = $("#and-view-session");
    if (home) home.hidden = labAndroid.view !== "home";
    if (session) session.hidden = labAndroid.view !== "session";
  }

  function androidSessionItems() {
    let list = labAndroid.allSessions.slice();
    if (labAndroid.projectFilter !== "all") {
      list = list.filter((session) => androidProjectName(session) === labAndroid.projectFilter);
    }
    const query = labAndroid.query.trim().toLowerCase();
    if (query) {
      list = list.filter((session) => String(session.title || "").toLowerCase().includes(query) || String(session.id || "").toLowerCase().includes(query));
    }
    return list;
  }

  function renderAndroidHome() {
    if (!labAndroid.booted) return;
    const app = $("#android-app");
    if (app) app.dataset.theme = labAndroid.theme;
    const searchRow = $("#and-search-row");
    if (searchRow) searchRow.hidden = !labAndroid.searchOpen;
    const searchInput = $("#android-search-input");
    if (searchInput && document.activeElement !== searchInput) searchInput.value = labAndroid.query;
    const listRoot = $("#and-sessions");
    if (!listRoot) return;
    listRoot.replaceChildren();
    const visible = androidSessionItems();
    const count = labAndroid.unread.size;
    const countEl = $("#and-catchup-count");
    if (countEl) countEl.textContent = count > 0 ? String(count) : "";
    const label = $("#and-section-label");
    if (label) label.textContent = labAndroid.query.trim() ? "Results" : labAndroid.projectFilter !== "all" ? `Recents · ${labAndroid.projectFilter}` : "Recents";
    if (!labAndroid.allSessions.length) {
      const empty = document.createElement("div");
      empty.className = "and-empty";
      empty.textContent = labBridge.ready ? "No sessions yet. Tap New Session to start one on the mock backend." : "Connecting to the mock backend…";
      listRoot.appendChild(empty);
      return;
    }
    if (!visible.length) {
      const empty = document.createElement("div");
      empty.className = "and-empty";
      empty.textContent = "No sessions match this view. Clear the search or pick All projects.";
      listRoot.appendChild(empty);
      return;
    }
    for (const session of visible) {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "and-session-row";
      row.dataset.action = "android-open-session";
      row.dataset.id = session.id;
      const tile = document.createElement("span");
      tile.className = "and-tile";
      tile.textContent = androidProjectName(session).charAt(0).toUpperCase();
      const title = document.createElement("span");
      title.className = "and-session-title";
      title.textContent = session.title || "Untitled session";
      row.append(tile, title);
      if (labAndroid.unread.has(session.id)) {
        const dot = document.createElement("span");
        dot.className = "and-unread-dot";
        row.appendChild(dot);
      }
      listRoot.appendChild(row);
    }
  }

  async function refreshAndroidSessions() {
    if (!labAndroid.booted) return;
    if (!labBridge.ready) {
      renderAndroidHome();
      return;
    }
    try {
      const payload = await bridgeJson("api/session");
      const list = payload && Array.isArray(payload.data) ? payload.data : [];
      labAndroid.allSessions = list;
      labAndroid.sessions = list;
      if (!labAndroid.unreadInitialized && list.length) {
        labAndroid.unreadInitialized = true;
        labAndroid.unread = new Set(list.slice(0, 2).map((session) => session.id));
      }
      renderAndroidHome();
    } catch (error) {
      renderAndroidHome();
    }
  }

  function updateAndroidAtoolHint() {
    const el = $("#android-atool-status");
    if (!el) return;
    const mode = labAndroid.effective === "acp" ? "ACP" : "Direct";
    const pct = Math.round((labAndroid.weeklyRemaining == null ? 0.712 : labAndroid.weeklyRemaining) * 100);
    el.textContent = `${mode} · weekly ${pct}% left${labAndroid.plan ? ` · task ${labAndroid.plan}` : ""}`;
  }

  async function refreshAndroidStatus() {
    if (!labBridge.ready) {
      updateAndroidAtoolHint();
      return;
    }
    try {
      const [mode, usage, task] = await Promise.all([
        bridgeRpc("mode").catch(() => null),
        bridgeRpc("usage").catch(() => null),
        bridgeRpc("taskMode", labAndroid.currentSession ? { sessionID: labAndroid.currentSession } : {}).catch(() => null),
      ]);
      if (mode && mode.transport) labAndroid.mode = mode.transport === "acp" ? "acp" : "direct";
      if (task) {
        labAndroid.effective = task.effective === "acp" ? "acp" : "direct";
        labAndroid.plan = task.plan || "";
      }
      if (usage && Array.isArray(usage.groups)) {
        const first = usage.groups[0] && Array.isArray(usage.groups[0].buckets) ? usage.groups[0].buckets.find((bucket) => !bucket.disabled) : null;
        if (first && typeof first.remaining === "number") labAndroid.weeklyRemaining = first.remaining;
      }
      updateAndroidAtoolHint();
      if (labAndroid.sheet === "settings") renderAndroidSheet();
    } catch {}
  }

  function resetAndroidAfterReset() {
    labAndroid.pollToken += 1;
    stopAndroidCallTimer();
    labAndroid.sessions = [];
    labAndroid.allSessions = [];
    labAndroid.unread = new Set();
    labAndroid.unreadInitialized = false;
    labAndroid.currentSession = null;
    labAndroid.currentTitle = "";
    labAndroid.currentSubtitle = "atool-workspace";
    labAndroid.messages = [];
    labAndroid.busy = false;
    labAndroid.draftPrompt = "";
    labAndroid.query = "";
    labAndroid.searchOpen = false;
    labAndroid.sheet = null;
    labAndroid.projectFilter = "all";
    labAndroid.attachment = null;
    labAndroid.mode = "direct";
    labAndroid.effective = "direct";
    labAndroid.plan = "";
    labAndroid.weeklyRemaining = 0.712;
    if (labAndroid.booted) {
      const input = $("#android-input");
      if (input) {
        input.value = "";
        input.style.height = "auto";
      }
      setAndroidView("home");
      renderAndroidHome();
      renderAndroidSheet();
      updateAndroidComposer();
    }
    setTimeout(() => {
      if (!labBridge.ready) return;
      refreshAndroidSessions();
      refreshAndroidStatus();
    }, 160);
  }

  function updateAndroidSessionHeader() {
    const title = $("#and-session-title");
    if (title) title.textContent = labAndroid.currentTitle || (labAndroid.currentSession ? "Session" : "New session");
    const sub = $("#and-session-sub");
    if (sub) sub.textContent = labAndroid.currentSubtitle || "atool-workspace";
    const menuBtn = $("#and-menu-btn");
    if (menuBtn) menuBtn.classList.toggle("has-unread", Boolean(labAndroid.busy));
  }

  function updateAndroidComposer() {
    const input = $("#android-input");
    const send = $("#android-send");
    const attachments = $("#and-attachments");
    if (input) {
      input.style.height = "auto";
      const h = Math.min(92, Math.max(22, input.scrollHeight || 22));
      input.style.height = `${h}px`;
    }
    const hasText = Boolean(input && input.value.trim());
    if (send) {
      send.classList.toggle("has-text", hasText);
      send.setAttribute("aria-label", hasText ? "Send message" : "Call this session");
      send.title = hasText ? "Send message" : "Call this session (visual mock)";
    }
    if (attachments) {
      attachments.replaceChildren();
      if (labAndroid.attachment) {
        attachments.hidden = false;
        const chip = document.createElement("span");
        chip.className = "and-attachment-chip";
        const name = document.createElement("span");
        name.textContent = labAndroid.attachment.name;
        const remove = document.createElement("button");
        remove.type = "button";
        remove.dataset.action = "android-attach-clear";
        remove.setAttribute("aria-label", "Remove attachment");
        remove.textContent = "×";
        chip.append(name, remove);
        attachments.appendChild(chip);
      } else {
        attachments.hidden = true;
      }
    }
  }

  function androidInlineMarkdown(text) {
    let html = esc(String(text || ""));
    html = html.replace(/`([^`\n]+)`/g, '<code class="and-inline-code">$1</code>');
    html = html.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    return html;
  }

  function renderAndroidMarkdown(container, text) {
    const source = String(text || "").replace(/\r\n/g, "\n");
    const lines = source.split("\n");
    let para = [];
    let code = null;
    const flushPara = () => {
      if (!para.length) return;
      const p = document.createElement("p");
      p.innerHTML = para.map((line) => androidInlineMarkdown(line)).join("<br>");
      container.appendChild(p);
      para = [];
    };
    const flushCode = () => {
      if (code === null) return;
      const wrap = document.createElement("div");
      wrap.className = "and-code";
      const pre = document.createElement("code");
      pre.textContent = code.join("\n");
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "and-code-copy";
      copy.dataset.action = "android-copy-code";
      copy.setAttribute("aria-label", "Copy code");
      copy.title = "Copy code";
      copy.innerHTML = andIcon("copy");
      wrap.append(pre, copy);
      container.appendChild(wrap);
      code = null;
    };
    for (const line of lines) {
      if (/^```/.test(line.trim())) {
        if (code === null) {
          flushPara();
          code = [];
        } else {
          flushCode();
        }
        continue;
      }
      if (code !== null) {
        code.push(line);
      } else if (!line.trim()) {
        flushPara();
      } else {
        para.push(line);
      }
    }
    flushPara();
    flushCode();
  }

  function androidMessageNode(item) {
    if (!item) return null;
    if (item.type === "user") {
      const bubble = document.createElement("div");
      bubble.className = "and-bubble";
      bubble.textContent = item.text || "";
      return bubble;
    }
    if (item.type === "assistant") {
      const wrap = document.createElement("div");
      wrap.className = "and-assistant";
      const content = Array.isArray(item.content) ? item.content : [];
      const reasoning = content.filter((part) => part && part.type === "reasoning").map((part) => part.text || "").filter(Boolean).join("\n\n");
      const text = content.filter((part) => part && part.type === "text").map((part) => part.text || "").join("\n\n");
      if (reasoning) {
        const details = document.createElement("details");
        details.className = "and-reason";
        const summary = document.createElement("summary");
        summary.textContent = "Reasoning";
        const body = document.createElement("p");
        body.textContent = reasoning;
        details.append(summary, body);
        wrap.appendChild(details);
      }
      renderAndroidMarkdown(wrap, text || "(no text)");
      const actions = document.createElement("div");
      actions.className = "and-msg-actions";
      const copy = document.createElement("button");
      copy.type = "button";
      copy.dataset.action = "android-copy-message";
      copy.dataset.copy = text || "";
      copy.setAttribute("aria-label", "Copy response");
      copy.title = "Copy response";
      copy.innerHTML = andIcon("copy");
      actions.appendChild(copy);
      wrap.appendChild(actions);
      return wrap;
    }
    return null;
  }

  function androidPendingNode() {
    const wrap = document.createElement("div");
    wrap.className = "and-assistant";
    const thinking = document.createElement("div");
    thinking.className = "and-thinking";
    thinking.innerHTML = "<i></i><i></i><i></i><span>Thinking</span>";
    wrap.appendChild(thinking);
    return wrap;
  }

  function scrollAndroidTranscript() {
    const el = $("#and-transcript");
    if (el) el.scrollTop = el.scrollHeight;
  }

  function renderAndroidTranscript(items, pending = false) {
    const root = $("#and-transcript-inner");
    if (!root) return;
    root.replaceChildren();
    const chronological = (Array.isArray(items) ? items.slice() : []).reverse();
    const visible = chronological.filter((item) => item && (item.type === "user" || item.type === "assistant"));
    if (visible.length) {
      const day = document.createElement("div");
      day.className = "and-day";
      const stamp = visible[visible.length - 1] && visible[visible.length - 1].time && visible[visible.length - 1].time.created ? new Date(visible[visible.length - 1].time.created) : new Date();
      let timeText = "";
      try {
        timeText = stamp.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      } catch {}
      day.textContent = `Today${timeText ? ` ${timeText}` : ""}`;
      root.appendChild(day);
      for (const item of visible) {
        const node = androidMessageNode(item);
        if (node) root.appendChild(node);
      }
    }
    if (pending) root.appendChild(androidPendingNode());
    scrollAndroidTranscript();
  }

  async function loadAndroidSessionMessages(id) {
    const payload = await bridgeJson(`api/session/${encodeURIComponent(id)}/message`);
    return payload && Array.isArray(payload.data) ? payload.data : [];
  }

  async function openAndroidSession(id) {
    const session = labAndroid.allSessions.find((item) => item.id === id);
    if (!session) return;
    labAndroid.pollToken += 1;
    labAndroid.sheet = null;
    labAndroid.busy = false;
    labAndroid.currentSession = id;
    labAndroid.currentTitle = session.title || "Session";
    labAndroid.currentSubtitle = androidProjectName(session);
    labAndroid.attachment = null;
    labAndroid.unread.delete(id);
    setAndroidView("session");
    updateAndroidSessionHeader();
    updateAndroidComposer();
    renderAndroidHome();
    renderAndroidSheet();
    const root = $("#and-transcript-inner");
    if (root) root.replaceChildren();
    try {
      const items = await loadAndroidSessionMessages(id);
      if (labAndroid.currentSession === id) renderAndroidTranscript(items);
    } catch (error) {
      showAndroidToast(`Couldn't load the session: ${error.message || error}`);
    }
    refreshAndroidStatus();
  }

  function newAndroidSession() {
    labAndroid.pollToken += 1;
    labAndroid.sheet = null;
    labAndroid.busy = false;
    labAndroid.currentSession = null;
    labAndroid.currentTitle = "New session";
    labAndroid.currentSubtitle = "atool-workspace";
    labAndroid.attachment = null;
    const input = $("#android-input");
    if (input) input.value = "";
    setAndroidView("session");
    updateAndroidSessionHeader();
    updateAndroidComposer();
    const root = $("#and-transcript-inner");
    if (root) root.replaceChildren();
    renderAndroidSheet();
    if (input) {
      try {
        input.focus({ preventScroll: true });
      } catch {}
    }
  }

  async function refreshAndroidCurrentSession() {
    if (!labAndroid.currentSession) {
      renderAndroidTranscript([]);
      return;
    }
    const id = labAndroid.currentSession;
    try {
      const items = await loadAndroidSessionMessages(id);
      if (labAndroid.currentSession === id) renderAndroidTranscript(items, labAndroid.busy);
    } catch (error) {
      showAndroidToast("Couldn't refresh the session.");
    }
  }

  async function sendAndroidPrompt(text) {
    const prompt = text.trim();
    if (!prompt) return;
    if (labAndroid.busy) {
      showAndroidToast("Wait for the current reply to finish, or start a new session.");
      return;
    }
    if (labAndroid.view !== "session") setAndroidView("session");
    labAndroid.busy = true;
    labAndroid.pollToken += 1;
    const token = labAndroid.pollToken;
    const root = $("#and-transcript-inner");
    let pendingNode = null;
    try {
      let sessionId = labAndroid.currentSession;
      if (!sessionId) {
        const session = await createCliSession(prompt.replace(/\s+/g, " ").slice(0, 58));
        sessionId = session.id;
        labAndroid.currentSession = sessionId;
        labAndroid.currentTitle = session.title || prompt.slice(0, 58);
        labAndroid.currentSubtitle = androidProjectName(session);
        updateAndroidSessionHeader();
        refreshAndroidSessions();
      }
      if (token !== labAndroid.pollToken) return;
      const bubble = document.createElement("div");
      bubble.className = "and-bubble";
      bubble.textContent = prompt;
      let day = root.querySelector(".and-day");
      if (!day) {
        day = document.createElement("div");
        day.className = "and-day";
        let timeText = "";
        try {
          timeText = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
        } catch {}
        day.textContent = `Today${timeText ? ` ${timeText}` : ""}`;
        root.appendChild(day);
      }
      root.appendChild(bubble);
      pendingNode = androidPendingNode();
      root.appendChild(pendingNode);
      scrollAndroidTranscript();
      updateAndroidSessionHeader();
      const files = labAndroid.attachment ? [{ name: labAndroid.attachment.name, type: labAndroid.attachment.type }] : [];
      labAndroid.attachment = null;
      updateAndroidComposer();
      const before = await bridgeJson(`api/session/${encodeURIComponent(sessionId)}/message`)
        .then((payload) => new Set((payload && payload.data ? payload.data : []).map((item) => item.id)))
        .catch(() => new Set());
      await bridgeJson(`api/session/${encodeURIComponent(sessionId)}/prompt`, {
        method: "POST",
        body: { text: prompt, delivery: "steer", files },
      });
      let reply = null;
      const started = Date.now();
      while (Date.now() - started < 15000) {
        await new Promise((resolve) => setTimeout(resolve, 220));
        if (token !== labAndroid.pollToken) return;
        const payload = await bridgeJson(`api/session/${encodeURIComponent(sessionId)}/message`).catch(() => null);
        const items = payload && Array.isArray(payload.data) ? payload.data : [];
        const found = items.find((item) => item.type === "assistant" && !before.has(item.id));
        if (found) {
          reply = found;
          break;
        }
      }
      if (token !== labAndroid.pollToken) return;
      if (pendingNode && pendingNode.isConnected) pendingNode.remove();
      pendingNode = null;
      if (!reply) {
        showAndroidToast("The mock backend didn't reply in time. Try Reset demo.");
      } else {
        const node = androidMessageNode(reply);
        if (node) root.appendChild(node);
        scrollAndroidTranscript();
      }
      await refreshAndroidSessions();
      await refreshAndroidStatus();
    } catch (error) {
      if (token === labAndroid.pollToken) {
        if (pendingNode && pendingNode.isConnected) pendingNode.remove();
        showAndroidToast(`Prompt failed: ${error && error.message ? error.message : String(error)}`);
      }
    } finally {
      if (token === labAndroid.pollToken) {
        labAndroid.busy = false;
        updateAndroidSessionHeader();
      }
    }
  }

  function submitAndroidComposer() {
    const input = $("#android-input");
    if (!input) return;
    const value = input.value;
    if (!value.trim()) {
      if (labAndroid.currentSession) androidStartCall(labAndroid.currentSession);
      else showAndroidToast("Type a message first — then you can call the session.");
      return;
    }
    input.value = "";
    updateAndroidComposer();
    sendAndroidPrompt(value);
  }

  function stopAndroidCallTimer() {
    if (labAndroid.sheetTimer) {
      clearInterval(labAndroid.sheetTimer);
      labAndroid.sheetTimer = null;
    }
  }

  function updateAndroidCallTimer() {
    const el = $("#and-call-timer");
    if (!el) return;
    const secs = labAndroid.callSeconds;
    const m = Math.floor(secs / 60);
    const s = String(secs % 60).padStart(2, "0");
    el.textContent = `${m}:${s}`;
  }

  function androidStartCall(sessionId) {
    const session = labAndroid.allSessions.find((item) => item.id === sessionId);
    const title = session ? session.title : labAndroid.currentTitle || "Session";
    stopAndroidCallTimer();
    labAndroid.callSession = sessionId || null;
    labAndroid.callTitle = title;
    labAndroid.callSeconds = 0;
    labAndroid.callActive = true;
    labAndroid.sheet = "call";
    labAndroid.sheetTimer = setInterval(() => {
      labAndroid.callSeconds += 1;
      updateAndroidCallTimer();
    }, 1000);
    renderAndroidSheet();
  }

  function closeAndroidSheet() {
    if (labAndroid.sheet === "call") stopAndroidCallTimer();
    labAndroid.sheet = null;
    renderAndroidSheet();
  }

  function androidSheetList(rows) {
    return `<div class="and-sheet-list">${rows.join("")}</div>`;
  }

  function renderAndroidSheet() {
    const host = $("#and-sheet-host");
    if (!host) return;
    host.replaceChildren();
    const sheet = labAndroid.sheet;
    if (!sheet) return;
    const backdrop = document.createElement("div");
    backdrop.className = "and-sheet-backdrop";
    backdrop.dataset.action = "android-close-sheet";
    const panel = document.createElement("div");
    panel.dataset.action = "preserve";
    panel.className = "and-sheet";
    let html = "";
    if (sheet === "menu") {
      html =
        `<div class="and-grabber"></div><h3>Options</h3>` +
        androidSheetList([
          `<button type="button" class="and-sheet-row" data-action="android-new-session">${andIcon("pencil")}<span class="and-row-title">New Session</span></button>`,
          `<button type="button" class="and-sheet-row" data-action="android-refresh-sessions">${andIcon("refresh")}<span class="and-row-title">Refresh sessions</span></button>`,
          `<button type="button" class="and-sheet-row" data-action="android-settings">${andIcon("gear")}<span class="and-row-title">Settings</span></button>`,
        ]);
    } else if (sheet === "settings") {
      html =
        `<div class="and-grabber"></div><h3>Settings</h3>` +
        `<div class="and-settings-row"><span>Appearance</span><div class="and-seg">` +
        `<button type="button" class="${labAndroid.theme === "dark" ? "active" : ""}" data-action="android-theme" data-theme="dark">Dark</button>` +
        `<button type="button" class="${labAndroid.theme === "light" ? "active" : ""}" data-action="android-theme" data-theme="light">Light</button>` +
        `</div></div>` +
        `<div class="and-settings-row"><span>Paired server</span><b>Demo Server · demo tunnel</b></div>` +
        `<div class="and-settings-row"><span>ATool on mock backend</span><b id="android-atool-status"></b></div>` +
        `<div class="and-sheet-note">Recreation of the official OpenCode Android app UI (Kotlin + Jetpack Compose, Material 3) from anomalyco/opencode-mobile. The native APK is not bundled; all data comes from the in-browser mock backend.</div>` +
        `<div class="and-sheet-actions"><button type="button" class="and-btn primary" data-action="android-close-sheet">Done</button></div>`;
    } else if (sheet === "server") {
      const projects = [
        ["all", "All projects"],
        ["atool-workspace", "atool-workspace"],
        ["voxel-sandbox", "voxel-sandbox"],
      ];
      html =
        `<div class="and-grabber"></div><h3>Paired server</h3>` +
        `<p>Demo Server · <code class="and-inline-code">opencode pair --remote</code> · demo tunnel (simulated)</p>` +
        `<div class="and-sheet-list">` +
        projects
          .map(
            ([id, label]) =>
              `<button type="button" class="and-sheet-row" data-action="android-filter-project" data-project="${id}">${andIcon("layers")}<span class="and-row-title">${label}</span>${labAndroid.projectFilter === id ? `<span class="and-check">${andIcon("check")}</span>` : ""}</button>`
          )
          .join("") +
        `</div>` +
        `<div class="and-sheet-actions"><button type="button" class="and-btn primary" data-action="android-close-sheet">Done</button></div>`;
    } else if (sheet === "catchup") {
      const unreadSessions = labAndroid.allSessions.filter((session) => labAndroid.unread.has(session.id));
      html =
        `<div class="and-grabber"></div><h3>Catch Up</h3>` +
        (unreadSessions.length
          ? `<p>${unreadSessions.length} session${unreadSessions.length === 1 ? "" : "s"} with new activity since you last looked.</p>` +
            androidSheetList(
              unreadSessions.map(
                (session) =>
                  `<button type="button" class="and-sheet-row" data-action="android-catchup-open" data-id="${esc(session.id)}"><span class="and-tile">${esc(androidProjectName(session).charAt(0).toUpperCase())}</span><span class="and-row-title">${esc(session.title || "Untitled session")}</span><span class="and-unread-dot"></span></button>`
              )
            )
          : `<p>You're all caught up. No unread sessions on this mock server.</p>`) +
        `<div class="and-sheet-actions">` +
        (unreadSessions.length ? `<button type="button" class="and-btn" data-action="android-catchup-clear">Mark all caught up</button>` : "") +
        `<button type="button" class="and-btn primary" data-action="android-close-sheet">Close</button></div>`;
    } else if (sheet === "session-menu") {
      html =
        `<div class="and-grabber"></div><h3>${esc(labAndroid.currentTitle || "Session")}</h3>` +
        androidSheetList([
          `<button type="button" class="and-sheet-row" data-action="android-refresh-session">${andIcon("refresh")}<span class="and-row-title">Refresh session</span></button>`,
          `<button type="button" class="and-sheet-row" data-action="android-new-session">${andIcon("pencil")}<span class="and-row-title">New Session</span></button>`,
          `<button type="button" class="and-sheet-row" data-action="android-back-home">${andIcon("menu")}<span class="and-row-title">Back to sessions</span></button>`,
        ]);
    } else if (sheet === "call-picker") {
      const recent = labAndroid.allSessions.slice(0, 6);
      html =
        `<div class="and-grabber"></div><h3>Call a session</h3>` +
        `<p>Pick a session to open the voice-call screen (visual recreation; no audio is captured or sent).</p>` +
        (recent.length
          ? androidSheetList(
              recent.map(
                (session) =>
                  `<button type="button" class="and-sheet-row" data-action="android-call-start" data-id="${esc(session.id)}">${andIcon("phone")}<span class="and-row-title">${esc(session.title || "Untitled session")}</span></button>`
              )
            )
          : `<p>No sessions to call yet. Start one from the App, CLI or New Session.</p>`) +
        `<div class="and-sheet-actions"><button type="button" class="and-btn primary" data-action="android-close-sheet">Close</button></div>`;
    } else if (sheet === "call") {
      panel.classList.add("and-call-sheet");
      panel.dataset.active = labAndroid.callActive ? "true" : "false";
      const seconds = labAndroid.callSeconds;
      const timer = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      html =
        `<div class="and-grabber"></div>` +
        `<div class="and-call-head"><div><div class="and-call-kicker">Talking in</div><div class="and-call-title">${esc(labAndroid.callTitle || "Session")}</div></div><div class="and-call-timer" id="and-call-timer">${timer}</div></div>` +
        `<div class="and-orb" aria-hidden="true"></div>` +
        `<div class="and-call-status">${labAndroid.callActive ? "Simulated call · no audio is captured" : "Call paused"}</div>` +
        `<div class="and-call-lines"><span>You</span><p>Can you check the Antigravity quota and summarize what changed in this session?</p><span>OpenCode</span><p>This is a visual recreation of the Android call screen. Voice audio and the native call engine are not available in the browser demo — use the text composer for a simulated reply.</p></div>` +
        `<div class="and-sheet-actions">` +
        `<button type="button" class="and-btn subtle" data-action="android-call-toggle">${labAndroid.callActive ? `${andIcon("pause")} Pause` : `${andIcon("play")} Resume`}</button>` +
        `</div>` +
        `<button type="button" class="and-call-end" data-action="android-call-end" aria-label="End call" title="End call">${andIcon("phone")}</button>`;
    }
    panel.innerHTML = html;
    backdrop.appendChild(panel);
    host.appendChild(backdrop);
    if (sheet === "settings") updateAndroidAtoolHint();
  }

  function setLabClient(client) {
    const next = normalizeLabClient(client);
    if (next !== "remote" && labAndroid.sheet) {
      if (labAndroid.sheet === "call") stopAndroidCallTimer();
      labAndroid.sheet = null;
      if (labAndroid.booted) renderAndroidSheet();
    }
    state.labClient = next;
    state.startMenuOpen = false;
    if (next === "cli") {
      ensureBridge();
      initCliUi();
      syncLabVisibility();
      updateFullscreenUi();
      refreshCliStatus(false);
      refreshCliSessions();
      focusCliInput();
    } else if (next === "remote") {
      ensureBridge();
      initAndroidUi();
      syncLabVisibility();
      updateFullscreenUi();
      refreshAndroidSessions();
      refreshAndroidStatus();
    } else {
      syncLabVisibility();
      updateFullscreenUi();
      maybeStartRealUi();
    }
  }

  function refreshCliBackendUiOnly() {
    updateCliBackendUi();
  }

  function loadPersisted() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (!saved || typeof saved !== "object") return;
      if (saved.prefs && typeof saved.prefs === "object") {
        const p = { ...DEFAULT_PREFS };
        if (typeof saved.prefs.showTitlebar === "boolean") p.showTitlebar = saved.prefs.showTitlebar;
        if (["both", "mode", "quota"].includes(saved.prefs.titlebarContent)) p.titlebarContent = saved.prefs.titlebarContent;
        if (["above", "inside", "hidden"].includes(saved.prefs.composerPlacement)) p.composerPlacement = saved.prefs.composerPlacement;
        if (["full", "compact", "quota", "icon"].includes(saved.prefs.pillContent)) p.pillContent = saved.prefs.pillContent;
        if (typeof saved.prefs.showHomeCard === "boolean") p.showHomeCard = saved.prefs.showHomeCard;
        if (["weekly", "fiveHour", "lowest"].includes(saved.prefs.quotaMetric)) p.quotaMetric = saved.prefs.quotaMetric;
        if (["one", "whole"].includes(saved.prefs.quotaPrecision)) p.quotaPrecision = saved.prefs.quotaPrecision;
        if (typeof saved.prefs.showDisabledBuckets === "boolean") p.showDisabledBuckets = saved.prefs.showDisabledBuckets;
        if (typeof saved.prefs.autoRefresh === "boolean") p.autoRefresh = saved.prefs.autoRefresh;
        if ([15, 30, 60, 120, 300].includes(Number(saved.prefs.refreshIntervalSec))) p.refreshIntervalSec = Number(saved.prefs.refreshIntervalSec);
        if (["comfortable", "compact"].includes(saved.prefs.density)) p.density = saved.prefs.density;
        if (typeof saved.prefs.showPanelSession === "boolean") p.showPanelSession = saved.prefs.showPanelSession;
        if (typeof saved.prefs.showPanelProvider === "boolean") p.showPanelProvider = saved.prefs.showPanelProvider;
        if (typeof saved.prefs.showPanelUpdates === "boolean") p.showPanelUpdates = saved.prefs.showPanelUpdates;
        state.prefs = p;
      }
      if (saved.theme === "light" || saved.theme === "dark") state.theme = saved.theme;
      if (saved.tour && saved.tour.completed) state.tour.completed = true;
      if (saved.install && typeof saved.install === "object") {
        const i = saved.install;
        if (["windows", "linux", "macos"].includes(i.os)) state.install.os = i.os;
        if (["online", "git", "archive"].includes(i.method)) state.install.method = i.method;
        if (["current", "acp", "direct"].includes(i.transport)) state.install.transport = i.transport;
        if (typeof i.configDir === "string") state.install.configDir = i.configDir.slice(0, 160);
        if (i.checklist && typeof i.checklist === "object") {
          for (const key of Object.keys(state.install.checklist)) state.install.checklist[key] = i.checklist[key] === true;
        }
      }
    } catch {}
  }

  function savePersisted() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          prefs: state.prefs,
          theme: state.theme,
          tour: { completed: state.tour.completed === true },
          install: {
            os: state.install.os,
            method: state.install.method,
            transport: state.install.transport,
            configDir: state.install.configDir,
            checklist: state.install.checklist,
          },
        })
      );
    } catch {}
  }

  // ---------- Quota helpers ----------
  function allBuckets() {
    const out = [];
    for (const group of QUOTA_GROUPS) {
      for (const bucket of group.buckets) out.push({ ...bucket, groupName: group.name });
    }
    return out;
  }
  function enabledBuckets() {
    return allBuckets().filter((b) => b.disabled !== true);
  }
  function primaryQuota() {
    const enabled = enabledBuckets();
    if (enabled.length === 0) return null;
    const metric = state.prefs.quotaMetric;
    if (metric === "fiveHour") return enabled.find((b) => b.window === "5h") || enabled.find((b) => b.window === "weekly") || enabled[0];
    if (metric === "lowest") return enabled.reduce((min, b) => (!min || b.remaining < min.remaining ? b : min), null);
    return enabled.find((b) => b.window === "weekly") || enabled[0];
  }
  function fmtPct(value, precision = state.prefs.quotaPrecision) {
    return precision === "whole" ? `${Math.round(value * 100)}%` : `${(value * 100).toFixed(1)}%`;
  }
  function pillPct() {
    const p = primaryQuota();
    return p ? `${Math.round(p.remaining * 100)}%` : "";
  }
  function summaryQuotaText() {
    const p = primaryQuota();
    if (!p) return "No quota data";
    return `${fmtPct(p.remaining)} ${p.window === "weekly" ? "weekly" : "5-hour"} left`;
  }
  function quotaClass(remaining) {
    if (remaining <= 0.2) return "danger";
    if (remaining <= 0.5) return "warn";
    return "";
  }
  function quotaRowHtml(bucket, compact) {
    const rightClass = quotaClass(bucket.remaining);
    const left = fmtPct(bucket.remaining);
    const right = fmtPct(1 - bucket.remaining);
    const reset = bucket.reset ? ` · resets ${bucket.reset}` : "";
    return (
      `<div class="quota-group">` +
      `<div class="quota-row"><span class="left">${esc(bucket.label)}</span><span class="right ${rightClass}">${left} left · ${right} used${compact ? "" : reset}</span></div>` +
      `<div class="meter"><i class="${rightClass}" style="width:${clamp(bucket.remaining * 100, 0, 100)}%"></i></div>` +
      `</div>`
    );
  }
  function quotaGroupsHtml(compact) {
    let html = "";
    for (const group of QUOTA_GROUPS) {
      const enabled = group.buckets.filter((b) => b.disabled !== true);
      if (enabled.length === 0) continue;
      html += `<div class="quota-group"><div class="quota-group-name">${esc(group.name)}</div>`;
      for (const bucket of enabled) html += quotaRowHtml({ ...bucket, groupName: group.name }, compact);
      html += `</div>`;
    }
    if (state.prefs.showDisabledBuckets) {
      const disabled = allBuckets().filter((b) => b.disabled === true);
      if (disabled.length > 0) {
        html += `<p class="panel-hint" style="margin-top:6px">Quota buckets disabled on this plan: ${disabled.map((b) => `${esc(b.groupName)} (${esc(b.label)})`).join(", ")}.</p>`;
      }
    }
    return html;
  }

  // ---------- Task / mode helpers ----------
  function activePlan() {
    return state.task.plan && state.task.plan !== "off" ? state.task.plan : "";
  }
  function effectiveMode() {
    const plan = activePlan();
    if (!plan) return state.mode;
    if (plan.startsWith("acp")) return "acp";
    if (plan.startsWith("direct")) return "direct";
    return state.mode;
  }
  function taskStatusLine() {
    const plan = activePlan();
    const pending = state.task.pending && state.task.pending !== "off" ? state.task.pending : "";
    return `This session: ${plan ? `${PLAN_LABELS[plan]} (effective ${MODE_LABELS[effectiveMode()]})` : "no override"} \u00b7 Next task: ${pending ? PLAN_LABELS[pending] : "none"}`;
  }
  function setMode(mode, quiet) {
    if (!["direct", "acp"].includes(mode)) return;
    state.mode = mode;
    if (!quiet) {
      toast(
        "success",
        "ATool mode",
        mode === "direct"
          ? "Switched to Direct — OpenCode keeps its tools, MCP and context."
          : "Switched to ACP — agy acp runs its own agent loop and tools."
      );
    }
  }
  function handleTitlebarPill() {
    const plan = activePlan();
    if (plan) {
      const flipped = FLIP_PLANS[plan] || plan;
      state.task.plan = flipped;
      toast("success", "ATool task plan", `Task plan flipped to ${PLAN_LABELS[flipped]} (effective ${MODE_LABELS[effectiveMode()]}).`);
    } else {
      const next = state.mode === "direct" ? "acp" : "direct";
      setMode(next, true);
      toast("success", "ATool mode", next === "direct" ? "Switched to Direct — OpenCode keeps its tools, MCP and context." : "Switched to ACP — agy acp runs its own agent loop and tools.");
    }
    renderAll();
  }
  function applyTaskPlan(plan, target) {
    const key = TASK_PLAN_KEYS.includes(plan) ? plan : "off";
    if (target === "next") {
      state.task.pending = key === "off" ? "" : key;
      toast("success", "ATool task plan", key === "off" ? "Pending next-task plan cleared." : `The next task will start with ${PLAN_LABELS[key]}.`);
    } else {
      state.task.plan = key === "off" ? "" : key;
      toast(
        "success",
        "ATool task plan",
        key === "off" ? `Task override cleared. Global mode is ${MODE_LABELS[state.mode]}.` : `Task plan set to ${PLAN_LABELS[key]} (effective ${MODE_LABELS[effectiveMode()]}).`
      );
    }
    renderAll();
  }

  // ---------- Toasts ----------
  function toast(kind, title, message) {
    const stack = $("#toast-stack");
    if (!stack) return;
    const el = document.createElement("div");
    el.className = `toast ${kind || "info"}`;
    el.innerHTML = `<strong>${esc(title)}</strong>${esc(message)}`;
    stack.appendChild(el);
    while (stack.children.length > 4) stack.removeChild(stack.firstElementChild);
    setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 3600);
  }

  // ---------- Theme / hero ----------
  function applyTheme() {
    document.documentElement.dataset.theme = state.theme === "light" ? "light" : "dark";
    const btn = $("#theme-toggle");
    if (btn) {
      btn.textContent = state.theme === "light" ? "☾" : "☀";
      btn.title = state.theme === "light" ? "Switch to dark theme" : "Switch to light theme";
      btn.setAttribute("aria-label", btn.title);
    }
  }
  function toggleTheme() {
    state.theme = state.theme === "light" ? "dark" : "light";
    applyTheme();
    savePersisted();
  }
  function renderHero() {
    const modes = Object.keys(HERO_MODES);
    const current = HERO_MODES[state.heroMode] || HERO_MODES.acp;
    const tabs = $("#hero-mode-tabs");
    if (tabs) {
      tabs.innerHTML = modes
        .map((key) => `<button type="button" role="tab" aria-selected="${state.heroMode === key}" class="mode-tab ${state.heroMode === key ? "active" : ""}" data-action="hero-mode" data-mode="${key}">${esc(HERO_MODES[key].name)}</button>`)
        .join("");
    }
    const detail = $("#hero-mode-detail");
    if (detail) {
      detail.innerHTML =
        `<div class="badge-row"><span class="badge ${current.badge[1]}">${esc(current.badge[0])}</span></div>` +
        `<h3>${esc(current.name)}</h3><p>${esc(current.text)}</p>` +
        `<a href="${current.link}">Read the details →</a>`;
    }
  }

  // ---------- Playground rendering ----------
  function modeButtonsHtml() {
    return (
      `<button type="button" class="mode-btn ${state.mode === "direct" ? "active" : ""}" data-action="mode-set" data-mode="direct">Direct</button>` +
      `<button type="button" class="mode-btn ${state.mode === "acp" ? "active" : ""}" data-action="mode-set" data-mode="acp">ACP</button>`
    );
  }
  function composerControlHtml() {
    const mode = MODE_LABELS[effectiveMode()];
    const task = activePlan();
    const pct = pillPct();
    const content = state.prefs.pillContent;
    let label = "";
    if (content === "quota") label = pct || "Quota";
    else if (content === "compact") label = `${mode}${task ? " task" : ""}`;
    else if (content === "full") label = `${mode}${pct ? ` · ${pct}` : ""}${task ? " · task" : ""}`;
    const help = `ATool · ${mode}${task ? " task" : ""}${pct ? ` · ${pct} left` : ""} — click for limits, session usage and mode`;
    return (
      `<button type="button" id="composer-control-btn" class="composer-control ${content === "icon" ? "icon-only" : ""}" data-action="toggle-popover" aria-haspopup="dialog" aria-expanded="${state.popoverOpen}" title="${esc(help)}">` +
      `<span class="cc-icon">A</span>${label ? `<span>${esc(label)}</span>` : ""}</button>`
    );
  }
  function renderTitlebar() {
    const pill = $("#titlebar-pill");
    if (!pill) return;
    const prefs = state.prefs;
    pill.classList.toggle("hidden", !prefs.showTitlebar);
    if (!prefs.showTitlebar) return;
    const mode = MODE_LABELS[effectiveMode()];
    const task = activePlan();
    const pct = pillPct();
    let label;
    if (prefs.titlebarContent === "quota") label = pct || "—";
    else if (prefs.titlebarContent === "mode") label = `${mode}${task ? " task" : ""}`;
    else label = `${mode}${task ? " task" : ""}${pct ? ` · ${pct}` : ""}`;
    const primary = primaryQuota();
    const tip = primary
      ? `ATool · ${mode}${task ? " task" : ""} — ${summaryQuotaText()} · ${fmtPct(1 - primary.remaining)} used · resets ${primary.reset || "soon"} (click to ${task ? "flip the task plan" : "toggle mode"})`
      : `ATool · ${mode} — click to toggle mode`;
    pill.classList.toggle("task", Boolean(task));
    pill.title = tip;
    pill.innerHTML = `<span class="pill-mark">A</span><span>${esc(label)}</span>`;
  }
  function renderTabs() {
    $$(".win-tab").forEach((tab) => {
      const active = tab.dataset.tab === state.tab;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
    const sessionView = $("#session-view");
    const homeView = $("#home-view");
    if (sessionView) sessionView.classList.toggle("hidden", state.tab !== "session");
    if (homeView) homeView.classList.toggle("hidden", state.tab !== "home");
  }
  function formatTokens(n) {
    if (n >= 1000000) return `${(n / 1000000).toFixed(2)}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(n);
  }
  function contextPct() {
    return (state.session.contextTokens / CONTEXT_WINDOW) * 100;
  }
  function sessionCostLine() {
    const s = state.session;
    return `$${s.cost.toFixed(3)} cumulative · latest $${s.lastCost.toFixed(3)} · ${s.turns} turn${s.turns === 1 ? "" : "s"}`;
  }
  function renderComposer() {
    const placement = state.prefs.composerPlacement;
    const above = $("#composer-above");
    const slot = $("#composer-slot");
    const control = placement === "hidden" ? "" : composerControlHtml();
    if (above) above.innerHTML = placement === "above" ? control : "";
    if (slot) slot.innerHTML = placement === "inside" ? control : "";
    const zone = $("#composer-zone");
    if (zone) zone.classList.toggle("above-mode", placement === "above");
    const title = $("#session-title");
    if (title) title.textContent = state.session.title;
    const meta = $("#session-meta");
    if (meta) {
      const plan = activePlan();
      meta.textContent = `ATool demo · ${MODE_LABELS[effectiveMode()]}${plan ? ` · ${PLAN_LABELS[plan]}` : ""} · ${summaryQuotaText()}`;
    }
    const context = $("#context-pill");
    if (context) {
      context.textContent = `Context ${formatTokens(state.session.contextTokens)}`;
      context.title = `${formatTokens(state.session.contextTokens)} / 1.0M tokens · ${contextPct().toFixed(2)}% used (simulated)`;
    }
  }
  function popoverHtml() {
    const task = activePlan();
    const pending = state.task.pending && state.task.pending !== "off" ? state.task.pending : "";
    let html =
      `<div class="popover-head"><span class="mark">A</span><span class="popover-title">ATool</span><span class="badge ${effectiveMode() === "acp" ? "warning" : "accent"}">${MODE_LABELS[effectiveMode()]}</span><span class="popover-meta">Updated ${esc(state.lastUpdated)}</span></div>` +
      `<div class="popover-section"><div class="mode-row">${modeButtonsHtml()}`;
    if (task) html += `<span class="badge warning" style="margin-left:4px">Task override: ${esc(PLAN_LABELS[task])}</span>`;
    html += `</div>`;
    if (task) {
      html += `<div class="mode-row" style="margin-top:7px"><span class="panel-hint" style="flex:1">Effective mode: ${MODE_LABELS[effectiveMode()]}</span><button type="button" class="p-btn" data-action="task-flip">Flip task plan</button><button type="button" class="p-btn ghost" data-action="task-clear">Clear override</button></div>`;
    }
    if (pending) html += `<p class="panel-hint" style="margin-top:6px">Next task plan: ${esc(PLAN_LABELS[pending])} (applies when the next task starts).</p>`;
    html += `</div><div class="popover-section"><div class="popover-label">Limits &amp; quota</div>${quotaGroupsHtml(true)}</div>`;
    html +=
      `<div class="popover-footer">` +
      `<button type="button" class="p-btn" data-action="refresh-demo">Refresh</button>` +
      `<button type="button" class="p-btn primary" data-action="open-panel">Open panel</button>` +
      `<button type="button" class="p-btn ghost" data-action="open-settings">Settings</button>` +
      `</div>`;
    return html;
  }
  function renderPopover() {
    const pop = $("#quota-popover");
    if (!pop) return;
    if (!state.popoverOpen || state.prefs.composerPlacement === "hidden" || state.tab !== "session") {
      pop.hidden = true;
      return;
    }
    pop.hidden = false;
    pop.innerHTML = popoverHtml();
    const anchor = $("#composer-control-btn");
    const host = $("#demo-main");
    if (!anchor || !host) {
      pop.hidden = true;
      return;
    }
    // The popover lives directly under .demo-main (position: relative) so it can
    // float over the chat above the composer instead of being clipped by the
    // composer zone or the window's overflow: hidden.
    const ar = anchor.getBoundingClientRect();
    const hr = host.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    const popW = pr.width || 360;
    const popH = pr.height || 360;
    let left = ar.left - hr.left + ar.width / 2 - popW / 2;
    left = clamp(left, 8, Math.max(8, hr.width - popW - 8));
    let top = ar.top - hr.top - popH - 10;
    if (top < 8) top = Math.min(8, Math.max(8, hr.height - popH - 8));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }
  function renderChat() {
    const chat = $("#chat");
    if (!chat) return;
    let html = "";
    for (const message of state.session.messages) {
      if (message.role === "user") {
        html += `<div class="msg user">${esc(message.text)}</div>`;
      } else if (message.role === "notice") {
        html += `<div class="notice ${message.kind === "imported" ? "imported" : ""}">${esc(message.text)}</div>`;
      } else {
        html += `<div class="msg assistant">${esc(message.text)}${message.meta ? `<div class="msg-meta">${esc(message.meta)}</div>` : ""}</div>`;
      }
    }
    chat.innerHTML = html;
    chat.scrollTop = chat.scrollHeight;
  }
  function renderHome() {
    const root = $("#home-view");
    if (!root) return;
    const p = state.prefs;
    if (!p.showHomeCard) {
      root.innerHTML =
        `<div class="home-hero"><span class="panel-logo">A</span><div><h2>Home</h2><p>OpenCode draft view (simulation)</p></div></div>` +
        `<div class="home-card"><h3>Home welcome card is hidden</h3><p class="panel-hint">Turn it back on in Settings → ATool → Home welcome card.</p><div class="panel-actions"><button type="button" class="p-btn primary" data-action="open-settings">Open settings</button></div></div>`;
      return;
    }
    const groupsHtml = QUOTA_GROUPS.map((group) => {
      const buckets = group.buckets.filter((b) => b.disabled !== true);
      if (buckets.length === 0) return "";
      const primary = buckets[0];
      return (
        `<div class="quota-mini"><div class="name">${esc(group.name)}</div><div class="val">${fmtPct(primary.remaining)} left</div><div class="sub">${esc(primary.label)} · resets ${esc(primary.reset || "—")}</div><div class="meter" style="margin-top:6px;margin-bottom:0"><i class="${quotaClass(primary.remaining)}" style="width:${clamp(primary.remaining * 100, 0, 100)}%"></i></div></div>`
      );
    }).join("");
    root.innerHTML =
      `<div class="home-hero"><span class="panel-logo">A</span><div><h2>Home</h2><p>OpenCode home draft view (simulation)</p></div></div>` +
      `<div class="home-card">` +
      `<div class="row between"><h3>ATool <span class="badge accent">v${esc(state.updates.installed)}</span> <span class="badge success">Ready</span></h3><button type="button" class="p-btn" data-action="refresh-demo">Refresh</button></div>` +
      `<div class="row"><span class="badge ${effectiveMode() === "acp" ? "warning" : "accent"}">${MODE_LABELS[effectiveMode()]}</span><span class="panel-hint">${esc(summaryQuotaText())} · last turn $${state.session.lastCost.toFixed(3)}</span></div>` +
      `<div class="quota-mini-grid">${groupsHtml}</div>` +
      `<div class="mode-row">${modeButtonsHtml()}</div>` +
      `<div class="panel-actions"><button type="button" class="p-btn" data-action="reload-models">Reload models</button><button type="button" class="p-btn" data-action="open-settings">Settings</button><a class="p-btn" href="#guide">Docs</a></div>` +
      `</div>`;
  }
  function badge(text, kind = "") {
    return `<span class="badge ${kind}">${esc(text)}</span>`;
  }
  function panelCardHtml(id, title, sub, right, body) {
    return `<section class="panel-card" id="${id}"><div class="panel-card-head"><div><h4 class="panel-title">${esc(title)}</h4><p class="panel-sub">${esc(sub)}</p></div>${right || ""}</div>${body}</section>`;
  }
  function renderPanel() {
    const root = $("#panel-mount");
    if (!root) return;
    const p = state.prefs;
    const effective = effectiveMode();
    const task = activePlan();
    const pending = state.task.pending && state.task.pending !== "off" ? state.task.pending : "";
    const primary = primaryQuota();
    const sync = state.sync;
    const updates = state.updates;
    let html = `<div class="panel-head"><span class="panel-logo">A</span><div style="min-width:0"><h3>ATool <span class="badge accent">v${esc(updates.installed)}</span><span class="badge success">Ready</span></h3><span class="sub">Google Antigravity, inside OpenCode</span></div><span class="spacer"></span><button type="button" class="p-btn" data-action="refresh-demo">Refresh</button></div><div class="panel-cards stack">`;

    // Execution mode
    let modeBody =
      `<div class="mode-row">${modeButtonsHtml()}</div>` +
      `<p class="panel-hint">Direct (OpenCode harness) · ACP (agy acp fallback).</p>`;
    if (task) {
      modeBody +=
        `<div class="row wrap-row"><span class="badge warning">Task override: ${esc(PLAN_LABELS[task])}</span><span class="panel-hint">Effective mode: ${MODE_LABELS[effective]}</span></div>` +
        `<div class="panel-actions"><button type="button" class="p-btn" data-action="task-flip">Flip task plan</button><button type="button" class="p-btn ghost" data-action="task-clear">Clear override</button></div>`;
    }
    if (pending) modeBody += `<p class="panel-hint">Next task plan: ${esc(PLAN_LABELS[pending])} (applies when the next task starts).</p>`;
    html += panelCardHtml("panel-mode", "Execution mode", "Switch between Direct (OpenCode harness) and ACP (agy acp fallback).", badge(MODE_LABELS[effective], effective === "acp" ? "warning" : "accent"), modeBody);

    // Task plan
    const target = state.task.target === "next" ? "next" : "session";
    const selectedPlan = target === "next" ? pending || "off" : task || "off";
    let taskBody =
      `<div class="row between wrap-row"><span class="panel-hint">Apply to</span><div class="segmented">` +
      `<button type="button" class="seg-btn ${target === "session" ? "active" : ""}" data-action="task-target" data-target="session">This session</button>` +
      `<button type="button" class="seg-btn ${target === "next" ? "active" : ""}" data-action="task-target" data-target="next">Next task</button>` +
      `</div></div>` +
      `<div class="task-grid">` +
      TASK_PLAN_KEYS.map((plan) => `<button type="button" class="task-btn ${selectedPlan === plan ? "active" : ""}" data-action="task-plan" data-plan="${plan}">${esc(PLAN_LABELS[plan])}</button>`).join("") +
      `</div>` +
      `<p class="task-status">${esc(taskStatusLine())}</p>` +
      `<p class="panel-hint">Handoff and alternating plans advance after a successful simulated turn. Pending “Next task” plans apply when you press <strong>+ New task</strong> above the chat.</p>`;
    const taskBadge = task ? badge(PLAN_LABELS[task], "warning") : pending ? badge(PLAN_LABELS[pending], "accent") : badge("No override");
    html += panelCardHtml("panel-task", "Task plan", "Assign a transport plan to this session or to the next new task.", taskBadge, taskBody);

    // Antigravity sessions
    const scope = sync.scope || "off";
    const watcher = scope !== "off";
    const scopeLabel = { off: "Off", cli: "CLI", app: "App/IDE", all: "CLI + App/IDE" }[scope];
    const storeLabel = { off: "Off", cli: "CLI", app: "App/IDE", all: "CLI + App/IDE" }[scope];
    let sessionsBody =
      `<div class="row between wrap-row"><span class="panel-hint">Watch Antigravity stores</span><div class="segmented">` +
      [["off", "Off"], ["cli", "CLI"], ["app", "App/IDE"], ["all", "Both"]]
        .map(([id, label]) => `<button type="button" class="seg-btn ${scope === id ? "active" : ""}" data-action="sync-scope" data-scope="${id}">${label}</button>`)
        .join("") +
      `</div></div>` +
      `<div class="row between wrap-row"><div style="flex:1;min-width:170px"><div class="setting-title">Overwrite OpenCode mirrors</div><p class="panel-hint">Antigravity replaces linked mirrors even after OpenCode edits; paused links retry once the mirror is closed.</p></div><button type="button" class="switch ${sync.overwrite ? "on" : ""}" role="switch" aria-checked="${sync.overwrite}" aria-label="Overwrite OpenCode mirrors" data-action="toggle-overwrite"></button></div>` +
      `<p class="panel-hint">Watcher: ${watcher ? "running" : "stopped"} · Stores: ${esc(storeLabel)} · Linked sessions: ${sync.links}${sync.paused ? ` (${sync.paused} paused)` : ""} · Overwrite: ${sync.overwrite ? "on" : "off"}</p>` +
      `<p class="panel-hint">New Antigravity conversations are imported after they settle. Linked mirrors refresh while OpenCode is idle. Antigravity’s stores are read-only and never modified.</p>` +
      `<div class="panel-actions"><button type="button" class="p-btn" data-action="simulate-sync-edit" ${watcher ? "" : "disabled"} title="${watcher ? "Simulate an Antigravity-side edit to a linked session" : "Enable sync first"}">Simulate Antigravity edit</button><span class="panel-hint">${watcher ? (sync.overwrite ? "Overwrite on → Antigravity wins." : "Overwrite off → conflicts pause the mirror.") : "Enable sync to test the watcher."}</span></div>` +
      (sync.lastEvent ? `<p class="panel-hint" style="color:${sync.lastEventKind === "ok" ? "#86efac" : "#fcd34d"}">${esc(sync.lastEvent)}</p>` : "") +
      `<div style="border-top:1px solid #1e2d43;padding-top:8px" class="stack" >` +
      `<div class="row between wrap-row"><div style="flex:1;min-width:160px"><div class="setting-title">Import a conversation</div><p class="panel-hint">Recent Antigravity CLI and App/IDE conversations (read-only source).</p></div><button type="button" class="p-btn" data-action="load-sessions">${sync.sessionsLoaded ? "Refresh list" : "Load sessions"}</button></div>`;
    if (sync.sessionsLoaded) {
      sessionsBody += `<div>${CONVERSATIONS.map((c) => {
        const imported = sync.imported.includes(c.id);
        return (
          `<div class="session-row"><div class="session-info"><div class="session-name">${esc(c.title)}</div><div class="session-meta">${esc(c.storeLabel)} · ${c.steps} steps · ${esc(c.date)}${c.workspace ? ` · ${esc(c.workspace)}` : ""}</div></div>` +
          `<button type="button" class="p-btn ${imported ? "ghost" : ""}" data-action="import-session" data-id="${c.id}" ${imported ? "disabled" : ""}>${imported ? "Imported" : "Import"}</button></div>`
        );
      }).join("")}</div>`;
    }
    sessionsBody += `</div>`;
    const syncBadge = watcher ? badge(`Sync: ${scopeLabel}`, "success") : badge("Sync off");
    html += panelCardHtml("panel-sessions", "Antigravity sessions", "Import conversations and mirror live Antigravity sessions into OpenCode.", syncBadge, sessionsBody);

    // Limits & quota
    html += panelCardHtml(
      "panel-quota",
      "Limits & quota",
      "Available and consumed limits reported by Antigravity for this account.",
      primary ? badge(summaryQuotaText(), "success") : "",
      quotaGroupsHtml(false)
    );

    // This session
    if (p.showPanelSession) {
      const s = state.session;
      const sessionBody =
        `<div class="quota-row"><span class="left">Model</span><span class="right muted">${badge(MODE_LABELS[effective], effective === "acp" ? "warning" : "accent")} ${SESSION_MODEL} · medium</span></div>` +
        `<div class="quota-row"><span class="left">Context window</span><span class="right muted">${formatTokens(s.contextTokens)} / 1.0M tokens · ${contextPct().toFixed(2)}% used</span></div>` +
        `<div class="quota-row"><span class="left">Tokens</span><span class="right muted">${formatTokens(s.inputTokens + s.outputTokens)} total · in ${formatTokens(s.inputTokens)} / out ${formatTokens(s.outputTokens)} · cache hit ${s.cacheHit.toFixed(1)}%</span></div>` +
        `<div class="quota-row"><span class="left">Equivalent API cost</span><span class="right muted">$${s.cost.toFixed(3)} cumulative · latest $${s.lastCost.toFixed(3)} · ${s.turns} turn${s.turns === 1 ? "" : "s"}</span></div>` +
        `<p class="panel-hint">Recent: ${SESSION_MODEL} (medium) · ${formatTokens(s.contextTokens)} tok · $${s.lastCost.toFixed(3)} latest · simulated${task ? ` · plan ${esc(PLAN_LABELS[task])}` : ""}</p>`;
      html += panelCardHtml("panel-session", "This session", "Context, tokens, cache and equivalent API cost for the open session.", "", sessionBody);
    }

    // Provider status
    if (p.showPanelProvider) {
      let providerBody =
        `<div class="quota-row"><span class="left">Models</span><span class="right muted">8 available</span></div>` +
        `<p class="panel-hint">Gemini Neon · Gemini Carbon · Gemini Helium · Gemini Hydrogen · Orchestrator (Neon) · Orchestrator (Carbon) · Claude Opus 5.5 · Claude Sonnet 5.5</p>` +
        `<div class="quota-row"><span class="left">agy binary</span><span class="right muted" style="font-family:var(--mono);font-size:10.5px">%LOCALAPPDATA%\\agy\\bin\\agy.exe</span></div>` +
        `<div class="panel-actions"><button type="button" class="p-btn" data-action="reload-models" ${state.modelsReloaded ? 'disabled' : ''}>${state.modelsReloaded ? "Reloaded" : "Reload models"}</button><button type="button" class="p-btn" data-action="refresh-demo">Refresh</button></div>`;
      html += panelCardHtml("panel-provider", "Provider status", "Model catalog and agy runtime used by ATool.", "", providerBody);
    }

    // Orchestrator
    const orch = state.orch;
    const saved = orch.saved;
    const draft = orch.draft;
    const modelOptions = (selected) =>
      `<option value="">Choose model</option>` +
      ORCHESTRATOR_MODELS.map((m) => `<option value="${m.id}" ${selected === m.id ? "selected" : ""}>${esc(m.label)}</option>`).join("");
    const effortOptions = (modelId, selected) => {
      const model = ORCHESTRATOR_MODELS.find((m) => m.id === modelId);
      const efforts = model ? model.efforts : [];
      if (efforts.length === 0) return `<option value="">Effort</option>`;
      return (
        `<option value="">Choose effort</option>` +
        efforts.map((e) => `<option value="${e}" ${selected === e ? "selected" : ""}>${esc(EFFORT_LABELS[e] || e)}</option>`).join("")
      );
    };
    const savedLabel = saved
      ? `Current: Planner ${esc(orchLabel(saved.plannerModel, saved.plannerEffort))} · Executor ${esc(orchLabel(saved.executorModel, saved.executorEffort))}`
      : "Current: Planner not set · Executor not set";
    const canSave = Boolean(draft.plannerModel && draft.executorModel);
    const orchBody =
      `<p class="panel-hint">${savedLabel}</p>` +
      `<div><label class="field-label" for="orch-planner-model">Planner model</label><select id="orch-planner-model" data-orch-field="plannerModel">${modelOptions(draft.plannerModel)}</select></div>` +
      (draft.plannerModel ? `<div><label class="field-label" for="orch-planner-effort">Planner effort</label><select id="orch-planner-effort" data-orch-field="plannerEffort">${effortOptions(draft.plannerModel, draft.plannerEffort)}</select></div>` : "") +
      `<div><label class="field-label" for="orch-executor-model">Executor model</label><select id="orch-executor-model" data-orch-field="executorModel">${modelOptions(draft.executorModel)}</select></div>` +
      (draft.executorModel ? `<div><label class="field-label" for="orch-executor-effort">Executor effort</label><select id="orch-executor-effort" data-orch-field="executorEffort">${effortOptions(draft.executorModel, draft.executorEffort)}</select></div>` : "") +
      `<div class="panel-actions"><button type="button" class="p-btn primary" data-action="orchestrator-save" ${canSave ? "" : "disabled"}>Save orchestrator</button><button type="button" class="p-btn ghost" data-action="orchestrator-reset">Reset</button></div>` +
      `<p class="panel-hint">Writes the standard orchestrator block to Antigravity CLI settings.json (with an .atool.bak backup) and stores it for ATool.</p>`;
    const orchBadge = saved ? badge("Configured", "success") : badge("Not set");
    html += panelCardHtml("panel-orchestrator", "Orchestrator", "Planner and executor models for Antigravity’s orchestrator.", orchBadge, orchBody);

    // Updates
    if (p.showPanelUpdates) {
      let updatesBody =
        `<div class="row wrap-row">${badge(`Installed v${updates.installed}`, "accent")}${updates.staged ? badge(`v${updates.staged} downloaded`, "accent") : ""}${updates.rollbackAvailable ? badge("Rollback backup ready", "success") : ""}${updates.previous ? `<span class="panel-hint">Previous v${updates.previous}</span>` : ""}</div>`;
      if (updates.message) updatesBody += `<p class="panel-hint" style="color:#86efac">${esc(updates.message)}</p>`;
      if (updates.checked && !updates.staged && updates.installed !== updates.available) {
        updatesBody += `<p class="panel-hint" style="color:#93c5fd">ATool v${esc(updates.available)} is available (you have v${esc(updates.installed)}).</p>`;
      }
      updatesBody += `<div class="panel-actions">`;
      if (updates.checked && updates.installed !== updates.available && !updates.staged) updatesBody += `<button type="button" class="p-btn primary" data-action="download-update">Download v${esc(updates.available)}</button>`;
      if (updates.staged) updatesBody += `<button type="button" class="p-btn primary" data-action="install-update">Install v${esc(updates.staged)}</button>`;
      updatesBody += `<button type="button" class="p-btn" data-action="check-updates">Check for updates</button></div>`;
      updatesBody += `<div class="panel-actions"><button type="button" class="p-btn" data-action="toggle-releases">${updates.showReleases ? "Hide release notes" : "Release notes"}</button><button type="button" class="p-btn ghost" data-action="toggle-log">${updates.showLog ? "Hide log" : "View log"}</button><a class="p-btn ghost" href="https://github.com/jx-0-rx/ATool/releases" target="_blank" rel="noreferrer">ATool releases</a>`;
      if (updates.rollbackAvailable) updatesBody += `<button type="button" class="p-btn" data-action="rollback-update">Roll back to v${esc(updates.previous || "previous")}</button>`;
      updatesBody += `</div>`;
      if (updates.showReleases) {
        updatesBody += `<div class="stack" style="gap:2px">${RELEASES.map((r) => `<button type="button" class="release-row ${updates.selectedRelease === r.tag ? "active" : ""}" data-action="select-release" data-tag="${r.tag}"><span>v${esc(r.version)}</span><span>${esc(r.date)}</span></button>`).join("")}</div>`;
        const picked = RELEASES.find((r) => r.tag === updates.selectedRelease) || RELEASES[0];
        updatesBody += `<div class="release-notes"><strong>${esc(picked.name)}</strong><br>${esc(picked.notes)}</div>`;
      }
      if (updates.showLog) {
        updatesBody += `<div class="log-box">2026-12-22T03:00:00Z [update] OK version=0.5.2 source=github\n2026-12-22T03:00:00Z [mode] OK transport=direct\n2026-12-22T03:00:00Z [orchestrator] OK planner="Gemini 4 Neon (High)" executor="Claude Sonnet 5.5 (High)"\n2026-12-22T03:00:00Z (simulated log tail)</div>`;
      }
      updatesBody +=
        `<div style="border-top:1px solid #1e2d43;padding-top:8px"><p class="panel-hint" style="margin-bottom:6px">Uninstall removes the Antigravity provider, companion plugin, Desktop GUI link, Antigravity bridge plugin and ATool data files from this machine.</p><button type="button" class="p-btn" style="color:#fca5a5;border-color:rgba(248,113,113,.45)" data-action="uninstall-atool">Uninstall ATool</button></div>`;
      html += panelCardHtml("panel-updates", "Updates", "Installed build, staged downloads and GitHub releases.", "", updatesBody);
    }

    html += `</div><p class="panel-hint" style="padding:2px 4px 10px">ATool is an unofficial community project, not affiliated with Google or OpenCode.</p>`;
    root.innerHTML = html;
  }
  function orchLabel(modelId, effort) {
    const model = ORCHESTRATOR_MODELS.find((m) => m.id === modelId);
    if (!model) return "";
    return `${model.label}${effort ? ` (${EFFORT_TEXT[effort] || effort})` : ""}`;
  }

  // ---------- Settings ----------
  function renderSettings() {
    const overlay = $("#settings-modal");
    if (!overlay) return;
    overlay.classList.toggle("hidden", !state.settingsOpen);
    if (!state.settingsOpen) return;
    const groups = [];
    for (const meta of PREF_META) {
      if (!groups.includes(meta.group)) groups.push(meta.group);
    }
    let html =
      `<div class="modal wide" role="dialog" aria-modal="true" aria-label="ATool settings"><div class="modal-head"><h3>Settings → ATool</h3><span class="sub">14 preferences · changes apply live to the demo</span><button type="button" class="modal-close" data-action="close-settings">Close</button></div><div class="modal-body">`;
    for (const group of groups) {
      html += `<div class="settings-group"><h4>${esc(group)}</h4>`;
      for (const meta of PREF_META.filter((m) => m.group === group)) {
        html += `<div class="setting-row" data-setting="${meta.key}"><div class="setting-info"><div class="setting-title">${esc(meta.title)}</div><div class="setting-desc">${esc(meta.desc)}</div></div><div class="setting-control">`;
        if (meta.choices) {
          const current = String(state.prefs[meta.key]);
          html +=
            `<div class="segmented">` +
            meta.choices.map(([value, label]) => `<button type="button" class="seg-btn ${current === value ? "active" : ""}" data-action="set-pref" data-pref="${meta.key}" data-value="${value}">${esc(label)}</button>`).join("") +
            `</div>`;
        } else {
          const on = state.prefs[meta.key] === true;
          html += `<button type="button" class="switch ${on ? "on" : ""}" role="switch" aria-checked="${on}" aria-label="${esc(meta.title)}" data-action="toggle-pref" data-pref="${meta.key}"></button>`;
        }
        html += `</div></div>`;
      }
      html += `</div>`;
    }
    html += `<p class="panel-hint">Preferences persist in this browser (localStorage). In OpenCode Desktop they persist in the GUI plugin's <code>prefs</code> store.</p></div></div>`;
    overlay.innerHTML = html;
  }

  // ---------- Palette ----------
  function paletteCommands() {
    return [
      { id: "cmd:toggle", group: "Commands", title: "ATool: Toggle Direct / ACP", desc: "Toggle global mode or flip the active task plan", keywords: "antigravity agy mode direct acp toggle flip", run: () => { state.paletteOpen = false; handleTitlebarPill(); } },
      { id: "cmd:refresh", group: "Commands", title: "ATool: Refresh limits and status", desc: "Re-read Antigravity quota, mode, models and provider status", keywords: "antigravity agy quota usage limit refresh", run: () => { state.paletteOpen = false; refreshDemo(); } },
      { id: "cmd:panel", group: "Commands", title: "ATool: Open provider panel", desc: "Focus the ATool limits, mode and provider panel", keywords: "antigravity agy panel limits quota direct acp", run: () => { state.paletteOpen = false; openDemoPanel(); } },
      { id: "cmd:reload", group: "Commands", title: "ATool: Reload Antigravity models", desc: "Re-discover models and limits from agy acp", keywords: "antigravity agy models reload catalog", run: () => { state.paletteOpen = false; reloadModels(); } },
      { id: "cmd:settings", group: "Commands", title: "ATool: Open settings", desc: "Open Desktop integration, quota display and panel preferences", keywords: "antigravity agy settings desktop titlebar composer home", run: () => { state.paletteOpen = false; state.settingsOpen = true; renderAll(); } },
      { id: "cmd:check-updates", group: "Commands", title: "ATool: Check for updates", desc: "Check GitHub releases for a newer ATool version", keywords: "antigravity agy update upgrade check github release", run: () => { state.paletteOpen = false; checkUpdates(); } },
      { id: "cmd:download-update", group: "Commands", title: "ATool: Download available update", desc: "Download and verify the latest ATool update", keywords: "antigravity agy update download upgrade stage", run: () => { state.paletteOpen = false; downloadUpdate(); } },
      { id: "cmd:install-update", group: "Commands", title: "ATool: Install downloaded update", desc: "Install the downloaded update (enabled when staged)", keywords: "antigravity agy update install upgrade reload", enabled: Boolean(state.updates.staged), run: () => { state.paletteOpen = false; installUpdate(); } },
      { id: "cmd:rollback-update", group: "Commands", title: "ATool: Roll back last update", desc: "Restore the previous version from backup", keywords: "antigravity agy update rollback restore backup", enabled: Boolean(state.updates.rollbackAvailable), run: () => { state.paletteOpen = false; rollbackUpdate(); } },
      { id: "cmd:post-quota", group: "Commands", title: "ATool: Post quota summary to chat", desc: "Post compact quota notices into the session (same as /agy-quota)", keywords: "antigravity agy quota usage limits chat mobile remote notice", run: () => { state.paletteOpen = false; postQuotaReport(); renderAll(); } },
    ];
  }
  function openPalette() {
    state.paletteOpen = true;
    state.paletteQuery = "";
    state.settingsOpen = false;
    state.popoverOpen = false;
    renderAll();
    const input = $("#palette-search");
    if (input) {
      input.value = "";
      setTimeout(() => input.focus(), 0);
    }
  }
  function paletteEntries() {
    const cmds = paletteCommands();
    const prefs = PREF_META.map((meta) => ({
      id: `pref:${meta.key}`,
      group: "Preferences",
      title: meta.title,
      desc: meta.desc,
      keywords: `${meta.group} ${meta.keywords} ${meta.key}`,
      enabled: true,
      run: () => openSettingsFor(meta.key),
    }));
    return [...cmds, ...prefs];
  }
  function renderPaletteList() {
    const list = $("#palette-list");
    if (!list) return;
    const query = state.paletteQuery.trim().toLowerCase();
    const tokens = query ? query.split(/\s+/) : [];
    const all = paletteEntries();
    paletteEntriesCache = all.filter((entry) => {
      if (tokens.length === 0) return true;
      const hay = `${entry.title} ${entry.desc} ${entry.keywords || ""} ${entry.group}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
    if (paletteEntriesCache.length === 0) {
      list.innerHTML = `<div class="palette-empty">No commands or preferences match “${esc(state.paletteQuery)}”.</div>`;
      return;
    }
    let html = "";
    let lastGroup = "";
    for (const entry of paletteEntriesCache) {
      if (entry.group !== lastGroup) {
        html += `<div class="palette-group">${esc(entry.group === "Commands" ? "Commands" : "Settings")}</div>`;
        lastGroup = entry.group;
      }
      html += `<button type="button" class="palette-item" data-action="palette-pick" data-entry="${esc(entry.id)}" ${entry.enabled === false ? "disabled" : ""}><b>${esc(entry.title)}</b><span>${esc(entry.desc)}</span></button>`;
    }
    list.innerHTML = html;
  }
  function renderPalette() {
    const overlay = $("#palette-modal");
    if (!overlay) return;
    overlay.classList.toggle("hidden", !state.paletteOpen);
    if (!state.paletteOpen) return;
    overlay.innerHTML =
      `<div class="modal" role="dialog" aria-modal="true" aria-label="Command palette"><div class="modal-head"><h3>ATool command palette</h3><span class="sub">Ctrl+K · simulated</span><button type="button" class="modal-close" data-action="close-palette">Esc</button></div><div class="modal-body"><input id="palette-search" class="palette-input" type="search" placeholder="Search commands and preferences…" value="${esc(state.paletteQuery)}" autocomplete="off" /><div id="palette-list" class="palette-list"></div></div></div>`;
    renderPaletteList();
    const input = $("#palette-search");
    if (input) {
      input.addEventListener("input", () => {
        state.paletteQuery = input.value;
        renderPaletteList();
      });
    }
  }
  function openSettingsFor(key) {
    state.paletteOpen = false;
    state.popoverOpen = false;
    state.settingsOpen = true;
    state.settingsFocus = key;
    renderAll();
    setTimeout(() => {
      const row = document.querySelector(`[data-setting="${key}"]`);
      if (row) {
        row.scrollIntoView({ block: "nearest" });
        row.classList.add("tour-target");
        setTimeout(() => row.classList.remove("tour-target"), 1400);
      }
    }, 0);
  }
  function palettePick(entryId) {
    const entry = paletteEntriesCache.find((e) => e.id === entryId);
    if (entry && entry.enabled !== false) entry.run();
  }

  // ---------- Demo actions ----------
  function openDemoPanel() {
    state.popoverOpen = false;
    state.paletteOpen = false;
    state.panelOpen = true;
    state.tab = "session";
    renderAll();
    const panel = $("#demo-panel");
    if (panel) {
      try {
        panel.scrollIntoView({ block: "nearest", behavior: "smooth" });
      } catch {}
    }
    toast("info", "ATool panel", "The ATool side panel is open on the right (below the composer on narrow screens).");
  }
  function refreshDemo() {
    state.lastUpdated = "just now";
    toast("success", "ATool", "Refreshed quota, mode and provider status (simulated).");
    renderAll();
  }
  function reloadModels() {
    state.modelsReloaded = true;
    state.lastUpdated = "just now";
    toast("success", "ATool models", "Reloaded 8 models from agy acp (simulated).");
    renderAll();
  }
  function setPref(key, value) {
    if (!(key in DEFAULT_PREFS)) return;
    if (key === "refreshIntervalSec") value = Number(value);
    if (key === "composerPlacement" && value === "hidden") state.popoverOpen = false;
    state.prefs[key] = value;
    savePersisted();
    renderAll();
  }
  function importConversation(id, quiet) {
    const conv = CONVERSATIONS.find((c) => c.id === id);
    if (!conv || state.sync.imported.includes(id)) return;
    state.sync.imported.push(id);
    state.sync.links += 1;
    const meta = `${conv.storeLabel} · ${conv.steps} steps · ${conv.date}${conv.workspace ? ` · ${conv.workspace}` : ""}`;
    state.session.imported.push({ id: conv.id, title: conv.title, meta });
    state.session.messages.push({
      role: "notice",
      kind: "imported",
      text: `Imported “${conv.title}” · ${meta} — source conversation stays read-only (simulation).`,
    });
    state.tab = "session";
    if (!quiet) {
      toast("success", "ATool import", `Imported “${conv.title}” — ${conv.steps} steps. In the real app it opens in a new tab; here it is added to this chat's import log.`);
    } else {
      toast("success", "ATool import", `Imported “${conv.title}” into OpenCode (simulated). Source conversation stays read-only.`);
    }
    renderAll();
  }
  function setSyncScope(scope, quiet) {
    const allowed = ["off", "cli", "app", "all"];
    const next = allowed.includes(scope) ? scope : "off";
    state.sync.scope = next;
    if (next === "off") {
      state.sync.paused = 0;
      state.sync.lastEvent = "Session sync disabled; the watcher is stopped.";
      state.sync.lastEventKind = "";
    } else {
      state.sync.lastEvent = `Watcher running for ${{ cli: "Antigravity CLI", app: "Antigravity App/IDE", all: "Antigravity CLI + App/IDE" }[next]}.`;
      state.sync.lastEventKind = "ok";
    }
    const labels = { off: "Off", cli: "Antigravity CLI", app: "Antigravity App/IDE", all: "Antigravity CLI + App/IDE" };
    if (!quiet) {
      toast(
        next === "off" ? "info" : "success",
        "ATool session sync",
        next === "off" ? "Antigravity session sync disabled." : `Session sync enabled for ${labels[next]}. Watching for new and updated Antigravity conversations.`
      );
    }
    if (!quiet) renderAll();
  }
  function setSyncOverwrite(on, quiet) {
    const s = state.sync;
    s.overwrite = Boolean(on);
    let retried = 0;
    if (s.overwrite && s.paused > 0) {
      retried = s.paused;
      s.paused = 0;
    }
    if (s.overwrite) {
      s.lastEvent = retried
        ? `Overwrite mode on: ${retried} previously paused mirror${retried === 1 ? "" : "s"} retried and replaced by Antigravity (Antigravity wins).`
        : "Overwrite mode on: Antigravity changes replace linked OpenCode mirrors even after OpenCode edits (Antigravity wins).";
      s.lastEventKind = "ok";
    } else {
      s.lastEvent = "Overwrite mode off: when both sides edit a linked session, automatic mirror updates pause.";
      s.lastEventKind = "";
    }
    if (!quiet) {
      toast(s.overwrite ? "success" : "info", "ATool session sync", `${s.lastEvent} Antigravity stores remain read-only.`);
    }
    return { retried, message: s.lastEvent };
  }
  function simulateSyncEdit() {
    const s = state.sync;
    if (s.scope === "off") {
      toast("info", "ATool session sync", "Enable sync for CLI, App/IDE or Both before simulating an Antigravity edit.");
      return;
    }
    if (s.overwrite) {
      const retried = s.paused > 0;
      s.paused = 0;
      s.lastEvent = retried
        ? "Simulated Antigravity edit: previously paused mirror retried and overwritten. Antigravity wins."
        : "Simulated Antigravity edit: linked OpenCode mirror replaced with the Antigravity version. Antigravity wins.";
      s.lastEventKind = "ok";
      toast("success", "ATool session sync", s.lastEvent);
    } else {
      s.paused += 1;
      s.lastEvent = "Simulated Antigravity edit: conflict detected — mirror paused because OpenCode also edited it. Turn overwrite on to let Antigravity win.";
      s.lastEventKind = "warn";
      toast("warning", "ATool session sync", s.lastEvent);
    }
    renderAll();
  }
  function postQuotaReport() {
    const notices = [];
    for (const group of QUOTA_GROUPS) {
      for (const b of group.buckets) {
        const short = group.name === "Gemini Models" ? "Gemini" : "Claude/GPT";
        if (b.disabled) notices.push(`${short} ${b.label}: disabled`);
        else notices.push(`${short} ${b.label}: ${Math.round(b.remaining * 100)}% left${b.reset ? ` · ${b.reset}` : ""}`);
      }
    }
    state.notices = notices;
    for (const notice of notices) state.session.messages.push({ role: "notice", text: notice });
    toast("success", "ATool quota", `Posted ${notices.length} compact display-only notices to this chat (resume: false, no model turn).`);
    return notices.length;
  }
  function saveOrchestrator() {
    const d = state.orch.draft;
    if (!d.plannerModel || !d.executorModel) {
      toast("error", "ATool orchestrator", "Choose both a planner model and an executor model first.");
      return;
    }
    const planner = d.plannerModel;
    const plannerEffort = d.plannerEffort || ORCHESTRATOR_MODELS.find((m) => m.id === planner)?.efforts[0] || "medium";
    const executor = d.executorModel;
    const executorEffort = d.executorEffort || ORCHESTRATOR_MODELS.find((m) => m.id === executor)?.efforts[0] || "medium";
    state.orch.saved = { plannerModel: planner, plannerEffort, executorModel: executor, executorEffort };
    state.orch.draft = { ...state.orch.saved };
    toast("success", "ATool orchestrator", `Saved Planner ${orchLabel(planner, plannerEffort)} · Executor ${orchLabel(executor, executorEffort)} (written to agy settings.json with .atool.bak — simulated).`);
    renderAll();
  }
  function resetOrchestrator() {
    state.orch.draft = state.orch.saved ? { ...state.orch.saved } : { plannerModel: "", plannerEffort: "", executorModel: "", executorEffort: "" };
    toast("info", "ATool orchestrator", state.orch.saved ? "Draft reset to the saved orchestrator settings." : "Draft cleared.");
    renderAll();
  }
  function checkUpdates() {
    state.updates.checked = true;
    if (state.updates.installed !== state.updates.available) {
      state.updates.message = `ATool v${state.updates.available} is available (you have v${state.updates.installed}).`;
      toast("info", "ATool update available", `v${state.updates.available} is available (you have v${state.updates.installed}).`);
    } else {
      state.updates.message = "ATool is up to date.";
      toast("success", "ATool is up to date", `You are running v${state.updates.installed}.`);
    }
    renderAll();
  }
  function downloadUpdate() {
    state.updates.checked = true;
    if (state.updates.installed === state.updates.available) {
      state.updates.message = "ATool is already up to date.";
      toast("info", "ATool is up to date", `You are already running v${state.updates.installed}.`);
      renderAll();
      return;
    }
    state.updates.staged = state.updates.available;
    state.updates.message = `v${state.updates.staged} downloaded and verified.`;
    toast("success", "ATool update downloaded", `v${state.updates.staged} downloaded and verified. Install it from the Updates card.`);
    renderAll();
  }
  function installUpdate() {
    if (!state.updates.staged) return;
    const next = state.updates.staged;
    state.updates.previous = state.updates.installed;
    state.updates.installed = next;
    state.updates.staged = "";
    state.updates.rollbackAvailable = true;
    state.updates.checked = false;
    state.updates.message = `Installed v${next}. Reload or restart OpenCode to use it.`;
    toast("success", "ATool updated", state.updates.message);
    renderAll();
  }
  function rollbackUpdate() {
    if (!state.updates.rollbackAvailable) return;
    const restored = state.updates.previous || VERSION;
    state.updates.installed = restored;
    state.updates.previous = "";
    state.updates.rollbackAvailable = false;
    state.updates.staged = "";
    state.updates.checked = false;
    state.updates.message = `Rolled back to v${restored}. Reload or restart OpenCode to use it.`;
    toast("success", "ATool rolled back", state.updates.message);
    renderAll();
  }
  function quotaDigest() {
    const parts = [];
    for (const group of QUOTA_GROUPS) {
      for (const bucket of group.buckets) {
        if (bucket.disabled) continue;
        const short = group.name === "Gemini Models" ? "Gemini" : "Claude/GPT";
        parts.push(`${short} ${bucket.label} ${fmtPct(bucket.remaining)} left${bucket.reset ? ` (resets ${bucket.reset})` : ""}`);
      }
    }
    return parts.join(" · ");
  }
  function simulatedReply(prompt, turnMode) {
    const p = prompt.toLowerCase();
    const plan = activePlan();
    if (/quota|limit|usage/.test(p)) {
      return `Quota check (simulated): ${summaryQuotaText()} is the primary metric. ${quotaDigest()}.\nEquivalent API cost for this session: $${state.session.cost.toFixed(3)} cumulative across ${state.session.turns} simulated turn(s). In the real app, /agy-quota also posts these as compact display-only notices (resume: false).`;
    }
    if (/acp|direct|transport|mode|complian|tos|terms/.test(p)) {
      return `Current effective transport: ${MODE_LABELS[turnMode]}${plan ? ` (task plan: ${PLAN_LABELS[plan]})` : ""}.\nDirect keeps OpenCode's prompt, tools, MCP, compaction and cache affinity, but using Antigravity OAuth inside OpenCode's loop is NOT ToS-compliant. ACP runs agy acp's own harness and is the supported route. Switch with the titlebar pill, the composer control, or /agy-mode acp.`;
    }
    if (/\btask\b|\bplan\b/.test(p)) {
      return `${taskStatusLine()}.\nHandoff and alternating plans advance after a successful simulated turn. Choose “Next task” in the Task plan card, then press “+ New task” above the chat to see a pending plan applied.`;
    }
    if (/sync|import|mirror|watch/.test(p)) {
      const scopeLabel = { off: "Off", cli: "CLI", app: "App/IDE", all: "CLI + App/IDE" }[state.sync.scope];
      const imported = state.session.imported.length;
      return `Session sync: ${scopeLabel} · watcher ${state.sync.scope === "off" ? "stopped" : "running"} · overwrite ${state.sync.overwrite ? "on (Antigravity wins)" : "off (pause on conflicts)"} · linked sessions ${state.sync.links}${state.sync.paused ? ` (${state.sync.paused} paused)` : ""}.\nIn this chat: ${imported ? `${imported} imported conversation${imported === 1 ? "" : "s"} shown in the import log` : "no imported conversations yet"}${state.sync.imported.length ? `; ${state.sync.imported.length} total import${state.sync.imported.length === 1 ? "" : "s"} in this demo` : ""}. Antigravity's own SQLite/protobuf stores are read-only and never modified.`;
    }
    if (/update|upgrade|version|rollback/.test(p)) {
      const u = state.updates;
      let next = u.installed === u.available ? "This is the latest simulated release." : `v${u.available} is available.`;
      if (u.staged) next = `v${u.staged} is downloaded and verified, ready to install.`;
      return `ATool v${u.installed} is installed${u.previous ? ` (previous v${u.previous})` : ""}. ${next}${u.rollbackAvailable ? " A rollback backup is ready." : ""}\nUse the Updates card or /agy-update to check, download, install or roll back. Updates install nothing silently.`;
    }
    if (/orchestrator/.test(p)) {
      const o = state.orch.saved;
      return o
        ? `Orchestrator settings (simulated): Planner ${orchLabel(o.plannerModel, o.plannerEffort)} · Executor ${orchLabel(o.executorModel, o.executorEffort)}. Saved to Antigravity CLI settings.json with an .atool.bak backup.`
        : "No orchestrator is configured in this demo yet. Open the Orchestrator card, choose a planner model/effort and an executor model/effort, then press Save orchestrator.";
    }
    if (/delegate|delegation|antigravity_delegate|mcp|subagent/.test(p)) {
      return "OpenCode delegates to Antigravity with the antigravity_delegate tool (agy --print --output-format json) and Antigravity delegates back through the installed opencode-delegate skill (opencode run). No MCP server is required.\nTry the 5-hop interactive chain on this page, or install ATool to run it for real.";
    }
    const shortPrompt = prompt.length > 64 ? `${prompt.slice(0, 61)}…` : prompt;
    return `Simulation only — no model was called for “${shortPrompt}”.\nIn the real app, OpenCode would stream a response from ${SESSION_MODEL_LABEL} here${plan ? ` under the ${PLAN_LABELS[plan]} task plan` : ` using ${MODE_LABELS[turnMode]}`}. Try “Check quota”, “Explain ACP mode”, “Show task plan” or “What is syncing?” for state-aware simulated answers.`;
  }
  function sendDemoMessage(overrideText) {
    const input = $("#composer-input");
    const text = (typeof overrideText === "string" ? overrideText : input ? input.value : "").trim();
    if (!text) {
      toast("info", "Simulation", "Type a message first — or click one of the example prompts above the composer.");
      return;
    }
    if (state.tab !== "session") state.tab = "session";
    const s = state.session;
    const turnMode = effectiveMode();
    const turnPlan = activePlan();
    const reply = simulatedReply(text, turnMode);
    const addedInput = 180 + Math.round(text.length * 1.5);
    const addedOutput = Math.max(24, Math.min(160, Math.round(reply.length * 0.45)));
    s.inputTokens += addedInput;
    s.outputTokens += addedOutput;
    s.contextTokens = s.inputTokens + s.outputTokens;
    s.turns += 1;
    s.cacheHit = turnMode === "direct" ? Math.min(88, 24 + s.turns * 14) : 0;
    const delta = 0.0012 + addedInput * 0.0000015 + addedOutput * 0.000004;
    s.lastCost = Math.round(delta * 10000) / 10000;
    s.cost = Math.round((s.cost + delta) * 1000) / 1000;
    const nextPlan = turnPlan && ADVANCE_PLANS[turnPlan] ? ADVANCE_PLANS[turnPlan] : "";
    let meta = `simulated turn ${s.turns} · ${MODE_LABELS[turnMode]}${turnPlan ? ` · plan ${PLAN_LABELS[turnPlan]}` : ""} · +${addedInput + addedOutput} tokens · +$${s.lastCost.toFixed(4)} · cache hit ${s.cacheHit.toFixed(1)}%`;
    if (nextPlan) meta += ` · plan advanced to ${PLAN_LABELS[nextPlan]}`;
    s.messages.push({ role: "user", text });
    s.messages.push({ role: "assistant", text: reply, meta });
    if (nextPlan) state.task.plan = nextPlan;
    if (input) input.value = "";
    toast(
      "info",
      "Simulation only",
      nextPlan
        ? `Simulated ${MODE_LABELS[turnMode]} turn — no model request left this page. Task plan advanced to ${PLAN_LABELS[nextPlan]}.`
        : `Simulated ${MODE_LABELS[turnMode]} turn — no model request left this page.`
    );
    renderAll();
    const zone = $("#chat");
    if (zone) zone.scrollTop = zone.scrollHeight;
  }
  function newTask() {
    const pending = state.task.pending && state.task.pending !== "off" ? state.task.pending : "";
    state.task.plan = pending;
    state.task.pending = "";
    state.task.target = "session";
    const s = state.session;
    s.seq += 1;
    s.title = pending ? `New task ${s.seq - 1} · ${PLAN_LABELS[pending]}` : `New task ${s.seq - 1}`;
    s.turns = 0;
    s.contextTokens = 0;
    s.inputTokens = 0;
    s.outputTokens = 0;
    s.cacheHit = 0;
    s.cost = 0;
    s.lastCost = 0;
    s.imported = [];
    s.messages = [{ role: "assistant", text: "New simulated task. Type a prompt or pick an example above the composer.", meta: pending ? `pending plan applied: ${PLAN_LABELS[pending]} · simulation only` : "no task plan override · simulation only" }];
    state.notices = [];
    state.tab = "session";
    state.popoverOpen = false;
    toast(
      "success",
      "ATool new task",
      pending ? `Started a new task with the pending plan ${PLAN_LABELS[pending]} (effective ${MODE_LABELS[effectiveMode()]}).` : `Started a new task. Global mode is ${MODE_LABELS[state.mode]}.`
    );
    renderAll();
    const input = $("#composer-input");
    if (input) {
      try {
        input.focus();
      } catch {}
    }
  }

  // ---------- Guided tour ----------
  function startTour() {
    state.tour.active = true;
    state.tour.step = 0;
    state.tour.applied = false;
    state.tab = "session";
    state.popoverOpen = false;
    state.settingsOpen = false;
    state.paletteOpen = false;
    renderAll();
    toast("info", "Guided tour", "Step through the main ATool features. Press “Run this step” to apply each one, inspect the result, then press Next.");
  }
  function advanceTour() {
    if (!state.tour.active) return;
    state.popoverOpen = false;
    state.settingsOpen = false;
    state.paletteOpen = false;
    state.tour.applied = false;
    state.tour.step += 1;
    if (state.tour.step >= TOUR_STEPS.length) {
      state.tour.active = false;
      state.tour.step = TOUR_STEPS.length;
      state.tour.completed = true;
      state.tour.applied = false;
      savePersisted();
      renderAll();
      toast("success", "Guided tour complete", "You explored modes, popover, placement, task plans, import, sync and orchestrator/updates. Try the features freely or reset the demo any time.");
    } else {
      renderAll();
    }
  }
  function runTourStep() {
    if (!state.tour.active || state.tour.applied) return;
    const step = TOUR_STEPS[state.tour.step];
    if (!step) return;
    try {
      step.run();
    } catch {}
    state.tour.applied = true;
    renderAll();
  }
  function skipTour() {
    state.tour.active = false;
    state.tour.applied = false;
    state.popoverOpen = false;
    state.settingsOpen = false;
    state.paletteOpen = false;
    renderAll();
  }
  function renderTour() {
    const progressLabel = $("#tour-progress-label");
    const bar = $("#tour-progress-bar");
    const bannerText = $("#tour-banner-text");
    const total = TOUR_STEPS.length;
    const applied = state.tour.applied === true;
    const stepIndex = Math.min(state.tour.step, total - 1);
    if (progressLabel) {
      progressLabel.textContent = state.tour.active
        ? `Step ${Math.min(state.tour.step + 1, total)} of ${total}${applied ? " · applied" : ""}`
        : state.tour.completed
          ? `Completed (${total}/${total})`
          : `Not started · ${total} steps`;
    }
    if (bar) {
      const pct = state.tour.active ? ((state.tour.step + (applied ? 1 : 0)) / total) * 100 : state.tour.completed ? 100 : 0;
      bar.style.width = `${Math.min(100, pct)}%`;
    }
    if (bannerText) {
      bannerText.textContent = state.tour.active
        ? `Tour active: ${TOUR_STEPS[stepIndex]?.title || ""}${applied ? " — applied. Inspect the demo, then press Next." : ""}`
        : state.tour.completed
          ? "Tour completed — replay it any time or reset the demo to start from scratch."
          : "14 live preferences, 10 palette commands, 8 panel cards, import/sync, orchestrator, updates and a 5-hop delegation chain — all simulated in your browser.";
    }
    $$(".tour-target").forEach((el) => el.classList.remove("tour-target"));
    const bubble = $("#tour-bubble");
    if (!bubble) return;
    if (!state.tour.active) {
      bubble.classList.add("hidden");
      return;
    }
    const step = TOUR_STEPS[stepIndex];
    const last = state.tour.step + 1 >= total;
    bubble.classList.remove("hidden");
    bubble.innerHTML =
      `<div class="tour-kicker">Guided tour · ${state.tour.step + 1} / ${total}${applied ? " · applied" : ""}</div>` +
      `<h4>${esc(step.title)}</h4><p>${esc(step.text)}</p>` +
      `<div class="tour-actions">` +
      `<button type="button" class="p-btn ${applied ? "" : "primary"}" data-action="tour-run" ${applied ? "disabled" : ""}>${applied ? "Applied ✓" : "Run this step"}</button>` +
      `<button type="button" class="p-btn ${applied || last ? "primary" : ""}" data-action="tour-next">${last ? "Finish" : "Next"}</button>` +
      `<button type="button" class="p-btn ghost" data-action="tour-skip">Skip tour</button>` +
      `</div>` +
      `<p class="panel-hint" style="margin:7px 0 0">${applied ? "Applied in the simulated demo. Press “" + (last ? "Finish" : "Next") + "” to continue." : "Run applies this change; Next skips ahead without applying."}</p>`;
    const target = document.querySelector(step.target);
    if (target) {
      target.classList.add("tour-target");
      try {
        target.scrollIntoView({ block: "nearest", behavior: "smooth" });
      } catch {}
    }
  }

  // ---------- TUI command simulator ----------
  function pushTerm(text, cls = "") {
    for (const line of String(text).split("\n")) state.terminal.push({ text: line, cls });
    if (state.terminal.length > 160) state.terminal = state.terminal.slice(-160);
  }
  function initTerminal() {
    state.terminal = [];
    pushTerm("ATool TUI simulator — local, simulated, no OpenCode process is running.", "dim");
    pushTerm("Type a command (help) or click a chip on the left. Desktop and TUI share state here.", "dim");
    pushTerm("");
  }
  function formatUsageLines() {
    const lines = ["QUOTA"];
    for (const group of QUOTA_GROUPS) {
      for (const b of group.buckets) {
        if (b.disabled) {
          if (state.prefs.showDisabledBuckets) lines.push(`${group.name} - ${b.label.padEnd(7)} disabled`);
          continue;
        }
        const filled = Math.round(b.remaining * 10);
        const bar = "█".repeat(filled) + "░".repeat(10 - filled);
        lines.push(`${group.name} - ${b.label.padEnd(7)} [${bar}] ${fmtPct(b.remaining)} left · ${fmtPct(1 - b.remaining)} used${b.reset ? ` · resets ${b.reset}` : ""}`);
      }
    }
    lines.push("SESSION");
    const s = state.session;
    const totalTokens = s.inputTokens + s.outputTokens;
    lines.push(`  Context ${formatTokens(s.contextTokens)} / 1.0M tokens (${contextPct().toFixed(2)}%) · cache hit ${s.cacheHit.toFixed(1)}% · latest $${s.lastCost.toFixed(3)} · ${s.turns} turn${s.turns === 1 ? "" : "s"}`);
    lines.push(`  Tokens input ${formatTokens(s.inputTokens)} · output ${formatTokens(s.outputTokens)} · total ${formatTokens(totalTokens)} · cumulative $${s.cost.toFixed(3)}`);
    return lines;
  }
  function runTuiCommand(raw) {
    const original = String(raw || "").trim();
    if (!original) return;
    pushTerm(`\u203a ${original}`, "in");
    const parts = original.split(/\s+/);
    const cmd = parts[0].toLowerCase();
    const args = parts.slice(1);
    const arg = args.join(" ").toLowerCase();
    switch (cmd) {
      case "help":
        pushTerm("Commands: /agy-mode [direct|acp] · /agy-task [next|session] <plan|off> · /agy-usage · /agy-stats", "ok");
        pushTerm("/agy-status · /agy-reload · /agy-sync [off|cli|app|all|status|overwrite on|off] · /agy-quota");
        pushTerm("/agy-update [check|status|notes|install|rollback|help] · /agy-import · /agy-ui · /agy-sidebar · clear");
        pushTerm("Note: /agy-intro was removed in v0.5.1 — the intro opens automatically once after install/update.", "dim");
        break;
      case "clear":
        state.terminal = [];
        renderAll();
        return;
      case "/agy-mode": {
        if (args[0] && ["direct", "acp"].includes(args[0].toLowerCase())) {
          setMode(args[0].toLowerCase(), true);
          pushTerm(`Mode: ${MODE_LABELS[state.mode]}${state.mode === "direct" ? " (OpenCode harness)" : " (agy acp, fallback)"}`, "ok");
        } else {
          setMode(state.mode === "direct" ? "acp" : "direct", true);
          pushTerm(`Mode toggled: ${MODE_LABELS[state.mode]}${state.mode === "direct" ? " (OpenCode harness)" : " (agy acp, fallback)"}`, "ok");
        }
        break;
      }
      case "/agy-task":
      case "/agy-task-plan": {
        let target = state.task.target || "session";
        const rest = [...args];
        if (rest[0] && ["next", "session"].includes(rest[0].toLowerCase())) {
          target = rest.shift().toLowerCase();
        }
        const planRaw = (rest[0] || "off").toLowerCase();
        const plan = TASK_PLAN_KEYS.includes(planRaw) ? planRaw : planRaw === "clear" || planRaw === "reset" ? "off" : null;
        if (!plan) {
          pushTerm(`Unknown task plan "${esc(planRaw)}". Use: off, direct, acp, direct->acp, acp->direct, direct<->acp, acp<->direct.`, "err");
          break;
        }
        if (target === "next") state.task.pending = plan === "off" ? "" : plan;
        else state.task.plan = plan === "off" ? "" : plan;
        pushTerm(`Task plan (${target}): ${PLAN_LABELS[plan]}`, "ok");
        pushTerm(taskStatusLine(), "dim");
        break;
      }
      case "/agy-direct":
      case "/agy-acp":
      case "/agy-toggle": {
        if (cmd === "/agy-toggle") setMode(state.mode === "direct" ? "acp" : "direct", true);
        else setMode(cmd === "/agy-acp" ? "acp" : "direct", true);
        pushTerm(`Global transport: ${MODE_LABELS[state.mode]} (server notice posted with resume:false)`, "ok");
        break;
      }
      case "/agy-usage": {
        for (const line of formatUsageLines()) pushTerm(line, line === "QUOTA" || line === "SESSION" ? "bar" : line.includes("disabled") ? "dim" : "");
        break;
      }
      case "/agy-stats": {
        const s = state.session;
        pushTerm(`SESSION (${s.title})`, "bar");
        pushTerm("Model: " + SESSION_MODEL + " · medium · transport " + MODE_LABELS[effectiveMode()] + (activePlan() ? ` · plan ${PLAN_LABELS[activePlan()]}` : ""));
        pushTerm(`Context: ${formatTokens(s.contextTokens)} / 1.0M tokens · ${contextPct().toFixed(2)}% used · cache hit ${s.cacheHit.toFixed(1)}%`);
        pushTerm(`Tokens: input ${formatTokens(s.inputTokens)} · output ${formatTokens(s.outputTokens)} · total ${formatTokens(s.inputTokens + s.outputTokens)}`);
        pushTerm(`Equivalent API cost: latest $${s.lastCost.toFixed(3)} · cumulative $${s.cost.toFixed(3)} · ${s.turns} turn${s.turns === 1 ? "" : "s"}`, "ok");
        break;
      }
      case "/agy-status":
        pushTerm(`Transport: ${MODE_LABELS[state.mode]} (${state.mode === "direct" ? "OpenCode harness" : "agy acp fallback"})${activePlan() ? ` · effective ${MODE_LABELS[effectiveMode()]} (task plan ${PLAN_LABELS[activePlan()]})` : ""}`, "ok");
        pushTerm("Connected: yes · 8 models · agy: %LOCALAPPDATA%\\agy\\bin\\agy.exe");
        pushTerm(`Overrides: ${taskStatusLine()}`);
        pushTerm(`Sync: ${state.sync.scope} · overwrite ${state.sync.overwrite ? "on" : "off"} · linked ${state.sync.links} · watcher ${state.sync.scope === "off" ? "stopped" : "running"}`);
        pushTerm(`Orchestrator: ${state.orch.saved ? `${orchLabel(state.orch.saved.plannerModel, state.orch.saved.plannerEffort)} / ${orchLabel(state.orch.saved.executorModel, state.orch.saved.executorEffort)}` : "not set"}`);
        break;
      case "/agy-reload":
        state.modelsReloaded = true;
        pushTerm("Reloaded 8 models from agy acp (simulated). Limit, modalities and variant IDs refreshed.", "ok");
        break;
      case "/agy-sync": {
        if (arg === "" || arg === "status") {
          const labels = { off: "Off", cli: "CLI", app: "App/IDE", all: "CLI + App/IDE" };
          pushTerm(`Sync: ${labels[state.sync.scope]} · watcher ${state.sync.scope === "off" ? "stopped" : "running"} · linked ${state.sync.links}${state.sync.paused ? ` (${state.sync.paused} paused)` : ""}`, "bar");
          pushTerm(`Overwrite OpenCode mirrors: ${state.sync.overwrite ? "on (Antigravity wins)" : "off (pause on conflicts)"}`);
          pushTerm("Antigravity stores are read-only; OpenCode changes are never written back.", "dim");
        } else if (arg === "overwrite" || arg.startsWith("overwrite ")) {
          const flag = args[1] ? args[1].toLowerCase() : "";
          if (flag !== "on" && flag !== "off") {
            pushTerm("Use /agy-sync overwrite on or /agy-sync overwrite off.", "err");
          } else {
            const result = setSyncOverwrite(flag === "on", true);
            pushTerm(result.message + " Antigravity stores are never modified.", flag === "on" ? "warn" : "ok");
          }
        } else if (["off", "cli", "app", "all"].includes(arg)) {
          setSyncScope(arg, true);
          pushTerm(arg === "off" ? "Session sync disabled (watcher stopped)." : `Session sync enabled for ${arg === "all" ? "CLI + App/IDE" : arg === "cli" ? "CLI" : "App/IDE"} (watcher running).`, arg === "off" ? "dim" : "ok");
        } else {
          pushTerm(`Unknown sync option "${esc(arg)}". Use off, cli, app, all, status or overwrite on|off.`, "err");
        }
        break;
      }
      case "/agy-quota": {
        const count = postQuotaReport();
        pushTerm(`Posted ${count} compact quota notices (resume: false, no model turn).`, "ok");
        for (const n of state.notices) pushTerm(`  ${n}`, "dim");
        break;
      }
      case "/agy-update": {
        const op = (args[0] || "center").toLowerCase();
        if (op === "center") {
          pushTerm("Update center (simulation)", "bar");
          pushTerm("Actions: check · install [tag] · download [tag] · notes · status · rollback · uninstall · log · help");
          pushTerm(`Installed v${state.updates.installed} · available v${state.updates.available} · staged ${state.updates.staged || "none"}`);
        } else if (op === "check") {
          state.updates.checked = true;
          if (state.updates.installed === state.updates.available) {
            state.updates.message = "ATool is up to date.";
            pushTerm(`ATool v${state.updates.installed} is up to date (latest simulated release v${state.updates.available}).`, "ok");
          } else {
            state.updates.message = `ATool v${state.updates.available} is available (you have v${state.updates.installed}).`;
            pushTerm(`ATool v${state.updates.installed} — latest release v${state.updates.available}. Download with /agy-update download`, "ok");
          }
        } else if (op === "download") {
          state.updates.checked = true;
          if (state.updates.installed === state.updates.available) {
            pushTerm(`Already running the latest simulated release (v${state.updates.installed}). Nothing to download.`, "dim");
          } else {
            state.updates.staged = state.updates.available;
            state.updates.message = `v${state.updates.staged} downloaded and verified.`;
            pushTerm(`Downloaded and SHA-256 verified v${state.updates.staged}. Install with /agy-update install`, "ok");
          }
        } else if (op === "install") {
          if (!state.updates.staged) pushTerm("No staged update. Run /agy-update download first.", "warn");
          else {
            const next = state.updates.staged;
            state.updates.previous = state.updates.installed;
            state.updates.installed = next;
            state.updates.staged = "";
            state.updates.rollbackAvailable = true;
            state.updates.checked = false;
            state.updates.message = `Installed v${next}. Reload or restart OpenCode to use it.`;
            pushTerm(`Installed v${next} (was v${state.updates.previous}). Restart OpenCode or run "opencode reload".`, "ok");
          }
        } else if (op === "rollback") {
          if (!state.updates.rollbackAvailable) pushTerm("No rollback backup available.", "warn");
          else {
            const prev = state.updates.previous || VERSION;
            state.updates.installed = prev;
            state.updates.previous = "";
            state.updates.rollbackAvailable = false;
            state.updates.staged = "";
            state.updates.checked = false;
            state.updates.message = `Rolled back to v${prev}. Reload or restart OpenCode to use it.`;
            pushTerm(`Rolled back to v${prev}. Restart OpenCode to apply.`, "ok");
          }
        } else if (op === "notes") {
          pushTerm("Recent GitHub releases:", "bar");
          for (const r of RELEASES.slice(0, 3)) pushTerm(`  ${r.tag} (${r.date}) — ${r.name}`);
        } else if (op === "status") {
          pushTerm(`Installed: v${state.updates.installed} · staged: ${state.updates.staged || "none"} · rollback: ${state.updates.rollbackAvailable ? "available" : "none"}`);
        } else if (op === "uninstall") {
          pushTerm("Simulation: uninstall is disabled in the browser demo.", "warn");
        } else if (op === "log" || op === "openlog") {
          pushTerm("ATool log tail: [update] OK version=0.5.2 · [mode] OK transport=direct (simulated)", "dim");
        } else {
          pushTerm("Update actions: check · install [tag] · download [tag] · notes · status · rollback · uninstall · log · help", "dim");
        }
        break;
      }
      case "/agy-import":
        state.sync.sessionsLoaded = true;
        pushTerm("Loaded 5 recent Antigravity conversations from CLI and App/IDE stores (read-only).", "ok");
        pushTerm("In the real TUI a picker opens; in the Desktop demo use Panel → Antigravity sessions → Import.", "dim");
        break;
      case "/agy-ui":
        pushTerm(`UI settings: Tab switch ${"on"} · footer badge on · model picker on · sidebar context off · update notifications on · auto-download on`, "dim");
        pushTerm("Open Settings in the Desktop demo to change the 14 GUI preferences live.", "dim");
        break;
      case "/agy-sidebar":
        pushTerm("Sidebar limits block toggled (TUI-only visibility mode).", "ok");
        break;
      case "/agy-intro":
      case "/antigravity-intro":
      case "/agy-welcome":
        pushTerm(`Unknown command "${cmd}". In v0.5.1 /agy-intro was removed: the welcome intro opens automatically once after install/update.`, "err");
        pushTerm("There is no slash command, alias, palette entry or shortcut for it.", "dim");
        break;
      default:
        pushTerm(`Unknown command "${esc(cmd)}". Type help for available commands.`, "err");
    }
    renderAll();
  }

  function renderTerminal() {
    const body = $("#terminal-body");
    if (!body) return;
    body.innerHTML = state.terminal
      .map((line) => `<div class="term-line ${line.cls || ""}">${esc(line.text) || "&nbsp;"}</div>`)
      .join("");
    body.scrollTop = body.scrollHeight;
  }
  function renderCommandChips() {
    const root = $("#cmd-list");
    if (!root) return;
    const query = (state.cmdQuery || "").trim().toLowerCase();
    const allChips = [
      ["/agy-status", "Provider status", "Active transport, model count, agy path, overrides, sync and orchestrator."],
      ["/agy-usage", "Quota and usage", "Quota bars per bucket plus open-session stats."],
      ["/agy-stats", "Session stats", "Context, tokens, cache and equivalent API cost."],
      ["/agy-mode acp", "Switch to ACP", "Argument: direct or acp. With no argument it toggles."],
      ["/agy-task next direct->acp", "Next-task handoff", "Assign a plan to next task: next|session + off, direct, acp or handoff."],
      ["/agy-sync cli", "Sync CLI store", "off, cli, app or all — starts/restarts the watcher."],
      ["/agy-sync overwrite on", "Overwrite mirrors", "Antigravity wins on conflict; stores remain read-only."],
      ["/agy-quota", "Post quota notices", "Posts compact display-only notices to chat (resume:false)."],
      ["/agy-update check", "Check updates", "Checks releases; download/install/rollback/notes/status also work."],
      ["/agy-update notes", "Release notes", "Lists recent GitHub releases."],
      ["/agy-reload", "Reload models", "Re-discover models and limits from agy acp."],
      ["/agy-import", "Import sessions", "Loads Antigravity CLI and App/IDE conversations."],
      ["/agy-ui", "UI settings", "TUI preferences overview."],
      ["/agy-sidebar", "Sidebar block", "Toggle sidebar limits block (TUI-only)."],
      ["/agy-intro", "Removed in v0.5.1", "Try it to see: the intro is automatic after install/update only."],
      ["help", "Help", "Lists available commands."],
    ];
    const rank = ([cmd, title, desc]) => {
      if (cmd.toLowerCase().includes(query)) return 0;
      if (title.toLowerCase().includes(query)) return 1;
      if (desc.toLowerCase().includes(query)) return 2;
      return 3;
    };
    const chips = query
      ? allChips.filter(([cmd, title, desc]) => `${cmd} ${title} ${desc}`.toLowerCase().includes(query)).sort((a, b) => rank(a) - rank(b))
      : allChips;
    const selected = chips.find(([cmd]) => cmd === state.cmdExample) || chips[0];
    root.innerHTML = chips
      .map(([cmd, title, desc]) => `<button type="button" class="cmd-chip ${selected && selected[0] === cmd ? "active" : ""}" data-action="tui-chip" data-cmd="${esc(cmd)}" data-title="${esc(title)}" data-desc="${esc(desc)}">${esc(cmd)}</button>`)
      .join("") || `<div class="palette-empty">No commands match.</div>`;
    const detail = $("#cmd-detail");
    if (detail) {
      if (selected) {
        detail.innerHTML = `<b>${esc(selected[1])}</b><br><code>${esc(selected[0])}</code><br>${esc(selected[2])}`;
      } else {
        detail.textContent = "No commands match. Try another search.";
      }
    }
  }

  // ---------- Delegation chain ----------
  function selectedDelegationModel() {
    const key = state.delegation.model;
    return DELEGATION_MODELS.find(([id]) => id === key) || DELEGATION_MODELS[0];
  }
  function usedArtifacts() {
    const done = [];
    for (let i = 0; i < state.delegation.completed; i++) {
      const artifact = DELEGATION_STEPS[i]?.artifact;
      if (artifact) done.push(artifact);
    }
    return done;
  }
  function renderDelegation() {
    const d = state.delegation;
    const chain = $("#delegation-chain");
    if (!chain) return;
    const [modelId, modelLabel] = selectedDelegationModel();
    chain.innerHTML = DELEGATION_STEPS.map((step, index) => {
      const status = index < d.completed ? "done" : index === d.completed && d.completed < DELEGATION_STEPS.length ? "active" : "";
      const model = step.modelKey ? modelLabel : step.model;
      return `<div class="hop ${status}" data-hop="${step.hop}"><div class="n">HOP ${step.hop}${status === "done" ? " · DONE" : status === "active" ? " · NOW" : ""}</div><div class="role">${esc(step.actor)}</div><div class="model">${esc(model)}</div><div class="model">${esc(step.title)}</div></div>`;
    }).join("");
    const log = $("#delegation-log");
    if (log) {
      let lines = `<div class="dlog dim">$ chain ready — 5 hops: OpenCode → Antigravity → OpenCode → Antigravity → OpenCode</div>`;
      for (let i = 0; i < d.completed; i++) {
        const step = DELEGATION_STEPS[i];
        lines += `<div class="dlog"><b>[hop ${step.hop} · ${esc(step.actor)}${step.modelKey ? ` · ${esc(modelLabel)}` : ""}]</b> ${esc(step.title)}</div>`;
        for (const line of step.logs) lines += `<div class="dlog">  ${esc(line.replace("<selected>", modelId))}</div>`;
      }
      if (d.completed >= DELEGATION_STEPS.length) lines += `<div class="dlog ok">✓ Chain complete — 119.4 s total in the live test. Every Antigravity call returned status SUCCESS.</div>`;
      else if (d.completed === 0) lines += `<div class="dlog dim">Press “Run chain” or “Step” to run the next hop. Everything here is simulated; in the live test the workspace contained SPEC.md, HOP3_TASK.md and index.html (32.7 KB).</div>`;
      else lines += `<div class="dlog dim">… waiting for hop ${d.completed + 1} (${esc(DELEGATION_STEPS[d.completed].actor)})</div>`;
      log.innerHTML = lines;
      log.scrollTop = log.scrollHeight;
    }
    const doneArtifacts = usedArtifacts();
    const artifactsRoot = $("#delegation-artifacts");
    if (artifactsRoot) {
      const names = ["SPEC.md", "HOP3_TASK.md", "index.html"];
      artifactsRoot.innerHTML = names
        .map((name) => {
          const available = doneArtifacts.includes(name);
          return `<button type="button" class="artifact-btn ${d.previewName === name ? "active" : ""}" data-action="artifact-select" data-artifact="${name}" ${available ? "" : "disabled"}>${esc(name)}${available ? "" : " (locked)"}</button>`;
        })
        .join("");
    }
    const preview = $("#artifact-preview");
    if (preview) {
      if (doneArtifacts.includes(d.previewName) && ARTIFACTS[d.previewName]) preview.textContent = ARTIFACTS[d.previewName];
      else preview.textContent = d.completed === 0 ? "Run hop 2 to unlock SPEC.md, hop 3 for HOP3_TASK.md and hop 4 for index.html." : "Choose an unlocked artifact above.";
    }
    const game = $("#delegation-game");
    if (game) {
      const unlocked = d.completed >= 4;
      game.innerHTML = unlocked
        ? `<a class="btn primary play-game" href="demo/minecraft.html" target="_blank" rel="noreferrer">▶ Play the generated Minecraft-like demo</a><span class="panel-hint">32.7 KB · offline · zero external requests</span>`
        : `<span class="btn play-game disabled" aria-disabled="true">Play the generated game — unlock at hop 4</span>`;
    }
    const stepBtn = $("#delegation-step-btn");
    const playBtn = $("#delegation-play-btn");
    if (stepBtn) stepBtn.disabled = d.playing || d.completed >= DELEGATION_STEPS.length;
    if (playBtn) {
      playBtn.disabled = d.completed >= DELEGATION_STEPS.length;
      playBtn.textContent = d.playing ? "Pause" : d.completed > 0 && d.completed < DELEGATION_STEPS.length ? "Resume chain" : "Run chain";
    }
    const modelSelect = $("#delegation-model");
    if (modelSelect && modelSelect.value !== d.model) modelSelect.value = d.model;
    const counter = $("#delegation-counter");
    if (counter) counter.textContent = `${d.completed} / ${DELEGATION_STEPS.length} hops`;
  }
  function clearDelegationTimer() {
    if (state.delegation.timer) {
      clearTimeout(state.delegation.timer);
      state.delegation.timer = null;
    }
  }
  function stepDelegation() {
    const d = state.delegation;
    if (d.completed >= DELEGATION_STEPS.length) {
      d.playing = false;
      renderDelegation();
      return false;
    }
    d.completed += 1;
    const step = DELEGATION_STEPS[d.completed - 1];
    if (step.artifact) d.previewName = step.artifact;
    if (d.completed >= 4 && !usedArtifacts().includes(d.previewName)) d.previewName = "index.html";
    if (d.completed >= 4) d.previewName = d.completed === 4 ? "index.html" : d.previewName;
    if (d.completed >= DELEGATION_STEPS.length) {
      d.playing = false;
      clearDelegationTimer();
      toast("success", "Delegation chain", "5-hop chain complete — index.html unlocked. Play the generated game below.");
    }
    renderDelegation();
    return d.completed < DELEGATION_STEPS.length;
  }
  function playDelegation() {
    const d = state.delegation;
    if (d.playing) {
      d.playing = false;
      clearDelegationTimer();
      renderDelegation();
      return;
    }
    if (d.completed >= DELEGATION_STEPS.length) return;
    d.playing = true;
    renderDelegation();
    const tick = () => {
      if (!d.playing) return;
      const more = stepDelegation();
      if (!more) {
        d.playing = false;
        renderDelegation();
        return;
      }
      d.timer = setTimeout(tick, 1100);
    };
    d.timer = setTimeout(tick, 350);
  }
  function resetDelegation(keepModel) {
    const d = state.delegation;
    clearDelegationTimer();
    const model = d.model;
    d.completed = 0;
    d.playing = false;
    d.previewName = "index.html";
    d.timer = null;
    if (!keepModel) d.model = "gemini-helium-low";
    renderDelegation();
  }

  // ---------- Install configurator ----------
  function buildInstallCommand() {
    const i = state.install;
    const cfg = i.configDir.trim().replace(/[\r\n]/g, " ");
    const psQuote = (v) => `'${String(v).replace(/'/g, "''")}'`;
    const shQuote = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
    const winFlags = `${cfg ? ` --config-dir "${cfg.replace(/"/g, '\\"')}"` : ""}${i.transport !== "current" ? ` --transport ${i.transport}` : ""}`;
    const unixFlags = `${cfg ? ` --config-dir ${shQuote(cfg)}` : ""}${i.transport !== "current" ? ` --transport ${i.transport}` : ""}`;
    if (i.method === "online") {
      if (i.os === "windows") {
        const env = [];
        if (i.transport !== "current") env.push(`$env:ATOOL_TRANSPORT=${psQuote(i.transport)}`);
        if (cfg) env.push(`$env:ATOOL_CONFIG_DIR=${psQuote(cfg)}`);
        if (env.length === 0) {
          return `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://jx-0-rx.github.io/ATool/install-online.ps1 | iex"`;
        }
        const body = `${env.join("; ")}; irm https://jx-0-rx.github.io/ATool/install-online.ps1 | iex`;
        return `powershell -NoProfile -ExecutionPolicy Bypass -Command '${body.replace(/'/g, "''")}'`;
      }
      const env = [];
      if (i.transport !== "current") env.push(`ATOOL_TRANSPORT=${i.transport}`);
      if (cfg) env.push(`ATOOL_CONFIG_DIR=${shQuote(cfg)}`);
      return `curl -fsSL https://jx-0-rx.github.io/ATool/install-online.sh | ${env.length ? env.join(" ") + " " : ""}bash`;
    }
    if (i.method === "git") {
      return `git clone https://github.com/jx-0-rx/ATool.git\ncd ATool\nnode install.mjs install${i.os === "windows" ? winFlags : unixFlags}`;
    }
    if (i.os === "windows") {
      return `Invoke-WebRequest https://github.com/jx-0-rx/ATool/releases/latest/download/ATool.zip -OutFile ATool.zip\nInvoke-WebRequest https://github.com/jx-0-rx/ATool/releases/latest/download/ATool-v0.5.2.sha256 -OutFile ATool-v0.5.2.sha256\n$expected = ((Get-Content ATool-v0.5.2.sha256 | Select-String 'ATool.zip').Line -split '\\s+')[0]\nif ((Get-FileHash ATool.zip -Algorithm SHA256).Hash -ne $expected.ToUpper()) { throw 'ATool.zip checksum mismatch' }\nExpand-Archive ATool.zip -DestinationPath ATool -Force\ncd ATool\nnode install.mjs install${winFlags}`;
    }
    const hashCheck = i.os === "macos"
      ? "grep 'ATool.tar.gz' ATool-v0.5.2.sha256 | shasum -a 256 -c -"
      : "grep 'ATool.tar.gz' ATool-v0.5.2.sha256 | sha256sum -c -";
    return `curl -fL -O https://github.com/jx-0-rx/ATool/releases/latest/download/ATool.tar.gz\ncurl -fL -O https://github.com/jx-0-rx/ATool/releases/latest/download/ATool-v0.5.2.sha256\n${hashCheck}\nmkdir -p ATool\ntar -xzf ATool.tar.gz -C ATool\ncd ATool\nnode install.mjs install${unixFlags}`;
  }
  function renderInstallCode() {
    const code = $("#install-code");
    if (code) code.textContent = buildInstallCommand();
    const note = $("#install-transport-note");
    if (note) {
      const i = state.install;
      const hasOnlineOptions = i.transport !== "current" || i.configDir.trim() !== "";
      note.textContent =
        i.method === "online"
          ? hasOnlineOptions
            ? `The one-line script receives your choices as environment variables (${[i.transport !== "current" ? `ATOOL_TRANSPORT=${i.transport}` : "", i.configDir.trim() ? "ATOOL_CONFIG_DIR" : ""].filter(Boolean).join(" + ")}), so this exact command installs with those options. Change the transport later with /agy-mode or the Desktop pill.`
            : "The one-line installer needs no flags. Pick a transport or custom config directory to pass them as environment variables, or change the mode later with /agy-mode or the Desktop pill."
          : i.transport === "acp"
            ? "Installs with ACP as the saved default transport. Direct remains available anytime from the pill or /agy-mode."
            : i.transport === "direct"
              ? "Direct is not ToS-compliant with Antigravity OAuth. Prefer ACP or an official Gemini API key."
              : "Keeps your existing transport (Direct by default on a fresh install).";
    }
  }
  function renderInstall() {
    const i = state.install;
    const mark = (selector, attr, value) => {
      $$(selector).forEach((el) => {
        const active = el.dataset[attr] === value;
        el.classList.toggle("active", active);
        el.setAttribute("aria-pressed", active ? "true" : "false");
      });
    };
    mark("[data-os]", "os", i.os);
    mark("[data-method]", "method", i.method);
    mark("[data-transport]", "transport", i.transport);
    const input = $("#install-config-dir");
    if (input && document.activeElement !== input) input.value = i.configDir;
    renderInstallCode();
    $$("[data-check]").forEach((box) => {
      const done = i.checklist[box.dataset.check] === true;
      box.checked = done;
      const row = box.closest(".check-item");
      if (row) row.classList.toggle("done", done);
    });
  }

  // ---------- Full render ----------
  function renderAll() {
    applyTheme();
    renderDemoMode();
    renderTabs();
    renderTitlebar();
    renderComposer();
    renderPopover();
    renderChat();
    renderHome();
    renderPanel();
    renderSettings();
    renderPalette();
    renderTour();
    renderTerminal();
    renderCommandChips();
    renderDelegation();
    renderInstall();
    renderHero();
    const demoWindow = $("#demo-window");
    if (demoWindow) demoWindow.classList.toggle("density-compact", state.prefs.density === "compact");
    savePersisted();
    maybeStartRealUi();
  }

  function resetDemo() {
    clearDelegationTimer();
    const theme = state.theme;
    const demoMode = state.demoMode;
    const labClient = state.labClient;
    state = defaultState();
    state.theme = theme;
    state.demoMode = demoMode;
    state.labClient = labClient;
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {}
    initTerminal();
    renderAll();
    toast("info", "Demo reset", "All simulated state is back to defaults. Preferences were reset too.");
  }

  // ---------- Copy helper ----------
  async function copyText(text, btn) {
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        ok = document.execCommand("copy");
        document.body.removeChild(area);
      } catch {}
    }
    if (btn) {
      const prev = btn.dataset.prevLabel || btn.textContent;
      btn.dataset.prevLabel = prev;
      btn.textContent = ok ? "Copied" : "Select & copy";
      setTimeout(() => {
        if (btn.dataset.prevLabel) btn.textContent = btn.dataset.prevLabel;
      }, 1400);
    }
  }

  // ---------- Action map ----------
  const ACTIONS = {
    "toggle-theme": () => toggleTheme(),
    "demo-mode": (d) => setDemoMode(d.mode),
    "real-demo-reset": () => resetRealDemo(),
    "real-demo-fullscreen": () => toggleRealFullscreen(),
    "lab-client": (d) => setLabClient(d.client),
    "lab-start-menu": () => {
      state.startMenuOpen = !state.startMenuOpen;
      syncLabVisibility();
    },
    "lab-cli-new": () => submitCliInput("/new"),
    "lab-cli-prompt": (d) => submitCliInput(d.prompt || ""),
    "lab-cli-chip": (d) => submitCliInput(d.cmd || ""),
    "lab-cli-session": (d) => selectCliSession(d.session || ""),
    "android-open-session": (d) => openAndroidSession(d.id || ""),
    "android-back-home": () => {
      labAndroid.pollToken += 1;
      labAndroid.busy = false;
      closeAndroidSheet();
      setAndroidView("home");
      updateAndroidSessionHeader();
      refreshAndroidSessions();
    },
    "android-new-session": () => newAndroidSession(),
    "android-toggle-search": () => {
      labAndroid.searchOpen = !labAndroid.searchOpen;
      if (!labAndroid.searchOpen) labAndroid.query = "";
      renderAndroidHome();
      if (labAndroid.searchOpen) {
        const input = $("#android-search-input");
        if (input) {
          try { input.focus(); } catch {}
        }
      }
    },
    "android-toggle-menu": () => {
      labAndroid.sheet = labAndroid.sheet === "menu" ? null : "menu";
      renderAndroidSheet();
    },
    "android-refresh-sessions": () => {
      labAndroid.sheet = null;
      renderAndroidSheet();
      refreshAndroidSessions().then(() => showAndroidToast("Sessions refreshed"));
    },
    "android-settings": () => {
      labAndroid.sheet = "settings";
      renderAndroidSheet();
    },
    "android-server-picker": () => {
      labAndroid.sheet = "server";
      renderAndroidSheet();
    },
    "android-filter-project": (d) => {
      labAndroid.projectFilter = ["all", "atool-workspace", "voxel-sandbox"].includes(d.project) ? d.project : "all";
      labAndroid.sheet = null;
      renderAndroidHome();
      renderAndroidSheet();
    },
    "android-catchup": () => {
      labAndroid.sheet = "catchup";
      renderAndroidSheet();
    },
    "android-catchup-open": (d) => {
      labAndroid.sheet = null;
      openAndroidSession(d.id || "");
    },
    "android-catchup-clear": () => {
      labAndroid.unread = new Set();
      labAndroid.sheet = null;
      renderAndroidHome();
      renderAndroidSheet();
      showAndroidToast("All caught up.");
    },
    "android-theme": (d) => {
      labAndroid.theme = d.theme === "light" ? "light" : "dark";
      const app = $("#android-app");
      if (app) app.dataset.theme = labAndroid.theme;
      renderAndroidSheet();
    },
    "android-session-menu": () => {
      labAndroid.sheet = "session-menu";
      renderAndroidSheet();
    },
    "android-refresh-session": () => {
      labAndroid.sheet = null;
      renderAndroidSheet();
      refreshAndroidCurrentSession().then(() => showAndroidToast("Session refreshed"));
    },
    "android-close-sheet": () => closeAndroidSheet(),
    "android-call": () => {
      if (!labAndroid.allSessions.length) {
        showAndroidToast("No sessions to call yet.");
        return;
      }
      labAndroid.sheet = "call-picker";
      renderAndroidSheet();
    },
    "android-call-start": (d) => {
      const id = d.id || labAndroid.currentSession;
      if (id) androidStartCall(id);
    },
    "android-call-toggle": () => {
      labAndroid.callActive = !labAndroid.callActive;
      renderAndroidSheet();
    },
    "android-call-end": () => {
      stopAndroidCallTimer();
      labAndroid.sheet = null;
      renderAndroidSheet();
      showAndroidToast("Call ended (visual mock only).");
    },
    "android-attach": () => {
      const input = $("#android-file-input");
      if (input) input.click();
    },
    "android-attach-clear": () => {
      labAndroid.attachment = null;
      updateAndroidComposer();
    },
    "android-mic": () => androidDictate(),
    "android-copy-code": (d, el) => {
      const code = el.closest(".and-code")?.querySelector("code")?.textContent || "";
      copyPlainText(code).then((ok) => showAndroidToast(ok ? "Copied code." : "Couldn't copy code."));
    },
    "android-copy-message": (d, el) => {
      copyPlainText(el.dataset.copy || "").then((ok) => showAndroidToast(ok ? "Copied response." : "Couldn't copy response."));
    },
    "hero-mode": (d) => {
      state.heroMode = d.mode;
      renderHero();
    },
    "start-tour": () => startTour(),
    "tour-run": () => runTourStep(),
    "tour-next": () => advanceTour(),
    "tour-skip": () => skipTour(),
    "reset-demo": () => resetDemo(),
    "demo-tab": (d) => {
      state.tab = d.tab === "home" ? "home" : "session";
      state.popoverOpen = false;
      renderAll();
    },
    "titlebar-pill": () => handleTitlebarPill(),
    "toggle-popover": () => {
      if (state.prefs.composerPlacement === "hidden") {
        toast("info", "Composer control", "The composer control is hidden in Settings → Composer control.");
        return;
      }
      state.tab = "session";
      state.popoverOpen = !state.popoverOpen;
      renderAll();
    },
    "mode-set": (d) => {
      setMode(d.mode);
      renderAll();
    },
    "task-flip": () => {
      const plan = activePlan();
      if (!plan) {
        toast("info", "ATool task plan", "No active session task plan to flip. Use the Task plan card to assign one.");
        return;
      }
      state.task.plan = FLIP_PLANS[plan] || plan;
      toast("success", "ATool task plan", `Task plan flipped to ${PLAN_LABELS[state.task.plan]} (effective ${MODE_LABELS[effectiveMode()]}).`);
      renderAll();
    },
    "task-clear": () => {
      state.task.plan = "";
      toast("info", "ATool task plan", `Task override cleared. Global mode is ${MODE_LABELS[state.mode]}.`);
      renderAll();
    },
    "task-target": (d) => {
      state.task.target = d.target === "next" ? "next" : "session";
      renderAll();
    },
    "task-plan": (d) => applyTaskPlan(d.plan, state.task.target),
    "sync-scope": (d) => setSyncScope(d.scope),
    "toggle-overwrite": () => {
      setSyncOverwrite(!state.sync.overwrite, false);
      renderAll();
    },
    "simulate-sync-edit": () => simulateSyncEdit(),
    "load-sessions": () => {
      state.sync.sessionsLoaded = true;
      toast("success", "Antigravity sessions", "Loaded 5 recent conversations from CLI and App/IDE stores (read-only).");
      renderAll();
    },
    "import-session": (d) => importConversation(d.id),
    "refresh-demo": () => refreshDemo(),
    "reload-models": () => reloadModels(),
    "open-settings": () => {
      state.settingsOpen = true;
      state.paletteOpen = false;
      state.popoverOpen = false;
      renderAll();
    },
    "close-settings": () => {
      state.settingsOpen = false;
      renderAll();
    },
    "open-palette": () => openPalette(),
    "close-palette": () => {
      state.paletteOpen = false;
      renderAll();
    },
    "palette-pick": (d) => palettePick(d.entry),
    "set-pref": (d) => setPref(d.pref, d.value),
    "toggle-pref": (d) => setPref(d.pref, !state.prefs[d.pref]),
    "orchestrator-save": () => saveOrchestrator(),
    "orchestrator-reset": () => resetOrchestrator(),
    "check-updates": () => checkUpdates(),
    "download-update": () => downloadUpdate(),
    "install-update": () => installUpdate(),
    "rollback-update": () => rollbackUpdate(),
    "toggle-releases": () => {
      state.updates.showReleases = !state.updates.showReleases;
      renderAll();
    },
    "select-release": (d) => {
      state.updates.selectedRelease = d.tag;
      renderAll();
    },
    "toggle-log": () => {
      state.updates.showLog = !state.updates.showLog;
      renderAll();
    },
    "uninstall-atool": () => {
      state.updates.message = "Simulation: uninstall is disabled in the browser demo.";
      toast("warning", "Uninstall ATool", "Simulation only: uninstall is disabled in the browser demo.");
      renderAll();
    },
    "post-quota": () => {
      postQuotaReport();
      renderAll();
    },
    "open-panel": () => openDemoPanel(),
    "demo-send": () => sendDemoMessage(),
    "demo-prompt": (d) => sendDemoMessage(d.prompt || ""),
    "new-task": () => newTask(),
    "delegation-step": () => stepDelegation(),
    "delegation-play": () => playDelegation(),
    "delegation-reset": () => resetDelegation(),
    "artifact-select": (d) => {
      if (usedArtifacts().includes(d.artifact)) {
        state.delegation.previewName = d.artifact;
        renderDelegation();
      }
    },
    "tui-chip": (d) => {
      state.cmdExample = d.cmd;
      renderCommandChips();
      const input = $("#tui-input");
      if (input) input.value = "";
      runTuiCommand(d.cmd);
    },
    "tui-clear": () => {
      state.terminal = [];
      renderAll();
    },
    "install-os": (d) => {
      state.install.os = ["windows", "linux", "macos"].includes(d.os) ? d.os : "windows";
      savePersisted();
      renderInstall();
    },
    "install-method": (d) => {
      state.install.method = ["online", "git", "archive"].includes(d.method) ? d.method : "online";
      savePersisted();
      renderInstall();
    },
    "install-transport": (d) => {
      state.install.transport = ["current", "acp", "direct"].includes(d.transport) ? d.transport : "current";
      savePersisted();
      renderInstall();
    },
  };

  // ---------- Event wiring ----------
  function handleClick(event) {
    const demoOpen = event.target.closest("[data-demo-open]");
    if (demoOpen) {
      event.preventDefault();
      setDemoMode(demoOpen.dataset.demoOpen === "sim" ? "sim" : "real");
      const section = $("#demo");
      if (section) {
        try {
          section.scrollIntoView({ block: "start", behavior: "smooth" });
        } catch {}
      }
      return;
    }
    const copyBtn = event.target.closest("[data-copy]");
    if (copyBtn) {
      const target = document.getElementById(copyBtn.dataset.copy);
      if (target) copyText(target.textContent.trim(), copyBtn);
      return;
    }
    const actionEl = event.target.closest("[data-action]");
    const action = actionEl ? actionEl.dataset.action : "";
    if (state.startMenuOpen && action !== "lab-start-menu") {
      state.startMenuOpen = false;
      syncLabVisibility();
    }
    const insidePopover = Boolean(event.target.closest("#quota-popover"));
    if (state.popoverOpen && !insidePopover && action !== "toggle-popover") {
      state.popoverOpen = false;
      renderAll();
    }
    if (!actionEl) {
      const settingsOverlay = event.target.closest("#settings-modal");
      if (settingsOverlay && event.target === settingsOverlay) {
        state.settingsOpen = false;
        renderAll();
        return;
      }
      const paletteOverlay = event.target.closest("#palette-modal");
      if (paletteOverlay && event.target === paletteOverlay) {
        state.paletteOpen = false;
        renderAll();
        return;
      }
      return;
    }
    if (actionEl.disabled) return;
    if (action === "preserve") return;
    event.preventDefault();
    const handler = ACTIONS[action];
    if (handler) handler({ ...actionEl.dataset }, actionEl, event);
  }

  function handleChange(event) {
    const el = event.target;
    if (el.id === "android-file-input") {
      const file = el.files && el.files[0];
      if (file) {
        labAndroid.attachment = { name: file.name, type: file.type || "" };
        updateAndroidComposer();
        showAndroidToast(`Attached ${file.name} (mock prompt only).`);
      }
      el.value = "";
      return;
    }
    if (el.matches("[data-orch-field]")) {
      const field = el.dataset.orchField;
      const value = el.value;
      const draft = state.orch.draft;
      draft[field] = value;
      if (field === "plannerModel" || field === "executorModel") {
        const model = ORCHESTRATOR_MODELS.find((m) => m.id === value);
        const effortField = field === "plannerModel" ? "plannerEffort" : "executorEffort";
        draft[effortField] = model ? (model.efforts.includes("medium") ? "medium" : model.efforts[0]) : "";
      }
      renderAll();
      const again = document.querySelector(`[data-orch-field="${field}"]`);
      if (again) {
        try {
          again.focus();
        } catch {}
      }
      return;
    }
    if (el.id === "delegation-model") {
      state.delegation.model = el.value;
      resetDelegation(true);
      return;
    }
    if (el.matches("[data-check]")) {
      state.install.checklist[el.dataset.check] = el.checked;
      savePersisted();
      renderInstall();
      return;
    }
  }

  function handleInput(event) {
    const el = event.target;
    if (el.id === "cli-input") {
      labCli.historyIndex = labCli.history.length;
      return;
    }
    if (el.id === "android-search-input") {
      labAndroid.query = el.value.slice(0, 80);
      renderAndroidHome();
      return;
    }
    if (el.id === "android-input") {
      labAndroid.draftPrompt = el.value;
      updateAndroidComposer();
      return;
    }
    if (el.id === "palette-search") {
      state.paletteQuery = el.value;
      renderPaletteList();
      return;
    }
    if (el.id === "install-config-dir") {
      state.install.configDir = el.value.slice(0, 160);
      renderInstallCode();
      savePersisted();
      return;
    }
    if (el.id === "cmd-search") {
      state.cmdQuery = el.value;
      state.cmdExample = "";
      renderCommandChips();
    }
  }

  function handleSubmit(event) {
    if (event.target.id === "android-form") {
      event.preventDefault();
      submitAndroidComposer();
      return;
    }
    if (event.target.id === "cli-form") {
      event.preventDefault();
      const input = $("#cli-input");
      if (!input) return;
      const value = input.value;
      input.value = "";
      if (value.trim()) submitCliInput(value);
      else focusCliInput();
      return;
    }
    if (event.target.id === "tui-form") {
      event.preventDefault();
      const input = $("#tui-input");
      if (!input) return;
      const text = input.value;
      input.value = "";
      if (text.trim()) runTuiCommand(text);
    }
  }

  function handleKeydown(event) {
    const key = event.key;
    if (event.target && event.target.id === "android-input" && key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submitAndroidComposer();
      return;
    }
    if (event.target && event.target.id === "cli-input") {
      if (key === "ArrowUp" || key === "ArrowDown") {
        if (!labCli.history.length) return;
        event.preventDefault();
        if (key === "ArrowUp") labCli.historyIndex = Math.max(0, labCli.historyIndex - 1);
        else labCli.historyIndex = Math.min(labCli.history.length, labCli.historyIndex + 1);
        const input = event.target;
        input.value = labCli.historyIndex >= labCli.history.length ? "" : labCli.history[labCli.historyIndex];
        try {
          input.setSelectionRange(input.value.length, input.value.length);
        } catch {}
        return;
      }
      if (key === "Tab") {
        const value = event.target.value;
        if (value.startsWith("/") && !/\s/.test(value)) {
          const matches = LAB_SLASH.filter((cmd) => cmd.startsWith(value.toLowerCase()));
          if (matches.length === 1) {
            event.preventDefault();
            event.target.value = `${matches[0]} `;
            return;
          }
          if (matches.length > 1) {
            event.preventDefault();
            let prefix = matches[0];
            for (const item of matches) {
              while (!item.startsWith(prefix)) prefix = prefix.slice(0, -1);
            }
            if (prefix.length > value.length) {
              event.target.value = prefix;
              return;
            }
            const root = cliTranscript();
            if (root) {
              const out = document.createElement("div");
              out.className = "cli-out";
              const line = document.createElement("div");
              line.className = "cli-line dim";
              line.textContent = matches.join("   ");
              out.appendChild(line);
              root.appendChild(out);
              cliScrollBottom();
            }
            return;
          }
        }
      }
    }
    if (key === "Escape") {
      if (labAndroid.sheet) {
        closeAndroidSheet();
        return;
      }
      if (state.startMenuOpen) {
        state.startMenuOpen = false;
        syncLabVisibility();
        return;
      }
      if (state.paletteOpen) {
        state.paletteOpen = false;
        renderAll();
        return;
      }
      if (state.settingsOpen) {
        state.settingsOpen = false;
        renderAll();
        return;
      }
      if (state.tour.active) {
        skipTour();
        return;
      }
      if (state.popoverOpen) {
        state.popoverOpen = false;
        renderAll();
        return;
      }
      if (state.delegation.playing) {
        state.delegation.playing = false;
        clearDelegationTimer();
        renderDelegation();
        return;
      }
    }
    if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === "k") {
      const active = document.activeElement;
      const demo = $("#demo-window");
      const inDemo = demo && (demo.contains(active) || demoHover);
      if (inDemo) {
        event.preventDefault();
        openPalette();
      }
    }
    if (key === "Enter" && event.target && event.target.id === "composer-input" && !event.shiftKey) {
      event.preventDefault();
      sendDemoMessage();
    }
  }

  function init() {
    loadPersisted();
    initTerminal();
    state.cmdExample = "/agy-status";
    const realReason = realDemoSupportReason();
    const narrowScreen = Boolean(window.matchMedia && window.matchMedia("(max-width: 720px)").matches);
    if (realReason) {
      realDemo.supported = false;
      realDemo.state = "blocked";
      state.demoMode = "sim";
      const blockedText = $("#real-demo-blocked-text");
      if (blockedText) blockedText.textContent = `${realReason} The lightweight simulation is the best fit here.`;
    } else {
      if (state.demoMode !== "sim") state.demoMode = "real";
      state.labClient = narrowScreen ? "remote" : "app";
    }
    document.addEventListener("click", handleClick);
    document.addEventListener("change", handleChange);
    document.addEventListener("input", handleInput);
    document.addEventListener("submit", handleSubmit);
    document.addEventListener("keydown", handleKeydown);
    document.addEventListener("fullscreenchange", updateFullscreenUi);
    window.addEventListener("message", handleBridgeMessage);
    updateRealClock();
    setInterval(updateRealClock, 30000);
    const demo = $("#demo-window");
    if (demo) {
      demo.addEventListener("mouseenter", () => {
        demoHover = true;
      });
      demo.addEventListener("mouseleave", () => {
        demoHover = false;
      });
    }
    window.addEventListener("resize", () => {
      if (state.popoverOpen) renderPopover();
    });
    const demoPanel = $("#demo-mode-real");
    if (demoPanel && "IntersectionObserver" in window) {
      realDemo.observer = new IntersectionObserver(
        (entries) => {
          realDemo.inView = entries.some((entry) => entry.isIntersecting);
          maybeStartRealUi();
        },
        { rootMargin: "350px 0px 350px 0px", threshold: 0.01 }
      );
      realDemo.observer.observe(demoPanel);
    } else {
      realDemo.inView = true;
    }
    renderAll();
    updateFullscreenUi();
    if (state.demoMode === "real" && state.labClient === "remote") setLabClient("remote");
    if (realDemo.supported) {
      const warm = () => ensureBridge();
      if ("requestIdleCallback" in window) window.requestIdleCallback(warm, { timeout: 2500 });
      else setTimeout(warm, 900);
    }
    setTimeout(() => {
      maybeStartRealUi();
    }, 90);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
