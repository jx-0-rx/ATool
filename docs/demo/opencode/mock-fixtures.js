/* Synthetic fixtures for the static OpenCode UI demo. No real sessions, projects,
   credentials, account ids or machine paths are included. */
(() => {
  const now = Date.now();
  const SECOND = 1000;
  const MINUTE = 60 * SECOND;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  const ROOT = "C:\\AToolDemo\\atool-workspace";
  const ROOT2 = "C:\\AToolDemo\\voxel-sandbox";
  const CONFIG_DIR = "C:\\AToolDemo\\opencode-config";

  const P1 = {
    id: "a7001e0000000000000000000000000000000001",
    canonical: ROOT,
    vcs: "git",
    time: { created: now - 5 * DAY, updated: now - 2 * DAY, active: now - 45 * SECOND },
    sandboxes: [],
  };
  const P2 = {
    id: "a7001e0000000000000000000000000000000002",
    canonical: ROOT2,
    vcs: "git",
    time: { created: now - 3 * DAY, updated: now - DAY, active: now - 3 * HOUR },
    sandboxes: [],
  };
  const projects = [P1, P2];
  const projectRef = (p) => ({ id: p.id, directory: p.canonical, canonical: p.canonical });
  const locationInfo = (p) => ({ directory: p.canonical, project: projectRef(p) });
  const loc = (p = P1) => ({ directory: p.canonical });

  const tokens = (input, output, reasoning, read = 0) => ({
    input, output, reasoning, cache: { read, write: 0 },
  });

  const S1 = {
    id: "ses_atool0000000000000000000000000001",
    projectID: P1.id,
    agent: "build",
    model: { id: "gemini-4-neon", providerID: "antigravity", variant: "medium" },
    cost: 0.0124,
    tokens: tokens(18420, 640, 380, 12400),
    outcome: "succeeded",
    time: { created: now - 52 * MINUTE, updated: now - 48 * MINUTE, busy: now - 50 * MINUTE, idle: now - 48 * MINUTE, viewed: now - 47 * MINUTE },
    title: "Minecraft chain · hop 2",
    location: loc(P1),
  };
  const S2 = {
    id: "ses_atool0000000000000000000000000002",
    projectID: P1.id,
    agent: "build",
    model: { id: "deepseek-v4.1-flash-free", providerID: "opencode", variant: "high" },
    cost: 0,
    tokens: tokens(6310, 412, 0, 0),
    outcome: "succeeded",
    time: { created: now - 3 * HOUR, updated: now - 3 * HOUR + 42 * SECOND, busy: now - 3 * HOUR + 2 * SECOND, idle: now - 3 * HOUR + 42 * SECOND, viewed: now - 2 * HOUR },
    title: "Quota check and ACP migration",
    location: loc(P1),
  };
  const S3 = {
    id: "ses_atool0000000000000000000000000003",
    projectID: P1.id,
    agent: "build",
    model: { id: "gemini-helium", providerID: "antigravity", variant: "xhigh" },
    cost: 0.0041,
    tokens: tokens(5020, 212, 130, 0),
    outcome: "succeeded",
    time: { created: now - DAY - 2 * HOUR, updated: now - DAY - 2 * HOUR + 31 * SECOND, busy: now - DAY - 2 * HOUR + 2 * SECOND, idle: now - DAY - 2 * HOUR + 31 * SECOND, viewed: now - DAY - HOUR },
    title: "Explain ATool ToS boundaries",
    location: loc(P1),
  };
  const S4 = {
    id: "ses_atool0000000000000000000000000004",
    projectID: P2.id,
    agent: "build",
    model: { id: "gemini-4-neon", providerID: "antigravity", variant: "medium" },
    cost: 0.0082,
    tokens: tokens(12400, 512, 240, 3200),
    outcome: "succeeded",
    time: { created: now - 2 * DAY, updated: now - 2 * DAY + 68 * SECOND, busy: now - 2 * DAY + 2 * SECOND, idle: now - 2 * DAY + 68 * SECOND, viewed: now - 2 * DAY + 70 * SECOND },
    title: "VoxelCraft Web Game Development",
    location: loc(P2),
  };
  const sessions = [S1, S2, S3, S4];

  const userMsg = (id, text, created) => ({ id, time: { created }, text, files: [], agents: [], type: "user" });
  const assistantMsg = (id, text, created, model, cost, tokensInfo, reasoning) => ({
    id, time: { created, firstToken: created + 280, streamed: created + 900, completed: created + 1100 },
    type: "assistant", agent: "build", model,
    content: [
      ...(reasoning ? [{ type: "reasoning", text: reasoning }] : []),
      { type: "text", text },
    ],
    finish: "stop", rawFinish: "STOP", cost, tokens: tokensInfo,
  });
  const idleMsg = (id, created, outcome = "succeeded") => ({ id, time: { created }, type: "idle", outcome });

  const M = {
    s1: {
      model: { id: "gemini-4-neon", providerID: "antigravity", variant: "medium" },
      cost: 0.0124,
      tokens: tokens(18420, 640, 380, 12400),
      items: [
        idleMsg("msg_atool0106", now - 48 * MINUTE),
        assistantMsg("msg_atool0105", "Hop 2 is done. I wrote SPEC.md and HOP3_TASK.md, then loaded the opencode-delegate skill so hop 3 can call OpenCode again. The workspace now contains the design brief for the 2D block-sandbox game, the delegation prompt, and a note describing the 5-hop chain.", now - 48 * MINUTE - 2 * SECOND, { id: "gemini-4-neon", providerID: "antigravity", variant: "medium" }, 0.0042, tokens(6210, 212, 130, 4200), "Planning the handoff: keep OpenCode as the orchestrator and delegate the actual implementation to the final Antigravity hop."),
        userMsg("msg_atool0104", "You are hop 2 of 5 (Antigravity). Read the task, write SPEC.md and HOP3_TASK.md, then delegate back to OpenCode.", now - 50 * MINUTE + 2 * SECOND),
        idleMsg("msg_atool0103", now - 51 * MINUTE),
        assistantMsg("msg_atool0102", "I can help turn this into a repeatable OpenCode ↔ Antigravity chain without MCP. The key is to keep permissions explicit: hop 2 needs terminal access to invoke the bridge, while hop 4 can edit files with commands denied.", now - 51 * MINUTE - 3 * SECOND, { id: "gemini-4-neon", providerID: "antigravity", variant: "medium" }, 0.0041, tokens(6100, 214, 120, 4100), "Checking the delegation limits and the tool schema."),
        userMsg("msg_atool0101", "Plan a 5-hop chain that builds a playable offline canvas game.", now - 52 * MINUTE + 2 * SECOND),
      ],
    },
    s2: {
      model: { id: "deepseek-v4.1-flash-free", providerID: "opencode", variant: "high" },
      cost: 0,
      tokens: tokens(6310, 412, 0, 0),
      items: [
        idleMsg("msg_atool0204", now - 3 * HOUR + 42 * SECOND),
        assistantMsg("msg_atool0203", "Quota check (simulated): Gemini Weekly is 71.2% left and resets in 4d 23h. The Claude/GPT weekly bucket is exhausted at 0%, and its 5-hour bucket is disabled on this plan.\n\nACP is the supported transport for Antigravity models inside OpenCode. Use the composer control or the titlebar pill to switch from Direct to ACP; the change applies immediately without reloading models.", now - 3 * HOUR + 42 * SECOND, { id: "deepseek-v4.1-flash-free", providerID: "opencode", variant: "high" }, 0, tokens(6310, 412, 0, 0), null),
        userMsg("msg_atool0202", "Check the Antigravity quota and remind me which transport is ToS-compliant.", now - 3 * HOUR + 2 * SECOND),
        idleMsg("msg_atool0201", now - 3 * HOUR + 2 * SECOND),
      ],
    },
    s3: {
      model: { id: "gemini-helium", providerID: "antigravity", variant: "xhigh" },
      cost: 0.0041,
      tokens: tokens(5020, 212, 130, 0),
      items: [
        idleMsg("msg_atool0303", now - DAY - 2 * HOUR + 31 * SECOND),
        assistantMsg("msg_atool0302", "Direct mode uses Antigravity OAuth inside OpenCode's own agent loop. Google's Antigravity Additional Terms §6 do not allow using those credentials in third-party software outside the official runtime. ACP (agy acp), headless delegation and skills are permitted, and an official Google AI Studio or Vertex AI key gives you a compliant direct-style loop.", now - DAY - 2 * HOUR + 31 * SECOND, { id: "gemini-helium", providerID: "antigravity", variant: "xhigh" }, 0.0041, tokens(5020, 212, 130, 0), null),
        userMsg("msg_atool0301", "Explain which ATool modes are ToS-compliant.", now - DAY - 2 * HOUR + 2 * SECOND),
        idleMsg("msg_atool0300", now - DAY - 2 * HOUR + 2 * SECOND),
      ],
    },
    s4: {
      model: { id: "gemini-4-neon", providerID: "antigravity", variant: "medium" },
      cost: 0.0082,
      tokens: tokens(12400, 512, 240, 3200),
      items: [
        idleMsg("msg_atool0404", now - 2 * DAY + 68 * SECOND),
        assistantMsg("msg_atool0403", "The offline game is ready: index.html is self-contained, uses a 120×50 tile world, AABB physics, mining and placing, a five-slot hotbar and a procedural sky. No external libraries or network requests are required.", now - 2 * DAY + 68 * SECOND, { id: "gemini-4-neon", providerID: "antigravity", variant: "medium" }, 0.0082, tokens(12400, 512, 240, 3200), "Verifying the canvas loop and controls."),
        userMsg("msg_atool0402", "Build the offline VoxelCraft canvas prototype.", now - 2 * DAY + 2 * SECOND),
        idleMsg("msg_atool0401", now - 2 * DAY + 2 * SECOND),
      ],
    },
  };

  const models = [
    {
      id: "deepseek-v4.1-flash-free", modelID: "deepseek-v4.1-flash-free", providerID: "opencode", type: "chat",
      family: "deepseek-flash-free", name: "DeepSeek V4.1 Flash 1214 Free",
      compatibility: { reasoningField: "reasoning_content" },
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: "https://opencode.ai/inference/openai/v1" },
      capabilities: { tools: true, input: ["text", "image"], output: ["text"], temperature: true },
      variants: [{ id: "low" }, { id: "high" }, { id: "max" }],
      time: { released: now - 8 * DAY }, cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      status: "active", enabled: true, limit: { context: 200000, output: 32000 },
    },
    {
      id: "big-pickle", modelID: "big-pickle", providerID: "opencode", type: "chat",
      family: "big-pickle", name: "Big Pickle", package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: "https://opencode.ai/inference/openai/v1" },
      capabilities: { tools: true, input: ["text"], output: ["text"] }, variants: [],
      time: { released: now - 60 * DAY }, cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      status: "active", enabled: true, limit: { context: 200000, output: 32000 },
    },
    ...[
      ["gemini-4-neon", "Gemini 4 Neon", "Gemini Neon", "google", ["low", "medium", "high", "xhigh"], "medium", 3, 15, 1048576, 262144],
      ["gemini-4-carbon", "Gemini 4 Carbon", "Gemini Carbon", "google", ["low", "medium", "high"], "medium", 4, 20, 1048576, 262144],
      ["gemini-helium", "Gemini Helium", "Gemini Helium", "google", ["low", "medium", "high", "xhigh"], "medium", 1.5, 7.5, 1048576, 262144],
      ["claude-sonnet-5-5", "Claude Sonnet 5.5", "Claude Sonnet 5.5", "anthropic", ["low", "medium", "high"], "medium", 2, 10, 1000000, 128000],
    ].map(([id, name, family, canonical, variants, dflt, cin, cout, ctx, out]) => ({
      id, modelID: id, providerID: "antigravity", canonical, family, name,
      package: "aisdk:antigravity-local",
      settings: { autoApprovePermissions: true, idleTimeoutMs: 900000 },
      capabilities: { tools: true, input: ["text", "image", "pdf"], output: ["text"] },
      variants: variants.map((v) => ({ id: v })),
      experimental: { defaultVariant: dflt },
      time: { released: 0 },
      cost: [{ input: cin, output: cout, cache: { read: Math.round(cin * 0.05 * 100) / 100, write: 0 } }],
      status: "active", enabled: true, limit: { context: ctx, output: out },
    })),
  ];

  const providers = [
    { id: "opencode", integrationID: "opencode", name: "OpenCode API", activation: "enabled", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: "https://opencode.ai/inference/openai/v1" } },
    { id: "antigravity", name: "Antigravity", activation: "enabled", package: "aisdk:antigravity-local", settings: { autoApprovePermissions: true, idleTimeoutMs: 900000 } },
  ];

  const agents = [
    { id: "build", name: "Build", request: { settings: {}, headers: {}, body: {} }, description: "The default agent. Executes tools based on configured permissions.", mode: "primary", hidden: false, permissions: [{ action: "*", resource: "*", effect: "allow" }] },
    { id: "plan", name: "Plan", request: { settings: {}, headers: {}, body: {} }, description: "Plan mode. Read-only analysis before implementation.", mode: "primary", hidden: false, permissions: [{ action: "edit", resource: "*", effect: "deny" }, { action: "*", resource: "*", effect: "allow" }] },
    { id: "general", name: "General", request: { settings: {}, headers: {}, body: {} }, description: "General-purpose subagent.", mode: "subagent", hidden: false, permissions: [{ action: "*", resource: "*", effect: "allow" }] },
    { id: "explore", name: "Explore", request: { settings: {}, headers: {}, body: {} }, description: "Fast codebase exploration subagent.", mode: "subagent", hidden: false, permissions: [{ action: "edit", resource: "*", effect: "deny" }, { action: "*", resource: "*", effect: "allow" }] },
  ];

  const commands = [
    { name: "init", description: "guided AGENTS.md setup" },
    { name: "review", description: "review changes [commit|branch|pr], defaults to uncommitted" },
    { name: "agy-direct", description: "Antigravity: switch transport to Direct (global mode)" },
    { name: "agy-acp", description: "Antigravity: switch transport to ACP (global mode)" },
    { name: "agy-toggle", description: "Antigravity: toggle transport between Direct and ACP (global mode)" },
    { name: "agy-task-plan", description: "Antigravity: set task transport [next|session] <off|direct|acp|direct->acp|acp->direct|direct<->acp|acp<->direct>" },
    { name: "agy-quota", description: "Antigravity: show remaining usage limits and reset times" },
  ];

  const config = [
    {
      type: "document",
      info: {
        $schema: "https://opencode.ai/config.json",
        model: "opencode/deepseek-v4.1-flash-free",
        providers: {
          opencode: { name: "OpenCode API" },
          antigravity: { name: "Antigravity", package: "aisdk:antigravity-local", models: {} },
        },
      },
    },
    { type: "directory", path: CONFIG_DIR },
  ];

  const plugins = [
    {
      id: "antigravity-local",
      source: { type: "local", path: "C:\\AToolDemo\\plugins\\antigravity-local" },
      features: { server: true, tui: true, rpc: true, gui: true },
      state: { status: "active" },
    },
  ];

  const flags = { full_codemode: false, mcp_apps: false, env_secrets: false, sidebar_multi_select: false, no_project: false };

  self.OC_FIXTURES = {
    now, ROOT, ROOT2, CONFIG_DIR, P1, P2, projects, projectRef, locationInfo, loc,
    sessions, messages: M, models, providers, agents, commands, config, plugins, flags,
    userMsg, assistantMsg, idleMsg, tokens,
    info: {
      version: "2.6.6", pid: 4242, hostname: "atool-demo",
      urls: [self.location.origin + new URL("./", self.location.href).pathname.replace(/\/$/, "")],
      paths: { tmp: "C:\\AToolDemo\\tmp" }, capabilities: { persistentPty: true },
    },
  };
})();
