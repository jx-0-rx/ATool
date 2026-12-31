// Static integrity checks for the interactive ATool website (docs/).
// The browser-driven behaviors are exercised separately; this script keeps the
// page self-contained and catches broken IDs, actions, anchors and local files.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const docs = path.join(root, "docs");
let passed = 0;
const failures = [];

function check(condition, message) {
  if (condition) passed++;
  else failures.push(message);
}
function read(rel) {
  return fs.readFileSync(path.join(docs, rel), "utf8");
}

const required = [
  "index.html",
  "site.css",
  "site.js",
  "demo/minecraft.html",
  "demo/opencode/index.html",
  "demo/opencode/boot.js",
  "demo/opencode/app.js",
  "demo/opencode/app_bg.wasm",
  "demo/opencode/sw.js",
  "demo/opencode/mock-api.js",
  "demo/opencode/mock-fixtures.js",
  "demo/opencode/fixtures/plugin-gui.json",
  "demo/opencode/LICENSE-OpenCode.txt",
  "demo/opencode/THIRD_PARTY_NOTICES.md",
  "demo/opencode/README.md",
  "install-online.ps1",
  "install-online.sh",
  "install.cmd",
  "atool-bootstrap.mjs",
  "llms.txt",
  "agent-install.md",
  "intro.svg",
  "atool.svg",
  "favicon.svg",
  "architecture.svg",
  "tui.svg",
  "icons.svg",
  "icons-preview.html",
  "social-preview.png",
];
for (const rel of required) check(fs.existsSync(path.join(docs, rel)), `missing required site file docs/${rel}`);

const html = read("index.html");
const js = read("site.js");
const css = read("site.css");
const sh = read("install-online.sh");
const ps1 = read("install-online.ps1");
const game = read("demo/minecraft.html");

// ---- HTML structure ----
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
const duplicateIds = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
check(duplicateIds.length === 0, `duplicate HTML ids: ${duplicateIds.join(", ")}`);
const idSet = new Set(ids);

const requiredIds = [
  "demo-window", "demo-main", "session-view", "home-view", "session-title", "session-meta",
  "chat", "composer-zone", "composer-above", "composer-slot", "quota-popover", "composer-input",
  "context-pill", "panel-mount", "demo-panel", "titlebar-pill", "open-settings-btn", "toast-stack",
  "tour-bubble", "settings-modal", "palette-modal", "theme-toggle", "hero-mode-tabs", "hero-mode-detail",
  "tour-progress-label", "tour-progress-bar", "tour-banner-text", "delegation-chain", "delegation-model",
  "delegation-log", "delegation-artifacts", "artifact-preview", "delegation-game", "delegation-counter",
  "delegation-play-btn", "delegation-step-btn", "cmd-search", "cmd-list", "cmd-detail", "terminal-body",
  "tui-form", "tui-input", "install-code", "install-transport-note", "install-config-dir",
  "online-install-win", "online-install-unix", "verify-code",
  "lab-client-app", "lab-client-remote", "real-demo-stage", "real-demo-window", "real-demo-reset-btn",
  "real-demo-fullscreen-btn", "real-demo-frame", "lab-start-menu",
];
for (const id of requiredIds) check(idSet.has(id), `missing required HTML id #${id}`);

// JS lookups may point at dynamically rendered nodes; everything else must exist in index.html.
const dynamicIds = new Set([
  "composer-control-btn", "palette-search", "palette-list",
]);
const jsIds = [...new Set([...js.matchAll(/\$\("#([a-zA-Z0-9_-]+)"\)/g)].map((m) => m[1]))];
for (const id of jsIds) {
  if (!dynamicIds.has(id)) check(idSet.has(id), `site.js queries #${id} which is not in index.html`);
}

// ---- Anchors and local files ----
const hashLinks = [...new Set([...html.matchAll(/href="#([^"]+)"/g)].map((m) => m[1]))];
for (const id of hashLinks) check(idSet.has(id), `anchor href="#${id}" has no matching element`);
const localRefs = [...new Set(
  [...html.matchAll(/(?:href|src)="([^"]+)"/g)]
    .map((m) => m[1])
    .filter((ref) => !/^(?:https?:|mailto:|data:|javascript:|#)/.test(ref))
    .map((ref) => ref.split("#")[0].split("?")[0])
    .filter(Boolean)
)];
for (const ref of localRefs) check(fs.existsSync(path.join(docs, ref)), `local reference docs/${ref} does not exist`);
check(html.includes('<link rel="stylesheet" href="site.css">'), "index.html must load site.css");
check(html.includes('<script src="site.js" defer></script>'), "index.html must load site.js with defer");
check(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), "index.html must not contain inline scripts");

// ---- Action wiring ----
const actionsBlock = js.slice(js.indexOf("const ACTIONS = {"), js.indexOf("// ---------- Event wiring ----------"));
const definedActions = new Set([...actionsBlock.matchAll(/^\s{4}"([a-z0-9-]+)":\s*\(/gm)].map((m) => m[1]));
const emittedActions = new Set([
  ...[...html.matchAll(/data-action="([a-zA-Z0-9_-]+)"/g)].map((m) => m[1]),
  ...[...js.matchAll(/data-action="([a-zA-Z0-9_-]+)"/g)].map((m) => m[1]),
]);
const unhandled = [...emittedActions].filter((action) => !definedActions.has(action));
check(unhandled.length === 0, `data-action values without an ACTIONS handler: ${unhandled.join(", ")}`);
const expectedCommands = [
  "toggle-theme", "hero-mode", "start-tour", "tour-run", "tour-next", "tour-skip", "reset-demo",
  "demo-tab", "titlebar-pill", "toggle-popover", "mode-set", "new-task", "demo-prompt", "demo-send",
  "delegation-step", "delegation-play", "delegation-reset", "simulate-sync-edit", "install-os",
  "install-method", "install-transport",
];
for (const action of expectedCommands) check(definedActions.has(action), `missing ACTIONS handler for ${action}`);

// ---- Simulation-only guarantees ----
check(!/\bfetch\s*\(|XMLHttpRequest|WebSocket|EventSource|sendBeacon|\bimport\s*\(/.test(js), "site.js must not perform network requests");
check(html.includes("Beta • Demo"), "page must label the demo as Beta • Demo");
check(html.includes("Simulation only"), "page must state that the demo is simulation only");
check(/not ToS-compliant/i.test(html), "page must disclose that Direct mode is not ToS-compliant");
check(!/sk-[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}/.test(html + js), "site files must not contain API-key-shaped strings");

// ---- CSS and supporting assets ----
for (const selector of [".demo-window", ".popover", ".tour-bubble", ".modal-backdrop", ".delegation-grid", ".tui-grid", ".install-grid", ".media"]) {
  check(css.includes(selector), `site.css is missing selector ${selector}`);
}
check(!/https?:\/\//i.test(game), "docs/demo/minecraft.html must stay fully offline (no URLs)");
check(game.includes("<canvas") && game.includes("requestAnimationFrame") && game.includes("hotbar"), "generated game demo looks incomplete");
check(sh.includes("ATOOL_TRANSPORT") && sh.includes('--transport "$ATOOL_TRANSPORT"'), "docs/install-online.sh must forward ATOOL_TRANSPORT");
check(ps1.includes("$env:ATOOL_TRANSPORT") && ps1.includes('"--transport", $env:ATOOL_TRANSPORT'), "docs/install-online.ps1 must forward ATOOL_TRANSPORT");
check(
  sh.includes("derive_checksum_url()") && sh.includes("releases/download/([^/]+)/") && sh.includes("api.github.com/repos/") && sh.includes("curl -fsSI -o /dev/null -w '%{redirect_url}'"),
  "docs/install-online.sh must derive the checksum URL from the GitHub redirect chain (not the CDN URL) with an API fallback",
);
check(
  ps1.includes("Get-AToolChecksumUrl") && ps1.includes("AllowAutoRedirect = $false") && ps1.includes("/releases/download/([^/]+)/") && ps1.includes("api.github.com/repos/"),
  "docs/install-online.ps1 must derive the checksum URL from the GitHub redirect chain (not the CDN URL) with an API fallback",
);
for (const name of ["ATOOL_NATIVE_ONLY", "ATOOL_NO_CONNECT", "ATOOL_CODEX_APP", "ATOOL_NO_CLI_LINK"]) {
  check(sh.includes(name) && ps1.includes(name), `installers must forward ${name}`);
}
check(sh.includes("--native-only") && ps1.includes("--native-only") && sh.includes("--no-connect") && ps1.includes("--no-connect") && sh.includes("--with-codex-app") && ps1.includes("--with-codex-app") && sh.includes("--no-cli-link") && ps1.includes("--no-cli-link"), "installers must forward the installer options");
check(js.includes("ATOOL_TRANSPORT") && js.includes("ATOOL_CONFIG_DIR"), "install configurator must generate env-based online commands");
check(js.includes("ATOOL_NATIVE_ONLY") && js.includes("ATOOL_NO_CONNECT") && js.includes("ATOOL_NO_CLI_LINK"), "install configurator must generate env-based installer options");
check(html.includes('data-method="release"') && js.includes('i.method === "release"') && js.includes("https://github.com/jx-0-rx/ATool/releases/latest/download") && js.includes("install-online.ps1"), "install configurator must offer direct GitHub Releases install");
for (const option of ["nativeOnly", "noConnect", "noReload", "noCliLink"]) check(html.includes(`data-install-option="${option}"`), `install configurator is missing the ${option} option`);
check(html.includes("Direct downloads from GitHub Releases") && html.includes("releases/latest/download/ATool-Setup.exe") && html.includes("releases/latest/download/install.cmd"), "website must link the direct release installers");
check(js.includes("ATool-Setup.exe") && js.includes("Unblock-File"), "Windows release method must download and run ATool-Setup.exe");
check(fs.readFileSync(path.join(docs, "install.cmd"), "utf8").includes("atool-bootstrap.mjs"), "install.cmd must run the Node.js bootstrap");
check(js.includes("atool-bootstrap.mjs") && js.includes('method === "cli"'), "install configurator must offer the cross-shell atool CLI bootstrap");

// ---- Real OpenCode UI demo (static bundle + in-browser mock backend) ----
const openCodeIndex = read("demo/opencode/index.html");
const openCodeBoot = read("demo/opencode/boot.js");
const mockApi = read("demo/opencode/mock-api.js");
const mockFixtures = read("demo/opencode/mock-fixtures.js");
let pluginGui = null;
try { pluginGui = JSON.parse(read("fixtures/plugin-gui.json".replace("fixtures/", "demo/opencode/fixtures/"))); } catch {}
check(openCodeIndex.includes('<script id="page"') && openCodeIndex.includes("app_bg.wasm"), "real OpenCode UI index.html looks like the served web bundle");
check(openCodeBoot.includes("/api/project") && openCodeBoot.includes("/api/session"), "OpenCode boot.js API probes are intact");
check(idSet.has("demo-mode-real") && idSet.has("demo-mode-sim") && idSet.has("real-demo-frame") && idSet.has("real-demo-loading") && idSet.has("real-demo-reset-btn"), "real UI demo shell elements are present");
check(js.includes('navigator.serviceWorker.register("./demo/opencode/sw.js"') && js.includes('scope: "./demo/opencode/"'), "site.js must register the mock service worker for the real UI scope");
check(css.includes(".demo-mode-bar") && (css.includes(".lab-window") || css.includes(".vm-window")) && css.includes(".vm-loading") && css.includes(".real-demo-guide"), "site.css must style the real UI shell and guide");
check(mockApi.includes("antigravity-local") && mockApi.includes("mock-fixtures.js") && mockApi.includes('"api/plugin/gui"') && mockApi.includes('"api/event"'), "mock backend must implement plugin GUI, RPCs and SSE events");
check(mockApi.includes("MOCK_RESET") && js.includes("MOCK_RESET"), "real UI demo supports a mock-backend reset");
check(!/fetch\(\s*["'`]https?:/i.test(mockApi), "mock backend must not fetch external URLs");
check(!/C:\\Users\\|C:\/Users\/|\/Users\/[A-Za-z0-9._-]+\/|\b(?:ghp_|github_pat_|sk-)[A-Za-z0-9_-]{8,}/i.test(mockApi + mockFixtures + read("demo/opencode/fixtures/plugin-gui.json")), "real UI fixtures must stay free of real user paths, credentials or tokens");
check(Boolean(pluginGui && pluginGui.data && Array.isArray(pluginGui.data.files) && pluginGui.data.files.length >= 5), "real ATool GUI plugin files are bundled in plugin-gui.json");
check(Boolean(pluginGui && pluginGui.data.files.some((f) => f.path === "init.js" && f.content.length > 10000) && pluginGui.data.files.some((f) => f.path === "render.js" && f.content.length > 10000)), "plugin-gui.json contains the real init.js and render.js");
check(fs.existsSync(path.join(docs, "demo/opencode/plugins", "btw.psbcpack")) && fs.existsSync(path.join(docs, "demo/opencode/fonts", "InterVariable.woff2")), "real UI static plugins and fonts are bundled");
check(html.includes("demo/opencode/LICENSE-OpenCode.txt") && html.includes("demo/opencode/README.md"), "page discloses the OpenCode bundle license and notes");
check(!fs.existsSync(path.join(docs, "demo/opencode/bridge.html")), "removed CLI/Android recreation bridge must not be published");
check(!js.includes("TUI_LOGO") && !js.includes("ANDROID_ICONS") && !js.includes("renderAndroidMarkdown") && !js.includes("bridge.html?t="), "site.js must not contain CLI/Android recreations or bridge code");
check(!html.includes("lab-client-cli") && !/id="lab-cli"/.test(html) && !html.includes("lab-android-view") && !html.includes("official-look recreations"), "index.html must not contain CLI/Android recreation markup or claims");
check(!css.includes(".android-phone") && !css.includes(".tui-home-logo") && !css.includes(".lab-bridge") && !css.includes("@font-face"), "site.css must not style the removed recreations");
check(css.includes('.lab-stage[data-client="remote"] .frame-viewport') && html.includes("OpenCode Web · Phone") && html.includes("not the native Android app"), "phone layout renders the official OpenCode UI at phone width and labels it clearly");
check(html.includes("not embedded or recreated") && html.includes("Bun/OpenTUI") && html.includes("Kotlin/Jetpack Compose") && html.includes("OpenCode CLI") && html.includes("Android app"), "page explains that native CLI/Android clients cannot run in a static page and links them instead");

// ---- Empty-by-default / privacy invariants ----
check(/const sessions = \[\];/.test(mockFixtures) && /const M = \{\};/.test(mockFixtures), "mock fixtures must start with no sessions or messages");
check(mockFixtures.includes("Demo Model") && mockFixtures.includes("Demo Antigravity Model") && mockFixtures.includes("/demo/workspace") && mockFixtures.includes('hostname: "demo"'), "mock fixtures must use generic demo models, projects and hostname");
check(mockApi.includes("return { groups: [], sessions: [] };") && mockApi.includes("No Antigravity conversations are included in the public demo") && mockApi.includes('agyVersion: "demo"') && mockApi.includes('binary: "/demo/agy"'), "mock backend must return empty usage/conversations and generic runtime metadata");
check(js.includes("const QUOTA_GROUPS = [];") && js.includes("const CONVERSATIONS = [];") && js.includes("const ORCHESTRATOR_MODELS = [") && js.includes('id: "demo-model-a"'), "lightweight simulation must start with no quota data or seeded conversations");
check(js.includes("No chat history is preloaded in this public demo") && js.includes("Quota data is not included in this public demo"), "lightweight simulation empty states must explain the absence of chats and quota data");
check(html.includes('<div class="chat" id="chat" aria-live="polite"></div>') && html.includes("Direct · public demo") && !html.includes("% left") && !html.includes(">Hola<"), "lightweight simulation HTML must render an empty chat and no quota values");
const publicDemoSources = [html, js, mockApi, mockFixtures, read("demo/opencode/fixtures/plugin-gui.json")].join("\n");
check(!/C:\\Users|C:\/Users|\/Users\/[A-Za-z0-9._-]+\/|(?:ghp_|github_pat_|sk-)[A-Za-z0-9_-]{8,}/.test(publicDemoSources), "public demo sources must stay free of personal paths and credentials");
check(!/gemini-4-neon|claude-sonnet-5-5|71\.2%|60\.3%/.test(publicDemoSources), "public demo sources must stay free of real quota values and account-specific model catalogs");
check(js.includes("antigravity_delegate") && js.includes("opencode-delegate"), "lightweight simulation keeps the delegation explainer and chain");
check(html.includes("demo/opencode/LICENSE-OpenCode.txt") && html.includes("demo/opencode/README.md"), "page links the OpenCode license and bundle notes");

if (failures.length) {
  for (const failure of failures) console.error("FAIL:", failure);
  console.error(`smoke-site: ${passed} passed, ${failures.length} failed`);
  process.exit(1);
}
console.log(`smoke-site: ${passed} checks passed`);
