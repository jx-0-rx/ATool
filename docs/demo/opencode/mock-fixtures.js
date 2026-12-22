/* Synthetic, empty-by-default fixtures for the static OpenCode UI demo.
   No real sessions, chats, projects, accounts, quota plans, credentials or
   machine paths are included. The public demo starts with no preloaded
   conversations and no quota data. */
(() => {
  const now = Date.now();

  const ROOT = "/demo/workspace";
  const ROOT2 = "/demo/sandbox";
  const CONFIG_DIR = "/demo/config";

  const P1 = {
    id: "demo-project-1",
    canonical: ROOT,
    vcs: "git",
    time: { created: now - 5 * 86400000, updated: now - 2 * 86400000, active: now - 45000 },
    sandboxes: [],
  };
  const P2 = {
    id: "demo-project-2",
    canonical: ROOT2,
    vcs: "git",
    time: { created: now - 3 * 86400000, updated: now - 86400000, active: now - 3 * 3600000 },
    sandboxes: [],
  };
  const projects = [P1, P2];
  const projectRef = (p) => ({ id: p.id, directory: p.canonical, canonical: p.canonical });
  const locationInfo = (p) => ({ directory: p.canonical, project: projectRef(p) });
  const loc = (p = P1) => ({ directory: p.canonical });

  const tokens = (input = 0, output = 0, reasoning = 0, read = 0) => ({
    input, output, reasoning, cache: { read, write: 0 },
  });

  // Public demo: no chat history and no Antigravity conversations are loaded.
  const sessions = [];
  const M = {};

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

  // Generic demo catalog only. No account-specific model or plan data.
  const models = [
    {
      id: "demo-model", modelID: "demo-model", providerID: "opencode", type: "chat",
      family: "demo", name: "Demo Model", package: "@opencode/ai/providers/openai-compatible",
      settings: {},
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      variants: [{ id: "low" }, { id: "high" }],
      experimental: { defaultVariant: "high" },
      time: { released: 0 }, cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      status: "active", enabled: true, limit: { context: 200000, output: 32000 },
    },
    {
      id: "demo-antigravity-model", modelID: "demo-antigravity-model", providerID: "antigravity", canonical: "demo",
      family: "demo", name: "Demo Antigravity Model", package: "aisdk:antigravity-local",
      settings: { autoApprovePermissions: true, idleTimeoutMs: 900000 },
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      variants: [{ id: "low" }, { id: "medium" }, { id: "high" }],
      experimental: { defaultVariant: "medium" },
      time: { released: 0 }, cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      status: "active", enabled: true, limit: { context: 200000, output: 32000 },
    },
  ];

  const providers = [
    { id: "opencode", integrationID: "opencode", name: "OpenCode Demo", activation: "enabled", package: "@opencode/ai/providers/openai-compatible", settings: {} },
    { id: "antigravity", name: "Antigravity Demo", activation: "enabled", package: "aisdk:antigravity-local", settings: { autoApprovePermissions: true, idleTimeoutMs: 900000 } },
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
    { name: "agy-quota", description: "Antigravity: quota notices are disabled in this public demo" },
  ];

  const config = [
    {
      type: "document",
      info: {
        $schema: "https://opencode.ai/config.json",
        model: "opencode/demo-model",
        providers: {
          opencode: { name: "OpenCode Demo" },
          antigravity: { name: "Antigravity Demo", package: "aisdk:antigravity-local", models: {} },
        },
      },
    },
    { type: "directory", path: CONFIG_DIR },
  ];

  const plugins = [
    {
      id: "antigravity-local",
      source: { type: "local", path: "plugins/antigravity-local" },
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
      version: "2.6.6", pid: 0, hostname: "demo",
      urls: [self.location.origin + new URL("./", self.location.href).pathname.replace(/\/$/, "")],
      paths: { tmp: "/demo/tmp" }, capabilities: { persistentPty: true },
    },
  };
})();
