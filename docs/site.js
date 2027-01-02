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
  const VERSION = "0.6.12";

  // Public demo: no account quota or plan data is included.
  const QUOTA_GROUPS = [];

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
    { id: "demo-model-a", label: "Demo Model A", efforts: ["low", "medium", "high"] },
    { id: "demo-model-b", label: "Demo Model B", efforts: ["low", "medium", "high"] },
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
  const SESSION_MODEL = "demo-antigravity-model";
  const SESSION_MODEL_LABEL = "Demo Model";

  // Public demo: no seeded Antigravity conversations or chats.
  const CONVERSATIONS = [];

  const RELEASES = [
    { tag: "v0.6.12", version: "0.6.12", date: "2027-01-02", name: "ATool v0.6.12 - Direct mode keeps the session after hours of use", notes: "Direct renews the Antigravity token about every hour. A system keyring that did not answer, or a network not ready after sleep, no longer ends the turn asking to sign in again: ATool retries, falls back to the session in memory and reports connection problems as such. It only asks for agy login when Google rejects the session or none is saved." },
    { tag: "v0.6.11", version: "0.6.11", date: "2027-01-01", name: "ATool v0.6.11 - Signed-in MCP servers, hybrid models and safer headers", notes: "In ACP mode, Antigravity can use remote MCP servers that need a sign-in, and follows its renewal. Hybrid mode lists every model of the direct provider, secret headers stay in user variables, the gateway no longer mistakes a pasted folder for the project, and Codex opened from ATool no longer waits forever for a lost answer." },
    { tag: "v0.6.10", version: "0.6.10", date: "2027-01-01", name: "ATool v0.6.10 - Direct mode on other computers, attachments and context", notes: "Direct finds the Antigravity session wherever agy keeps it on Windows, macOS, Linux and WSL, and atool doctor says why when it cannot. Audio, video, JSON, code and files without a type reach the model in Direct and ACP. Other apps get the real context limits and images in ACP mode, changing mode keeps the history, chats that start alike no longer share a session, and ATool waits for OpenCode to load its models." },
    { tag: "v0.6.9", version: "0.6.9", date: "2026-12-31", name: "ATool v0.6.9 - Connection audit fixes, installer CDN fixes and multi-harness Visual Lab", notes: "Direct-native connections send upstream model IDs, reject expiring OAuth tokens, keep versioned base URLs and refuse non-Bearer auth. Antigravity /use no longer falls back on a lagging transcript; Claude attachments use valid ACP document blocks; agy modes/fullAccess fixed; MCP shutdown kills the whole tree; env-key persistence rolls back on failures; Pi validates mcp.json first; snapshots keep mixed template headers; in-process providers respect user providers; gateway-bridge fails closed; uninstaller removes state, backups, CODEX_CLI_PATH and env leftovers. Online installers derive the release checksum through GitHub redirects (and decode byte streams in PS 5.1). Website: Visual Lab now simulates all seven harnesses with faithful terminal/IDE UIs and a shared model state." },
    { tag: "v0.6.8", version: "0.6.8", date: "2026-12-30", name: "ATool v0.6.8 - Cross-harness fixes, security hardening, Linux/macOS support and platform simulator", notes: "Audit waves 1-6: codex/* and chatgpt/* catalogs seed synchronously so Codex models work on cold start, agy acp respawns when Antigravity switches accounts, MCP workdir confinement, secret redaction, sequential Anthropic tool blocks and Gemini schema sanitization; HTTPS + SHA-256 verified online installers and bridge-plugin rollback snapshots. Linux/macOS: the installer manages ~/.local/bin in the shell rc file, macOS discovery fallbacks, the full smoke matrix on Ubuntu/Windows/macOS, and a simulated-macOS platform simulator in CI." },
    { tag: "v0.6.7", version: "0.6.7", date: "2026-12-28", name: "ATool v0.6.7 - Modular gateway, native protocol passthrough and live local catalog", notes: "Gateway modularization with native Anthropic/Responses/Gemini passthrough and a 4x4 conformance matrix; JSONC/JSON5 local catalog fallback, snapshot diagnostics and hot reload; tolerant Hermes/OpenClaw/Pi connectors with per-model harness metadata and --mcp-roots; strict model-only Codex bridge without silent codex exec fallback; deeper 24-scenario A/B and conformance tests." },
    { tag: "v0.6.6", version: "0.6.6", date: "2026-12-28", name: "ATool v0.6.6 - Restore native Codex CLI alongside ATool", notes: "Plain codex stays native with its own config and account models; atool codex opens Codex with official models first plus OpenCode, Claude Agent and Antigravity models without changing Codex config or catalog; temporary v0.6.5 base-config patch restored automatically." },
    { tag: "v0.6.5", version: "0.6.5", date: "2026-12-28", name: "ATool v0.6.5 - Hermes Agent, OpenClaw and Pi: every ATool model, direct HTTPS, hybrid gateway and MCP delegation", notes: "Hermes Agent, OpenClaw and Pi get native provider configs from the live ATool catalog. --direct uses OpenCode Go/Console over HTTPS with no localhost and keeps the API key in the user environment variable; --hybrid adds a local gateway provider for Claude Agent, Codex, Antigravity and other OpenCode providers; atool refresh updates models and credentials; --delegate installs the hardened stdio MCP server with opencode_delegate, claude_code_delegate, antigravity_delegate and codex_delegate without an ATool port. Security hardening covers private backups and permission tokens, unauthenticated /health metadata, env-var key naming and MCP workdir confinement." },
    { tag: "v0.6.4", version: "0.6.4", date: "2026-12-27", name: "ATool v0.6.4 - Desktop apps, /use in Claude and Antigravity, /atool-* commands and direct release installers", notes: "Claude Code, the Claude app and Remote Control get /use and a model menu for OpenCode and Antigravity models; the Codex app menu lists them on Windows; Antigravity chat gets /use and the All providers panel. Commands are renamed to /atool-* (old /agy-* names remain aliases) and the Ctrl+P palette group is ATool. Every release attaches the installers directly (ATool-Setup.exe, install.cmd, install-online.ps1, install-online.sh, atool-bootstrap.mjs) and installation works without agy, which is optional and only needed for Antigravity models in other apps. The intro opens once ever, is available in all four apps and includes a Star ATool shortcut." },
    { tag: "v0.6.3", version: "0.6.3", date: "2026-12-26", name: "ATool v0.6.3 - Installer, CLI and updater fixes", notes: "Keeps every entry of the Windows user PATH, starts atool from user folders with accents, runs npm shims next to a node.exe, returns the exit code of atool launch, stops oversized downloads early and never removes your own files on uninstall." },
    { tag: "v0.6.2", version: "0.6.2", date: "2026-12-26", name: "ATool v0.6.2 - Symlinked CLI entrypoint fix", notes: "Fixes atool and install.mjs when invoked through symlinked directories (such as macOS /var -> /private/var or symlinked config folders). Includes everything from v0.6.1: unified atool CLI, Node-only bootstrap, pure-JS archive extraction, desktop-bundled CLI discovery and the v0.6.0 review fixes." },
    { tag: "v0.6.1", version: "0.6.1", date: "2026-12-26", name: "ATool v0.6.1 - Unified atool CLI, Node-only bootstrap and desktop app discovery", notes: "One CLI to install, update with SHA-256 verification and rollback, diagnose, launch and manage ATool across OpenCode, Antigravity, Claude Code and Codex. Pure-JS ZIP/TAR.GZ extraction with no PowerShell/tar/unzip requirement, `atool` command shortcut, desktop-bundled CLI discovery (OpenCode Desktop, Claude Desktop, Codex App, Antigravity 2.0/IDE), plus the v0.6.0 security, streaming and concurrency fixes." },
    { tag: "v0.6.0", version: "0.6.0", date: "2026-12-26", name: "ATool v0.6.0 - Shared models and conversations across four apps", notes: "OpenCode, Claude Code, Codex and Antigravity can read, message, copy, export/import and sync each other's conversations (about 2 seconds per reply, no model call), use each other's models, and launch Claude Code or Codex without a localhost server. ACP is the default; Direct is opt-in. Windows, Linux and macOS." },
    { tag: "v0.5.6", version: "0.5.6", date: "2026-12-22", name: "ATool v0.5.6 - Live update rechecks while the TUI stays open", notes: "The TUI now rechecks GitHub for releases every 5 minutes while it stays open, automatically downloads and verifies new releases with a toast notification, and triggers the same auto-download when opening the update center. Install remains explicit via /agy-update." },
    { tag: "v0.5.5", version: "0.5.5", date: "2026-12-22", name: "ATool v0.5.5 - Legacy runtime cleanup", notes: "Removes the legacy native ACP provider code and dead compatibility helpers, shrinks the Direct runtime bundle, keeps installer migration for old file:// entries and updates the TUI provider references." },
    { tag: "v0.5.4", version: "0.5.4", date: "2026-12-22", name: "ATool v0.5.4 - Claude Direct fix and reliable automatic updates", notes: "Removes an injected Claude system-instruction paragraph that caused HTTP 429 RESOURCE_EXHAUSTED in Direct mode even with available Claude/GPT quota; includes reliable startup update checks and the official-only OpenCode Visual Lab." },
    { tag: "v0.5.3", version: "0.5.3", date: "2026-12-22", name: "ATool v0.5.3 - Reliable automatic update downloads and official OpenCode Visual Lab", notes: "TUI startup always refreshes release info so Auto-download updates finds releases published after the previous cache check, retries downloadUpdate during cold starts, and the website Visual Lab shows only the official OpenCode UI with empty private demo fixtures." },
    { tag: "v0.5.2", version: "0.5.2", date: "2026-12-22", name: "ATool v0.5.2 - Dynamic Antigravity CLI detection, interactive site and Real UI Beta demo", notes: "Detects the installed agy version and embedded client build (cl) for /agy-status, welcome intro, Desktop surfaces and Direct/model-catalog User-Agent headers; interactive website with lightweight simulation and the in-browser Real UI Beta demo." },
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
    { key: "quotaPrecision", group: "Quota display", title: "Quota precision", desc: "One decimal or whole numbers.", keywords: "quota precision decimal whole percent", choices: [["one", "1 decimal"], ["whole", "Whole"]] },
    { key: "showDisabledBuckets", group: "Quota display", title: "Disabled buckets", desc: "List quota buckets disabled on the current plan.", keywords: "disabled buckets quota plan" },
    { key: "autoRefresh", group: "Refresh", title: "Auto-refresh", desc: "Refresh limits and status on a timer and after turns.", keywords: "refresh polling timer auto" },
    { key: "refreshIntervalSec", group: "Refresh", title: "Refresh interval", desc: "How often auto-refresh runs.", keywords: "refresh interval timer 15 30 60 120 300", choices: [["15", "15s"], ["30", "30s"], ["60", "60s"], ["120", "2m"], ["300", "5m"]] },
    { key: "showPanelSession", group: "ATool panel", title: "Panel: This session", desc: "Show the open session usage and cost card.", keywords: "panel session context tokens cost" },
    { key: "showPanelProvider", group: "ATool panel", title: "Panel: Provider status", desc: "Show the model catalog and agy runtime card.", keywords: "panel provider status models" },
    { key: "showPanelUpdates", group: "ATool panel", title: "Panel: Updates", desc: "Show version, rollback and release checks.", keywords: "panel updates releases" },
  ];

  const HERO_MODES = {
    apps: {
      name: "All four apps",
      badge: ["v0.6.12", "success"],
      text: "ATool is the local hub for OpenCode, Antigravity 2.0/CLI/IDE, Claude Code/Claude app, Codex/Codex app, Hermes Agent, OpenClaw and Pi. Shared models and conversations, every ATool model in the three agent apps (direct HTTPS without localhost or hybrid gateway, MCP delegation), /use in Claude and Antigravity, the Codex app menu, the ATool Providers panel, quota/cost/updates and installers from GitHub Releases. Node.js 18+ is the only hard requirement; agy is optional.",
      link: "#architecture",
    },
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
- model: "<selected>"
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
      model: "OpenCode Demo Model",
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
      model: "OpenCode Demo Model",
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
      model: "OpenCode Demo Model",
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
    ["demo-model-a-low", "Demo Model A · Low"],
    ["demo-model-a-medium", "Demo Model A · Medium"],
    ["demo-model-a-high", "Demo Model A · High"],
    ["demo-model-b-medium", "Demo Model B · Medium"],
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
      text: "The inline control opens its popover directly above the button (centered on it, not fixed to a screen corner). It shows mode, task override and actions.",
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
      text: "The Antigravity sessions card can read recent CLI and App/IDE conversations and import them. This public demo ships with no conversations, so Load sessions shows an empty state instead of personal chat history.",
      run: () => {
        state.sync.sessionsLoaded = true;
        toast("info", "Antigravity sessions", "No Antigravity conversations are included in this public demo.");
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
        state.orch.draft = { plannerModel: "demo-model-a", plannerEffort: "high", executorModel: "demo-model-b", executorEffort: "high" };
        state.orch.saved = { ...state.orch.draft };
        state.updates.checked = true;
        state.updates.message = `ATool v${state.updates.available} is available (you have v${state.updates.installed}).`;
        state.updates.showReleases = true;
        state.updates.selectedRelease = "v0.6.12";
        toast("success", "ATool orchestrator", "Saved Planner Demo Model A (High) · Executor Demo Model B (High).");
      },
    },
  ];

  function defaultState() {
    return {
      prefs: { ...DEFAULT_PREFS },
      theme: "dark",
      mode: "direct",
      task: { plan: "", pending: "", target: "session" },
      sync: { scope: "off", overwrite: false, links: 0, paused: 0, sessionsLoaded: false, imported: [], lastEvent: "", lastEventKind: "" },
      orch: {
        saved: null,
        draft: { plannerModel: "", plannerEffort: "", executorModel: "", executorEffort: "" },
      },
      updates: {
        installed: VERSION,
        previous: "",
        staged: "",
        available: "0.6.12",
        checked: false,
        rollbackAvailable: false,
        selectedRelease: "v0.6.12",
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
      heroMode: "apps",
      demoMode: "real",
      labClient: "app",
      hubModel: "demo-model-a-medium",
      hubAgMode: "all",
      hubDelegate: { hermes: true, openclaw: true, pi: true },
      hubTurns: 2,
      startMenuOpen: false,
      notices: [],
      session: {
        seq: 1,
        title: "New session",
        turns: 0,
        contextTokens: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheHit: 0,
        cost: 0,
        lastCost: 0,
        // Public demo: start with no chat history.
        messages: [],
        imported: [],
      },
      lastUpdated: "just now",
      terminal: [],
      install: {
        os: "windows",
        method: "cli",
        transport: "current",
        configDir: "",
        options: { nativeOnly: false, noConnect: false, noReload: false, noCliLink: false },
        checklist: { install: false, models: false, desktop: false, settings: false, tos: false },
      },
      delegation: {
        completed: 0,
        playing: false,
        model: "demo-model-a-low",
        previewName: "index.html",
        timer: null,
      },
    };
  }

  let state = defaultState();
  let paletteEntriesCache = [];
  let demoHover = false;

  // ---------- Visual Lab: official OpenCode web UI (desktop + phone layout) ----------
  // Only the real, unmodified OpenCode V2 web UI bundle and the real ATool Rune GUI
  // plugin run here, against the in-browser mock Service Worker. The public demo
  // fixtures intentionally contain no chat history and no quota/plan data.
  const LAB_CLIENTS = {
    app: { label: "OpenCode App", task: "OpenCode App · official UI", note: "Official OpenCode Web UI · synthetic data" },
    remote: { label: "OpenCode Web · Phone", task: "OpenCode Web · phone layout", note: "Official OpenCode UI · phone width" },
    tui: { label: "OpenCode TUI", task: "OpenCode TUI · terminal simulation", note: "Lightweight simulation · shared model state" },
    claude: { label: "Claude Code", task: "Claude Code · simulation", note: "Lightweight simulation · shared model state" },
    codex: { label: "Codex", task: "Codex · simulation", note: "Lightweight simulation · shared model state" },
    antigravity: { label: "Antigravity", task: "Antigravity · simulation", note: "Lightweight simulation · shared model state" },
    hermes: { label: "Hermes Agent", task: "Hermes Agent · simulation", note: "Direct connector · simulated" },
    openclaw: { label: "OpenClaw", task: "OpenClaw · simulation", note: "Direct connector · simulated" },
    pi: { label: "Pi", task: "Pi · simulation", note: "Direct connector · simulated" },
  };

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
    frameLoaded: false,
    frameBound: false,
    inView: false,
    observer: null,
  };

  function normalizeLabClient(client) {
    return Object.prototype.hasOwnProperty.call(LAB_CLIENTS, client) ? client : "app";
  }

  function isOpenCodeClient(client) {
    return client === "app" || client === "remote";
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
      el.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    } catch {
      el.textContent = "--:--";
    }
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
    if (!isOpenCodeClient(normalizeLabClient(state.labClient))) {
      applyRealStatus("ready", "Simulation · " + LAB_CLIENTS[normalizeLabClient(state.labClient)].label);
      return;
    }
    if (!realDemo.supported || realDemo.state === "blocked") applyRealStatus("error", "Not supported");
    else if (realDemo.state === "ready") applyRealStatus("ready", "Ready · local mock backend");
    else if (realDemo.state === "error") applyRealStatus("error", "Load error");
    else if (realDemo.state === "loading") applyRealStatus("loading", "Loading OpenCode UI…");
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

    const harnessClient = !isOpenCodeClient(client);
    const showLoading = !harnessClient && realDemo.supported && realDemo.state !== "ready" && realDemo.state !== "error" && realDemo.state !== "blocked";
    const loading = $("#real-demo-loading");
    if (loading) loading.classList.toggle("hidden", !showLoading);
    const showBlocked = !harnessClient && (!realDemo.supported || realDemo.state === "error" || realDemo.state === "blocked");
    const blocked = $("#real-demo-blocked");
    if (blocked) blocked.classList.toggle("hidden", !showBlocked);
    const showFrame = realDemo.state === "ready";
    const frame = $("#real-demo-frame");
    if (frame) {
      frame.hidden = !showFrame;
      frame.style.visibility = showFrame ? "visible" : "hidden";
    }
    const harnessStage = $("#harness-stage");
    if (harnessStage) harnessStage.classList.toggle("hidden", !harnessClient);
    if (harnessClient) renderHubPanel();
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

  function cleanLegacyRealUiStorage() {
    // One-time cleanup for visitors who opened older builds of this demo. Old
    // builds seeded synthetic chats and quota; clearing saved UI tabs ensures
    // no stale session references survive in the browser. Plugin approval,
    // plugin preferences and the cached UI bundle are preserved.
    try {
      const marker = "atool-site-demo-clean-v2";
      if (localStorage.getItem(marker)) return;
      const keepPrefixes = ["plugin.srv:", "rune.plugin_trust:", "rune.dev:plugins.contributions"];
      const remove = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (!key || keepPrefixes.some((prefix) => key.startsWith(prefix))) continue;
        if (key.startsWith("opencode.") || key.startsWith("opencode.window.") || key.startsWith("rune.copies:")) remove.push(key);
      }
      for (const key of remove) localStorage.removeItem(key);
      localStorage.setItem(marker, "1");
    } catch {}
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
    const appShell = /(Inicio|Buscar sesiones|Pestañas|Nueva sesi[oó]n|New session|Habilitar el plugin|Enable the .*plugin|Welcome to ATool)/i;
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
    setRealProgress(100);
    setRealStep("real-step-ui", "done");
    setRealStep("real-step-ready", "done");
    syncLabVisibility();
    if (timedOut) realToast("The real OpenCode UI is still booting in the background. Press Reset demo if it stays blank.");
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
    showRealLoading("Registering the in-browser mock backend (Service Worker)…", 1);
    try {
      cleanLegacyRealUiStorage();
      const reg = await ensureServiceWorker();
      realDemo.registration = reg;
      setRealStep("real-step-sw", "done");
      setRealStep("real-step-ui", "active");
      setRealProgress(52);
      const label = $("#real-demo-loading-text");
      if (label) label.textContent = "Loading the official OpenCode V2 UI and ATool plugin (about 15 MB compressed on the first visit)…";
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
          if (blockedText) blockedText.textContent = "The OpenCode UI bundle could not be loaded. Check your connection and press Reset demo, or use the lightweight simulation.";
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
      if (realDemo.started) {
        const frame = $("#real-demo-frame");
        realDemo.state = "loading";
        realDemo.ready = false;
        showRealLoading("Resetting the mock backend and clearing local UI tabs…", 2);
        if (frame) frame.src = "about:blank";
        await new Promise((resolve) => setTimeout(resolve, 160));
        try {
          const remove = [];
          for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key?.startsWith("opencode.") || key?.startsWith("rune.copies:")) remove.push(key);
          }
          for (const key of remove) localStorage.removeItem(key);
        } catch {}
        setRealStep("real-step-sw", "done");
        setRealStep("real-step-ui", "active");
        setRealStep("real-step-ready", "");
        setRealProgress(56);
        const label = $("#real-demo-loading-text");
        if (label) label.textContent = "Rebooting the OpenCode UI with fresh demo state…";
        if (frame) {
          realDemo.frameLoaded = false;
          frame.src = `./demo/opencode/index.html?embed=atool-site&reset=${Date.now()}`;
        }
        syncLabVisibility();
        startRealLoadPolling();
        realToast("Demo reset: mock backend and UI tabs restored. Plugin approval stays enabled.");
      } else {
        realToast("Demo reset: mock backend state restored.");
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
    if (!isOpenCodeClient(normalizeLabClient(state.labClient))) return;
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
      maybeStartRealUi();
      setTimeout(maybeStartRealUi, 120);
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
      if (!realDemo.supported) realBtn.title = "Your browser cannot run the OpenCode UI (WebAssembly + Service Worker required).";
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

  function setLabClient(client) {
    const next = normalizeLabClient(client);
    state.labClient = next;
    state.startMenuOpen = false;
    syncLabVisibility();
    updateFullscreenUi();
    maybeStartRealUi();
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
        if (["cli", "online", "release", "git", "archive"].includes(i.method)) state.install.method = i.method;
        if (["current", "acp", "direct"].includes(i.transport)) state.install.transport = i.transport;
        if (typeof i.configDir === "string") state.install.configDir = i.configDir.slice(0, 160);
        if (i.options && typeof i.options === "object") {
          for (const key of Object.keys(state.install.options)) state.install.options[key] = i.options[key] === true;
        }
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
            options: state.install.options,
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
    if (!html) html = `<p class="panel-hint">Quota data is not included in this public demo.</p>`;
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
    const current = HERO_MODES[state.heroMode] || HERO_MODES.apps;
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
    if (content === "quota") label = pct || "";
    else if (content === "compact") label = `${mode}${task ? " task" : ""}`;
    else if (content === "full") label = `${mode}${task ? " · task" : ""}`;
    const help = `ATool · ${mode}${task ? " task" : ""} — click for status, session usage and mode`;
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
    if (prefs.titlebarContent === "quota" && pct) label = pct;
    else if (prefs.titlebarContent === "mode") label = `${mode}${task ? " task" : ""}`;
    else label = `${mode}${task ? " task" : ""}${pct ? ` · ${pct}` : ""}`;
    const tip = `ATool · ${mode} — click to ${task ? "flip the task plan" : "toggle mode"}`;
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
      meta.textContent = `ATool demo · ${MODE_LABELS[effectiveMode()]}${plan ? ` · ${PLAN_LABELS[plan]}` : ""} · public demo`;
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
    html += `</div>`;
    if (enabledBuckets().length > 0) html += `<div class="popover-section"><div class="popover-label">Limits &amp; quota</div>${quotaGroupsHtml(true)}</div>`;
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
    if (!html) html = `<div class="empty-note" style="margin:auto;text-align:center;max-width:44ch">No chat history is preloaded in this public demo. Type a message above to try the simulated composer.</div>`;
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
    root.innerHTML =
      `<div class="home-hero"><span class="panel-logo">A</span><div><h2>Home</h2><p>OpenCode home draft view (simulation)</p></div></div>` +
      `<div class="home-card">` +
      `<div class="row between"><h3>ATool <span class="badge accent">v${esc(state.updates.installed)}</span> <span class="badge success">Ready</span></h3><button type="button" class="p-btn" data-action="refresh-demo">Refresh</button></div>` +
      `<div class="row"><span class="badge ${effectiveMode() === "acp" ? "warning" : "accent"}">${MODE_LABELS[effectiveMode()]}</span><span class="panel-hint">Public demo · no chat history or quota data is preloaded</span></div>` +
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
    let html = `<div class="panel-head"><span class="panel-logo">A</span><div style="min-width:0"><h3>ATool <span class="badge accent">v${esc(updates.installed)}</span><span class="badge success">Ready</span></h3><span class="sub">OpenCode, Antigravity, Claude Code and Codex - shared models and conversations.</span></div><span class="spacer"></span><button type="button" class="p-btn" data-action="refresh-demo">Refresh</button></div><div class="panel-cards stack">`;

    // Execution mode
    let modeBody =
      `<div class="mode-row">${modeButtonsHtml()}</div>` +
      `<p class="panel-hint">Direct (OpenCode harness) · ACP (agy acp, default).</p>`;
    if (task) {
      modeBody +=
        `<div class="row wrap-row"><span class="badge warning">Task override: ${esc(PLAN_LABELS[task])}</span><span class="panel-hint">Effective mode: ${MODE_LABELS[effective]}</span></div>` +
        `<div class="panel-actions"><button type="button" class="p-btn" data-action="task-flip">Flip task plan</button><button type="button" class="p-btn ghost" data-action="task-clear">Clear override</button></div>`;
    }
    if (pending) modeBody += `<p class="panel-hint">Next task plan: ${esc(PLAN_LABELS[pending])} (applies when the next task starts).</p>`;
    html += panelCardHtml("panel-mode", "Execution mode", "Switch between Direct (OpenCode harness) and ACP (agy acp, default).", badge(MODE_LABELS[effective], effective === "acp" ? "warning" : "accent"), modeBody);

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
      if (CONVERSATIONS.length === 0) {
        sessionsBody += `<p class="panel-hint">No Antigravity conversations are included in this public demo.</p>`;
      }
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

    // Limits & quota is hidden in the public demo (no account quota data).
    if (primary) {
      html += panelCardHtml(
        "panel-quota",
        "Limits & quota",
        "Available and consumed limits reported by Antigravity.",
        badge(summaryQuotaText(), "success"),
        quotaGroupsHtml(false)
      );
    }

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
        `<div class="quota-row"><span class="left">Models</span><span class="right muted">2 demo models</span></div>` +
        `<p class="panel-hint">Demo Model · Demo Antigravity Model — generic catalog, no account-specific models</p>` +
        `<div class="quota-row"><span class="left">agy runtime</span><span class="right muted" style="font-family:var(--mono);font-size:10.5px">demo (simulated)</span></div>` +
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
        updatesBody += `<div class="log-box">2026-01-01T00:00:00Z [update] OK version=0.6.12 source=demo\n2026-01-01T00:00:00Z [mode] OK transport=direct\n2026-01-01T00:00:00Z (simulated log tail)</div>`;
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
      { id: "cmd:post-quota", group: "Commands", title: "ATool: Post quota summary to chat", desc: "Post compact quota notices into the session (same as /atool-quota)", keywords: "antigravity agy quota usage limits chat mobile remote notice", run: () => { state.paletteOpen = false; postQuotaReport(); renderAll(); } },
      { id: "cmd:intro", group: "Commands", title: "ATool: Welcome intro", desc: "Open the ATool overview and the GitHub star shortcut", keywords: "antigravity agy intro welcome overview about star github", run: () => { state.paletteOpen = false; toast("info", "Welcome to ATool", "OpenCode, Antigravity, Claude Code and Codex - shared models and conversations. ★ Star ATool on GitHub: https://github.com/jx-0-rx/ATool"); renderAll(); } },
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
    toast("success", "ATool", "Refreshed mode and provider status (simulated).");
    renderAll();
  }
  function reloadModels() {
    state.modelsReloaded = true;
    state.lastUpdated = "just now";
    toast("success", "ATool models", "Reloaded 2 demo models (simulated).");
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
    state.notices = [];
    toast("info", "ATool quota", "Quota data is not included in this public demo; nothing to post.");
    return 0;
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
  function simulatedReply(prompt, turnMode) {
    const p = prompt.toLowerCase();
    const plan = activePlan();
    if (/quota|limit|usage/.test(p)) {
      return "Quota data is intentionally not included in this public demo. No account, plan or usage information is simulated or displayed. This reply is generated locally by the browser mock.";
    }
    if (/acp|direct|transport|mode|complian|tos|terms/.test(p)) {
      return `Current effective transport: ${MODE_LABELS[turnMode]}${plan ? ` (task plan: ${PLAN_LABELS[plan]})` : ""}.\nDirect keeps OpenCode's prompt, tools, MCP, compaction and cache affinity, but using Antigravity OAuth inside OpenCode's loop is NOT ToS-compliant. ACP runs agy acp's own harness and is the supported route. Switch with the titlebar pill, the composer control, or /atool-mode acp.`;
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
      return `ATool v${u.installed} is installed${u.previous ? ` (previous v${u.previous})` : ""}. ${next}${u.rollbackAvailable ? " A rollback backup is ready." : ""}\nUse the Updates card or /atool-update to check, download, install or roll back. Updates install nothing silently.`;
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
    return `Simulation only — no model was called for “${shortPrompt}”.\nIn the real app, OpenCode would stream a response from ${SESSION_MODEL_LABEL} here${plan ? ` under the ${PLAN_LABELS[plan]} task plan` : ` using ${MODE_LABELS[turnMode]}`}. Try “Explain ACP mode”, “Show task plan”, “What is syncing?” or “Summarize this demo” for state-aware simulated answers.`;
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
      toast("success", "Guided tour complete", "You explored modes, popover, placement, task plans, the empty sessions card, sync and orchestrator/updates. Try the features freely or reset the demo any time.");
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
          : "14 live preferences, 11 palette commands, 7 panel cards, sync, orchestrator, updates and a 5-hop delegation chain — all simulated in your browser.";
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
    if (QUOTA_GROUPS.length === 0) {
      lines.push("  Quota data is not included in this public demo.");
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
    let cmd = parts[0].toLowerCase();
    // Old /agy-* names and aliases keep working.
    if (cmd.startsWith("/agy-")) cmd = "/atool-" + cmd.slice(5);
    else if (cmd.startsWith("/antigravity-")) cmd = "/atool-" + cmd.slice(13);
    cmd = ({ "/atool-task-plan": "/atool-task", "/atool-task-mode": "/atool-task", "/atool-models": "/atool-reload", "/atool-settings": "/atool-ui", "/atool-welcome": "/atool-intro" })[cmd] || cmd;
    const args = parts.slice(1);
    const arg = args.join(" ").toLowerCase();
    switch (cmd) {
      case "help":
        pushTerm("Commands: /atool-intro · /atool-mode [direct|acp] · /atool-task [next|session] <plan|off> · /atool-usage · /atool-stats", "ok");
        pushTerm("/atool-status · /atool-reload · /atool-sync [off|cli|app|all|status|overwrite on|off] · /atool-quota");
        pushTerm("/atool-update [check|status|notes|install|rollback|help] · /atool-import · /atool-providers · /atool-ui · /atool-sidebar · clear");
        pushTerm("Note: the intro opens automatically once ever; /atool-intro reopens it with the ★ Star ATool shortcut.", "dim");
        break;
      case "clear":
        state.terminal = [];
        renderAll();
        return;
      case "/atool-mode": {
        if (args[0] && ["direct", "acp"].includes(args[0].toLowerCase())) {
          setMode(args[0].toLowerCase(), true);
          pushTerm(`Mode: ${MODE_LABELS[state.mode]}${state.mode === "direct" ? " (OpenCode harness)" : " (agy acp, default)"}`, "ok");
        } else {
          setMode(state.mode === "direct" ? "acp" : "direct", true);
          pushTerm(`Mode toggled: ${MODE_LABELS[state.mode]}${state.mode === "direct" ? " (OpenCode harness)" : " (agy acp, default)"}`, "ok");
        }
        break;
      }
      case "/atool-task":
      case "/atool-task-plan": {
        let target = state.task.target || "session";
        const rest = [...args];
        if (rest[0] && ["next", "session"].includes(rest[0].toLowerCase())) {
          target = rest.shift().toLowerCase();
        }
        const planRaw = (rest[0] || "off").toLowerCase();
        const plan = TASK_PLAN_KEYS.includes(planRaw) ? planRaw : planRaw === "clear" || planRaw === "reset" ? "off" : null;
        if (!plan) {
          pushTerm(`Unknown task plan "${planRaw}". Use: off, direct, acp, direct->acp, acp->direct, direct<->acp, acp<->direct.`, "err");
          break;
        }
        if (target === "next") state.task.pending = plan === "off" ? "" : plan;
        else state.task.plan = plan === "off" ? "" : plan;
        pushTerm(`Task plan (${target}): ${PLAN_LABELS[plan]}`, "ok");
        pushTerm(taskStatusLine(), "dim");
        break;
      }
      case "/atool-direct":
      case "/atool-acp":
      case "/atool-toggle": {
        if (cmd === "/atool-toggle") setMode(state.mode === "direct" ? "acp" : "direct", true);
        else setMode(cmd === "/atool-acp" ? "acp" : "direct", true);
        pushTerm(`Global transport: ${MODE_LABELS[state.mode]} (server notice posted with resume:false)`, "ok");
        break;
      }
      case "/atool-usage": {
        for (const line of formatUsageLines()) pushTerm(line, line === "QUOTA" || line === "SESSION" ? "bar" : line.includes("disabled") ? "dim" : "");
        break;
      }
      case "/atool-stats": {
        const s = state.session;
        pushTerm(`SESSION (${s.title})`, "bar");
        pushTerm("Model: " + SESSION_MODEL + " · medium · transport " + MODE_LABELS[effectiveMode()] + (activePlan() ? ` · plan ${PLAN_LABELS[activePlan()]}` : ""));
        pushTerm(`Context: ${formatTokens(s.contextTokens)} / 1.0M tokens · ${contextPct().toFixed(2)}% used · cache hit ${s.cacheHit.toFixed(1)}%`);
        pushTerm(`Tokens: input ${formatTokens(s.inputTokens)} · output ${formatTokens(s.outputTokens)} · total ${formatTokens(s.inputTokens + s.outputTokens)}`);
        pushTerm(`Equivalent API cost: latest $${s.lastCost.toFixed(3)} · cumulative $${s.cost.toFixed(3)} · ${s.turns} turn${s.turns === 1 ? "" : "s"}`, "ok");
        break;
      }
      case "/atool-status":
        pushTerm(`Transport: ${MODE_LABELS[state.mode]} (${state.mode === "direct" ? "OpenCode harness" : "agy acp fallback"})${activePlan() ? ` · effective ${MODE_LABELS[effectiveMode()]} (task plan ${PLAN_LABELS[activePlan()]})` : ""}`, "ok");
        pushTerm("Connected: yes · 2 demo models · runtime: demo (simulated)");
        pushTerm(`Overrides: ${taskStatusLine()}`);
        pushTerm(`Sync: ${state.sync.scope} · overwrite ${state.sync.overwrite ? "on" : "off"} · linked ${state.sync.links} · watcher ${state.sync.scope === "off" ? "stopped" : "running"}`);
        pushTerm(`Orchestrator: ${state.orch.saved ? `${orchLabel(state.orch.saved.plannerModel, state.orch.saved.plannerEffort)} / ${orchLabel(state.orch.saved.executorModel, state.orch.saved.executorEffort)}` : "not set"}`);
        break;
      case "/atool-reload":
        state.modelsReloaded = true;
        pushTerm("Reloaded 2 demo models (simulated).", "ok");
        break;
      case "/atool-sync": {
        if (arg === "" || arg === "status") {
          const labels = { off: "Off", cli: "CLI", app: "App/IDE", all: "CLI + App/IDE" };
          pushTerm(`Sync: ${labels[state.sync.scope]} · watcher ${state.sync.scope === "off" ? "stopped" : "running"} · linked ${state.sync.links}${state.sync.paused ? ` (${state.sync.paused} paused)` : ""}`, "bar");
          pushTerm(`Overwrite OpenCode mirrors: ${state.sync.overwrite ? "on (Antigravity wins)" : "off (pause on conflicts)"}`);
          pushTerm("Antigravity stores are read-only; OpenCode changes are never written back.", "dim");
        } else if (arg === "overwrite" || arg.startsWith("overwrite ")) {
          const flag = args[1] ? args[1].toLowerCase() : "";
          if (flag !== "on" && flag !== "off") {
            pushTerm("Use /atool-sync overwrite on or /atool-sync overwrite off.", "err");
          } else {
            const result = setSyncOverwrite(flag === "on", true);
            pushTerm(result.message + " Antigravity stores are never modified.", flag === "on" ? "warn" : "ok");
          }
        } else if (["off", "cli", "app", "all"].includes(arg)) {
          setSyncScope(arg, true);
          pushTerm(arg === "off" ? "Session sync disabled (watcher stopped)." : `Session sync enabled for ${arg === "all" ? "CLI + App/IDE" : arg === "cli" ? "CLI" : "App/IDE"} (watcher running).`, arg === "off" ? "dim" : "ok");
        } else {
          pushTerm(`Unknown sync option "${arg}". Use off, cli, app, all, status or overwrite on|off.`, "err");
        }
        break;
      }
      case "/atool-quota": {
        const count = postQuotaReport();
        if (count === 0) pushTerm("Quota data is not included in this public demo; nothing to post.", "dim");
        else {
          pushTerm(`Posted ${count} compact quota notices (resume: false, no model turn).`, "ok");
          for (const n of state.notices) pushTerm(`  ${n}`, "dim");
        }
        break;
      }
      case "/atool-update": {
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
            pushTerm(`ATool v${state.updates.installed} — latest release v${state.updates.available}. Download with /atool-update download`, "ok");
          }
        } else if (op === "download") {
          state.updates.checked = true;
          if (state.updates.installed === state.updates.available) {
            pushTerm(`Already running the latest simulated release (v${state.updates.installed}). Nothing to download.`, "dim");
          } else {
            state.updates.staged = state.updates.available;
            state.updates.message = `v${state.updates.staged} downloaded and verified.`;
            pushTerm(`Downloaded and SHA-256 verified v${state.updates.staged}. Install with /atool-update install`, "ok");
          }
        } else if (op === "install") {
          if (!state.updates.staged) pushTerm("No staged update. Run /atool-update download first.", "warn");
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
          pushTerm("ATool log tail: [update] OK version=0.6.12 · [mode] OK transport=direct (simulated)", "dim");
        } else {
          pushTerm("Update actions: check · install [tag] · download [tag] · notes · status · rollback · uninstall · log · help", "dim");
        }
        break;
      }
      case "/atool-import":
        state.sync.sessionsLoaded = true;
        pushTerm("No Antigravity conversations are included in this public demo.", "dim");
        pushTerm("In the real TUI a picker opens; in the Desktop demo use Panel → Antigravity sessions → Import.", "dim");
        break;
      case "/atool-intro": {
        pushTerm("Welcome to ATool - OpenCode, Antigravity, Claude Code and Codex: shared models and conversations.", "ok");
        pushTerm("Use /use in Claude and Antigravity, the Claude Model menu, the Codex app menu, and the ATool Providers panel.", "dim");
        pushTerm("Node.js 18+ is the only hard requirement; agy is optional. Star ATool: https://github.com/jx-0-rx/ATool", "dim");
        break;
      }
      case "/atool-ui":
        pushTerm(`UI settings: Tab switch ${"on"} · footer badge on · model picker on · sidebar context off · update notifications on · auto-download on`, "dim");
        pushTerm("Open Settings in the Desktop demo to change the 14 GUI preferences live.", "dim");
        break;
      case "/atool-sidebar":
        pushTerm("Sidebar limits block toggled (TUI-only visibility mode).", "ok");
        break;
      default:
        pushTerm(`Unknown command "${cmd}". Type help for available commands.`, "err");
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
      ["/atool-status", "Provider status", "Active transport, demo model count, overrides, sync and orchestrator."],
      ["/atool-usage", "Quota and usage", "Explains that quota data is not included, plus open-session stats."],
      ["/atool-stats", "Session stats", "Context, tokens, cache and equivalent API cost."],
      ["/atool-mode acp", "Switch to ACP", "Argument: direct or acp. With no argument it toggles."],
      ["/atool-task next direct->acp", "Next-task handoff", "Assign a plan to next task: next|session + off, direct, acp or handoff."],
      ["/atool-sync cli", "Sync CLI store", "off, cli, app or all — starts/restarts the watcher."],
      ["/atool-sync overwrite on", "Overwrite mirrors", "Antigravity wins on conflict; stores remain read-only."],
      ["/atool-quota", "Quota notices", "Quota data is disabled in this public demo; nothing is posted."],
      ["/atool-update check", "Check updates", "Checks releases; download/install/rollback/notes/status also work."],
      ["/atool-update notes", "Release notes", "Lists recent GitHub releases."],
      ["/atool-reload", "Reload models", "Reloads the two generic demo models."],
      ["/atool-import", "Import sessions", "Shows the empty conversation state (no personal chats included)."],
      ["/atool-ui", "UI settings", "TUI preferences overview."],
      ["/atool-sidebar", "Sidebar block", "Toggle sidebar limits block (TUI-only)."],
      ["/atool-intro", "Welcome intro", "Overview, four-app hub and the ★ Star ATool shortcut."],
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
    if (!keepModel) d.model = "demo-model-a-low";
    renderDelegation();
  }

  // ---------- Install configurator ----------
  function buildInstallCommand() {
    const i = state.install;
    const o = i.options || {};
    const cfg = i.configDir.trim().replace(/[\r\n]/g, " ");
    const psQuote = (v) => `'${String(v).replace(/'/g, "''")}'`;
    const shQuote = (v) => `'${String(v).replace(/'/g, "'\\''")}'`;
    // These commands run in cmd.exe and PowerShell. Double quotes work in both, except
    // that PowerShell expands $ and backticks; only then use its literal quotes.
    // Windows paths cannot contain ", and a final \\ would escape the closing quote.
    const winPath = cfg.replace(/"/g, "").replace(/([^:\\])\\+$/, "$1").replace(/^([a-z]:)\\+$/i, "$1/");
    const winQuote = (v) => (/[$\x60]/.test(v) ? psQuote(v) : `"${v}"`);
    const optFlags = [o.nativeOnly ? "--native-only" : "", o.noConnect ? "--no-connect" : "", o.noReload ? "--no-reload" : "", o.noCliLink ? "--no-cli-link" : ""].filter(Boolean);
    const winFlags = `${winPath ? ` --config-dir ${winQuote(winPath)}` : ""}${i.transport !== "current" ? ` --transport ${i.transport}` : ""}${optFlags.length ? " " + optFlags.join(" ") : ""}`;
    const unixFlags = `${cfg ? ` --config-dir ${shQuote(cfg)}` : ""}${i.transport !== "current" ? ` --transport ${i.transport}` : ""}${optFlags.length ? " " + optFlags.join(" ") : ""}`;
    const envPairs = [
      ...(i.transport !== "current" ? [["ATOOL_TRANSPORT", i.transport]] : []),
      ...(cfg ? [["ATOOL_CONFIG_DIR", cfg]] : []),
      ...(o.nativeOnly ? [["ATOOL_NATIVE_ONLY", "1"]] : []),
      ...(o.noConnect ? [["ATOOL_NO_CONNECT", "1"]] : []),
      ...(o.noReload ? [["ATOOL_NO_RELOAD", "1"]] : []),
      ...(o.noCliLink ? [["ATOOL_NO_CLI_LINK", "1"]] : []),
    ];
    const winEnvLines = envPairs.map(([key, value]) => `$env:${key}=${psQuote(value)}`);
    const shEnv = envPairs.map(([key, value]) => `${key}=${shQuote(value)}`).join(" ");
    const github = "https://github.com/jx-0-rx/ATool/releases/latest/download";
    const pages = "https://jx-0-rx.github.io/ATool";
    if (i.method === "cli") {
      const flags = i.os === "windows" ? winFlags : unixFlags;
      const download = i.os === "windows"
        ? `curl.exe -fsSL ${pages}/atool-bootstrap.mjs -o atool-bootstrap.mjs`
        : `curl -fsSL ${pages}/atool-bootstrap.mjs -o atool-bootstrap.mjs`;
      return `${download}\nnode atool-bootstrap.mjs${flags}`;
    }
    if (i.method === "online" || i.method === "release") {
      const base = i.method === "release" ? github : pages;
      if (i.os === "windows") {
        if (i.method === "release") {
          const exeArgs = [winPath ? `--config-dir ${winQuote(winPath)}` : "", i.transport !== "current" ? `--transport ${i.transport}` : "", ...optFlags].filter(Boolean).join(" ");
          return [
            `Invoke-WebRequest ${github}/ATool-Setup.exe -OutFile ATool-Setup.exe`,
            "Unblock-File .\\ATool-Setup.exe",
            `.\\ATool-Setup.exe${exeArgs ? " " + exeArgs : ""}`,
          ].join("\n");
        }
        if (envPairs.length === 0) {
          return `powershell -NoProfile -ExecutionPolicy Bypass -Command "irm ${base}/install-online.ps1 | iex"`;
        }
        const body = `${winEnvLines.join("; ")}; irm ${base}/install-online.ps1 | iex`;
        return `powershell -NoProfile -ExecutionPolicy Bypass -Command '${body.replace(/'/g, "''")}'`;
      }
      if (i.method === "release") {
        return [
          `curl -fsSL ${github}/install-online.sh -o install-online.sh`,
          `${shEnv ? shEnv + " " : ""}bash install-online.sh`,
        ].join("\n");
      }
      return `curl -fsSL ${base}/install-online.sh | ${shEnv ? shEnv + " " : ""}bash`;
    }
    if (i.method === "git") {
      return `git clone https://github.com/jx-0-rx/ATool.git\ncd ATool\nnode install.mjs install${i.os === "windows" ? winFlags : unixFlags}`;
    }
    if (i.os === "windows") {
      return `Invoke-WebRequest ${github}/ATool.zip -OutFile ATool.zip\nInvoke-WebRequest ${github}/ATool-v${VERSION}.sha256 -OutFile ATool-v${VERSION}.sha256\n$expected = ((Get-Content ATool-v${VERSION}.sha256 | Select-String 'ATool.zip').Line -split '\\s+')[0]\nif ((Get-FileHash ATool.zip -Algorithm SHA256).Hash -ne $expected.ToUpper()) { throw 'ATool.zip checksum mismatch' }\nExpand-Archive ATool.zip -DestinationPath ATool -Force\ncd ATool\nnode install.mjs install${winFlags}`;
    }
    const hashCheck = i.os === "macos"
      ? `grep 'ATool.tar.gz' ATool-v${VERSION}.sha256 | shasum -a 256 -c -`
      : `grep 'ATool.tar.gz' ATool-v${VERSION}.sha256 | sha256sum -c -`;
    return `curl -fL -O ${github}/ATool.tar.gz\ncurl -fL -O ${github}/ATool-v${VERSION}.sha256\n${hashCheck}\nmkdir -p ATool\ntar -xzf ATool.tar.gz -C ATool\ncd ATool\nnode install.mjs install${unixFlags}`;
  }
  function renderInstallCode() {
    const code = $("#install-code");
    if (code) code.textContent = buildInstallCommand();
    const note = $("#install-transport-note");
    if (note) {
      const i = state.install;
      const o = i.options || {};
      const chosen = [
        i.transport !== "current" ? `ATOOL_TRANSPORT=${i.transport}` : "",
        i.configDir.trim() ? "ATOOL_CONFIG_DIR" : "",
        o.nativeOnly ? "ATOOL_NATIVE_ONLY=1" : "",
        o.noConnect ? "ATOOL_NO_CONNECT=1" : "",
        o.noReload ? "ATOOL_NO_RELOAD=1" : "",
        o.noCliLink ? "ATOOL_NO_CLI_LINK=1" : "",
      ].filter(Boolean);
      note.textContent =
        i.method === "cli"
          ? "The atool bootstrap uses Node.js only (no PowerShell, tar.exe or unzip): it downloads the latest release, verifies its SHA-256 checksum, extracts the archive in pure JavaScript, installs ATool and leaves the atool command ready. Every installer option is forwarded; change the transport later with atool or /atool-mode."
          : i.method === "online"
          ? (chosen.length
            ? `The one-line script receives your choices as environment variables (${chosen.join(" + ")}), so this exact command installs with those options. Change the transport later with /atool-mode or the Desktop pill.`
            : "The one-line installer needs no flags. Pick an option, transport or custom config directory to pass them as environment variables.")
          : i.method === "release"
          ? "Downloads the installer directly from the latest GitHub Release and runs it with these options (ATool-Setup.exe on Windows). No PowerShell module or package manager is needed."
          : i.method === "git"
          ? "Clones the repository and runs its installer with these options. Update later with atool update."
          : i.method === "archive"
          ? "Downloads the release archive and checksum, verifies the archive and runs its installer with these options."
          : i.transport === "acp"
            ? "Installs with ACP as the saved default transport. Direct remains available anytime from the pill or /atool-mode."
            : i.transport === "direct"
              ? "Direct is not ToS-compliant with Antigravity OAuth. Prefer ACP or an official Gemini API key."
              : "Keeps your existing transport (ACP by default on a fresh install).";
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
    $$("[data-install-option]").forEach((box) => {
      box.checked = i.options[box.dataset.installOption] === true;
    });
    renderInstallCode();
    $$("[data-check]").forEach((box) => {
      const done = i.checklist[box.dataset.check] === true;
      box.checked = done;
      const row = box.closest(".check-item");
      if (row) row.classList.toggle("done", done);
    });
  }

  // ---------- Multi-harness hub (grid, capabilities, conversations, lab panels) ----------
  const HUB_MODELS = DELEGATION_MODELS;
  const HARNESSES = [
    { id: "opencode", client: "app", name: "OpenCode", mono: "OC", kind: "Desktop app · Web · TUI", blurb: "The hub itself. Every provider's models, the ATool panel, delegation tools and synced conversations — in the official UI or the terminal.", caps: { models: true, menu: true, use: false, delegate: true, sync: true } },
    { id: "antigravity", client: "antigravity", name: "Antigravity", mono: "AG", kind: "App · IDE · CLI (agy)", blurb: "/use asks OpenCode to answer with any model while the app stays on Google; the Providers panel switches to every OpenCode provider.", caps: { models: true, menu: true, use: true, delegate: true, sync: true } },
    { id: "claude", client: "claude", name: "Claude Code", mono: "CC", kind: "CLI · Claude app · Remote Control", blurb: "/use and a Model menu above the message box put OpenCode and Antigravity models inside Claude — without a localhost port.", caps: { models: true, menu: true, use: true, delegate: true, sync: true } },
    { id: "codex", client: "codex", name: "Codex", mono: "CX", kind: "CLI · Codex app (Windows)", blurb: "atool codex lists Codex's own models first, then ATool's; the opt-in profile and app menu add every model without touching plain codex.", caps: { models: true, menu: true, use: false, delegate: true, sync: true } },
    { id: "hermes", client: "hermes", name: "Hermes Agent", mono: "HM", kind: "Agent app · direct HTTPS", blurb: "Native provider config with the live ATool catalog: direct HTTPS without localhost, keys in a user env var, MCP delegation on tap.", caps: { models: true, menu: false, use: false, delegate: true, sync: false } },
    { id: "openclaw", client: "openclaw", name: "OpenClaw", mono: "OW", kind: "Agent app · direct HTTPS", blurb: "JSONC-tolerant connector with per-model harness metadata, auto-refresh and stdio MCP delegation to all four core apps.", caps: { models: true, menu: false, use: false, delegate: true, sync: false } },
    { id: "pi", client: "pi", name: "Pi", mono: "PI", kind: "Agent app · direct HTTPS", blurb: "Direct or hybrid gateway connection with org/session headers, plus delegation back to OpenCode, Claude, Antigravity and Codex.", caps: { models: true, menu: false, use: false, delegate: true, sync: false } },
  ];
  const HUB_TURNS = [
    { from: "OpenCode", text: "Can you review this change with the selected model?" },
    { from: "Codex", text: "Done — the shared model answered and the tests pass." },
    { from: "Claude Code", text: "Picked up the same thread here, no copy-paste." },
    { from: "Antigravity", text: "Synced to every app. One history, everywhere." },
  ];
  const HUB_CONV_APPS = ["OpenCode", "Antigravity", "Claude Code", "Codex"];

  function hubModelLabel(id) {
    const found = HUB_MODELS.find((m) => m[0] === id);
    return found ? found[1] : id;
  }

  function hubModelChips() {
    return HUB_MODELS.map(([id, label]) => `<button type="button" class="hub-chip${state.hubModel === id ? " active" : ""}" data-action="hub-model" data-model="${esc(id)}" aria-pressed="${state.hubModel === id ? "true" : "false"}">${esc(label)}</button>`).join("");
  }

  function renderHub() {
    const grid = $("#hub-grid");
    if (grid) {
      grid.innerHTML = HARNESSES.map((h) => {
        const extraBtns =
          h.id === "opencode"
            ? `<button type="button" class="btn small ghost" data-action="hub-open" data-client="remote">Phone layout</button><button type="button" class="btn small ghost" data-action="hub-open" data-client="tui">TUI</button>`
            : "";
        return `<article class="card hub-card">
          <div class="hub-card-top"><span class="hub-mono" aria-hidden="true">${esc(h.mono)}</span><div><h3>${esc(h.name)}</h3><div class="hub-kind">${esc(h.kind)}</div></div></div>
          <p>${esc(h.blurb)}</p>
          <div class="hub-card-actions"><button type="button" class="btn small primary" data-action="hub-open" data-client="${esc(h.client)}">Open in Lab</button>${extraBtns}</div>
        </article>`;
      }).join("");
    }
    const capBody = $("#capabilities-body");
    if (capBody) {
      const cell = (v) => (v ? '<span class="cap-yes">Yes</span>' : '<span class="cap-no">—</span>');
      capBody.innerHTML = HARNESSES.map((h) => `<tr><th scope="row">${esc(h.name)}</th><td>${cell(h.caps.models)}</td><td>${cell(h.caps.menu)}</td><td>${cell(h.caps.use)}</td><td>${cell(h.caps.delegate)}</td><td>${cell(h.caps.sync)}</td></tr>`).join("");
    }
    const conv = $("#hub-conversations");
    if (conv) {
      const shown = HUB_TURNS.slice(0, Math.max(1, Math.min(state.hubTurns, HUB_TURNS.length)));
      conv.innerHTML = HUB_CONV_APPS.map((app) => `<div class="conv-window"><div class="conv-head">${esc(app)}</div><div class="conv-msgs">${shown.map((t) => `<p><b>${esc(t.from)}:</b> ${esc(t.text)}</p>`).join("")}</div></div>`).join("");
    }
    const status = $("#hub-model-status");
    if (status) status.textContent = `Shared model: ${hubModelLabel(state.hubModel)} — change it in any Lab harness panel.`;
  }

  function hubTerminalLines(client) {
    const model = state.hubModel;
    const menuLine = HUB_MODELS.map((m) => (m[0] === model ? "[" + m[1] + "]" : m[1])).join(" · ");
    if (client === "tui") {
      return [
        "$ opencode",
        "ATool v" + VERSION + " · shared model: " + model,
        "/atool-status",
        "  transport: direct · turns run in the calling app",
        "/use " + model + " review the last change",
        "  answered by OpenCode — host prompt and tools preserved",
      ];
    }
    if (client === "claude") {
      return [
        "You: /use " + model + " review this diff",
        "Claude Code: answered with " + hubModelLabel(model) + " (host tools preserved)",
        "Model menu: " + menuLine,
      ];
    }
    if (client === "codex") {
      return [
        "/model",
        "  Codex native models (your account) — listed first",
        "  ATool models appended: " + menuLine,
        "Skills: $atool-intro · $opencode-delegate · $atool-conversations",
      ];
    }
    if (client === "antigravity") {
      return [
        "You: answer with the shared model, please",
        "Antigravity: /use routed this turn to OpenCode with " + hubModelLabel(model),
        state.hubAgMode === "all" ? "Providers panel: All providers (every OpenCode provider)" : "Providers panel: Google (the app stays on Google)",
      ];
    }
    return [];
  }

  function hubConnectorSnippet(client) {
    if (client === "hermes") {
      return [
        "provider:",
        "  atool:",
        "    base_url: <your OpenCode Go endpoint>",
        "    model: " + state.hubModel,
        "    key_env: ATOOL_OPENCODE_GO_API_KEY",
        "delegation: { mcp: atool (4 tools) }",
      ];
    }
    if (client === "openclaw") {
      return [
        "{",
        '  "provider": { "atool": {',
        '    "baseUrl": "<your OpenCode Go endpoint>",',
        '    "apiKey": "${ATOOL_OPENCODE_GO_API_KEY}",',
        '    "model": "' + state.hubModel + '"',
        "  } }",
        "}",
      ];
    }
    return [
      "# Pi provider (direct)",
      "baseUrl: <your OpenCode Go endpoint>",
      "apiKey: ${ATOOL_OPENCODE_GO_API_KEY}",
      "model: " + state.hubModel,
    ];
  }

  function hubMsg(role, title, body) {
    return `<div class="hub-msg ${role}"><div class="hub-msg-title">${esc(title)}</div><div>${body}</div></div>`;
  }

  function hubModelMenu(nativeLabel) {
    const native = nativeLabel
      ? `<div class="hub-menu-cap">${esc(nativeLabel)}</div><div class="hub-menu-row static"><span>Your account models</span><span class="hub-tag">Native · listed first</span></div>`
      : "";
    const items = HUB_MODELS.map(([id, label]) => `<button type="button" class="hub-menu-item${state.hubModel === id ? " active" : ""}" data-action="hub-model" data-model="${esc(id)}" aria-pressed="${state.hubModel === id ? "true" : "false"}"><span>${esc(label)}</span><span class="hub-tag">${state.hubModel === id ? "Selected · " : ""}ATool</span></button>`).join("");
    return `<div class="hub-menu">${native}<div class="hub-menu-cap">ATool models (shared everywhere)</div>${items}</div>`;
  }

  function hubComposer(text, modelText) {
    return `<div class="hub-composer"><div class="hub-input">${esc(text)}</div><span class="hub-model-pill">${esc(modelText)}</span><span class="hub-send" aria-hidden="true">↑</span></div>`;
  }

  function hubSide(items, foot) {
    return `<aside class="hub-side"><div class="hub-side-brand"><span class="hub-mono sm" aria-hidden="true">A</span><span>demo-project</span></div>${items.map(([label, active]) => `<span class="hub-side-item${active ? " active" : ""}">${esc(label)}</span>`).join("")}<div class="hub-side-foot">${esc(foot)}</div></aside>`;
  }

  function hubMainHead(title, sub) {
    return `<div class="hub-main-head"><div><h3>${esc(title)}</h3><div class="hub-kind">${esc(sub)}</div></div><span class="badge warning">Simulation</span></div>`;
  }

  function hubTermShell(title, body, inputText, foot) {
    return `<div class="hub-term-frame"><div class="hub-term-bar"><span>${esc(title)}</span><span class="badge warning">Simulation</span></div><div class="hub-term-body">${body}</div><div class="hub-term-input"><span aria-hidden="true">❯</span><span class="hub-term-text">${esc(inputText)}</span><span class="hub-model-pill">${esc(hubModelLabel(state.hubModel))}</span></div><div class="hub-term-foot">${foot.map((f) => `<span>${esc(f)}</span>`).join("")}</div></div>`;
  }

  function hubTLine(kind, glyph, body) {
    return `<div class="hub-tline ${kind}"><span class="hub-tglyph${kind === "assistant" ? " acc" : ""}">${esc(glyph)}</span><span>${body}</span></div>`;
  }

  function hubUiTui() {
    const lines = hubTerminalLines("tui").join("\n");
    const body =
      `<pre class="hub-pre hub-term">${esc(lines)}</pre>` +
      hubModelMenu("") +
      `<div class="hub-term-keys"><span>ctrl+p commands</span><span>tab switch agent</span><span>/model</span><span>/atool-status</span></div>`;
    return hubTermShell("OpenCode TUI · demo-project", body, "Type a message or /command…", ["ctrl+p commands", "tab switch agent", "/model", "/atool-status"]);
  }

  function hubUiClaude() {
    const model = state.hubModel;
    const body =
      hubTLine("user", "❯", esc("/use " + model + " review this diff")) +
      hubTLine("assistant", "⏺", "Answered with <b>" + esc(hubModelLabel(model)) + "</b> through OpenCode. Host prompt and tools preserved — this turn made no host-model request.") +
      hubTLine("tool", "⎿", esc("Read(demo file) · done")) +
      hubModelMenu("");
    return hubTermShell("Claude Code · demo-project", body, "/use " + model + " …", ["⏵⏵ permissions: demo", hubModelLabel(model), "ctrl+c interrupt", "? shortcuts"]);
  }

  function hubUiCodex() {
    const model = state.hubModel;
    const body =
      hubTLine("user", "›", "Ask with the shared model") +
      hubTLine("assistant", "•", "Native account models stay first; ATool models are appended in <b>/model</b>. Picking one never changes plain Codex's saved default.") +
      hubModelMenu("Codex native models — listed first") +
      `<div class="hub-skillrow"><span class="hub-tag">Skills</span><span class="hub-chip static">$atool-intro</span><span class="hub-chip static">$opencode-delegate</span><span class="hub-chip static">$atool-conversations</span></div>`;
    return hubTermShell("Codex · atool-opencode profile", body, "Ask Codex anything…", ["tab switch model", "/ commands", "esc close", "profile: atool-opencode"]);
  }

  function hubUiAntigravity() {
    const model = state.hubModel;
    const google = state.hubAgMode === "google";
    return `<div class="hub-ui hub-ui-ag">
      <div class="hub-actbar" aria-hidden="true"><span>▤</span><span>⌕</span><span>⑂</span><span class="active">▣</span><span>⚙</span></div>
      <aside class="hub-side">
        <div class="hub-side-cap">Explorer</div>
        <span class="hub-side-item">SPEC.md</span>
        <span class="hub-side-item active">index.html</span>
        <span class="hub-side-item">demo-project</span>
        <div class="hub-side-cap">Sessions</div>
        <span class="hub-side-item active">Synced conversation</span>
        <span class="hub-side-item">Review with shared model</span>
        <div class="hub-side-foot">Antigravity · simulated</div>
      </aside>
      <div class="hub-main">
        ${hubMainHead("Antigravity", "Chat · demo-project")}
        <div class="hub-scroll">
          ${hubMsg("user", "You", "Answer with the shared model, please")}
          ${hubMsg("assistant", "Antigravity", "/use routed this turn to OpenCode with <b>" + esc(hubModelLabel(model)) + "</b>. Antigravity itself stays on Google.")}
          ${hubMsg("tool", "Editor · index.html", `<pre class="hub-code">${esc("<!-- demo file -->\n<main>\n  Hello from demo-project\n</main>")}</pre>`)}
          ${hubMsg("tool", "Synced", "This thread also appears in OpenCode, Claude Code and Codex.")}
        </div>
        ${hubComposer("Message Antigravity…", hubModelLabel(model))}
      </div>
      <aside class="hub-right">
        <div class="hub-side-cap">ATool Providers panel</div>
        <div class="hub-panel-actions">
          <button type="button" class="hub-chip${google ? " active" : ""}" data-action="hub-ag-mode" data-mode="google" aria-pressed="${google ? "true" : "false"}">Google</button>
          <button type="button" class="hub-chip${google ? "" : " active"}" data-action="hub-ag-mode" data-mode="all" aria-pressed="${google ? "false" : "true"}">All providers</button>
        </div>
        <div class="hub-prov-row${google ? " active" : ""}"><span>Google</span><span class="hub-tag">Antigravity models</span></div>
        <div class="hub-prov-row${google ? "" : " active"}"><span>OpenCode providers</span><span class="hub-tag">via ATool</span></div>
        <p class="hub-panel-note">${google ? "Google mode: the app stays on Google; /use answers in OpenCode." : "All providers: every OpenCode provider appears in the panel."}</p>
        <div class="hub-prov-row static"><span>Conversations sync</span><span class="hub-tag">On</span></div>
      </aside>
    </div>`;
  }

  function hubUiPi() {
    const model = state.hubModel;
    const body =
      hubTLine("user", "❯", "Review this change with the shared model") +
      hubTLine("assistant", "•", "Done — answered with <b>" + esc(hubModelLabel(model)) + "</b>. The same thread is synced to the other apps.") +
      hubModelMenu("");
    return hubTermShell("pi · demo-project", body, "Message Pi…", ["model: " + hubModelLabel(model), "tokens: demo", "/model switch", "/help"]);
  }

  function hubUiConnector(client) {
    if (client === "pi") return hubUiPi();
    const harness = HARNESSES.find((h) => h.client === client);
    const name = harness ? harness.name : client;
    const on = state.hubDelegate[client] !== false;
    const logs = [
      "connected · live catalog (simulated)",
      "refresh · model = " + state.hubModel,
      on ? "delegation · stdio MCP (4 tools) ready" : "delegation · paused (direct models only)",
    ].join("\n");
    return `<div class="hub-ui">
      ${hubSide([["Providers", true], ["Models", false], ["Delegation", false], ["Logs", false]], name + " · direct HTTPS")}
      <div class="hub-main">
        ${hubMainHead(name, "Agent console · direct connector")}
        <div class="hub-scroll">
          <div class="hub-card-lite">
            <div class="hub-field"><span>Endpoint</span><code>your OpenCode Go endpoint</code></div>
            <div class="hub-field"><span>Transport</span><span>Direct HTTPS · no localhost</span></div>
            <div class="hub-field"><span>API key</span><code>env: ATOOL_OPENCODE_GO_API_KEY</code></div>
            <div class="hub-field"><span>Catalog</span><span>Live · auto-refresh</span></div>
          </div>
          <div>
            <div class="hub-panel-label">Shared model</div>
            <div class="hub-chips">${hubModelChips()}</div>
          </div>
          <div class="hub-panel-actions">
            <button type="button" class="hub-chip${on ? " active" : ""}" data-action="hub-delegate" data-client="${esc(client)}" aria-pressed="${on ? "true" : "false"}">MCP delegation ${on ? "on" : "off"}</button>
            <span class="hub-panel-note">${on ? "Delegates to OpenCode, Claude, Antigravity and Codex over stdio MCP." : "Direct models only — delegation paused in this simulation."}</span>
          </div>
          <pre class="hub-pre">${esc(logs)}</pre>
          <details class="hub-config"><summary>View generated config</summary><pre class="hub-pre">${esc(hubConnectorSnippet(client).join("\n"))}</pre></details>
        </div>
      </div>
    </div>`;
  }

  function renderHubPanel() {
    const mount = $("#harness-mount");
    if (!mount) return;
    const client = normalizeLabClient(state.labClient);
    if (isOpenCodeClient(client)) {
      mount.innerHTML = "";
      return;
    }
    if (client === "tui") mount.innerHTML = hubUiTui();
    else if (client === "claude") mount.innerHTML = hubUiClaude();
    else if (client === "codex") mount.innerHTML = hubUiCodex();
    else if (client === "antigravity") mount.innerHTML = hubUiAntigravity();
    else mount.innerHTML = hubUiConnector(client);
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
    renderHub();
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
    "hub-open": (d) => {
      setLabClient(d.client);
      const demo = $("#demo");
      if (demo) demo.scrollIntoView({ behavior: "smooth", block: "start" });
    },
    "hub-model": (d) => {
      state.hubModel = d.model;
      renderHub();
      syncLabVisibility();
    },
    "hub-send-turn": () => {
      state.hubTurns = state.hubTurns >= HUB_TURNS.length ? 2 : state.hubTurns + 1;
      renderHub();
    },
    "hub-ag-mode": (d) => {
      state.hubAgMode = d.mode === "google" ? "google" : "all";
      renderHubPanel();
    },
    "hub-delegate": (d) => {
      const key = d.client;
      if (state.hubDelegate[key] !== undefined) state.hubDelegate[key] = !state.hubDelegate[key];
      renderHubPanel();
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
      toast("info", "Antigravity sessions", "No Antigravity conversations are included in this public demo.");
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
      state.install.method = ["cli", "online", "release", "git", "archive"].includes(d.method) ? d.method : "cli";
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
    if (el.matches("[data-install-option]")) {
      state.install.options[el.dataset.installOption] = el.checked;
      savePersisted();
      renderInstall();
      return;
    }
  }

  function handleInput(event) {
    const el = event.target;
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
    if (key === "Escape") {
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
    state.cmdExample = "/atool-status";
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
    setTimeout(() => {
      maybeStartRealUi();
    }, 90);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
