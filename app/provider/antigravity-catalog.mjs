// app/src/acp.ts
import fs3 from "node:fs";
import os2 from "node:os";
import path3 from "node:path";
import { StringDecoder } from "node:string_decoder";

// app/scripts/agy-google-dir.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var GATEWAY_ENV_PREFIX = "AGY_LLM_GATEWAY_";
var RULE_FILES = ["GEMINI.md", "AGENTS.md"];
function homeDir(env) {
  return (process.platform === "win32" ? env.USERPROFILE : env.HOME)?.trim() || os.homedir();
}
function antigravityConfigPath(env = process.env) {
  const override = env.ATOOL_ANTIGRAVITY_CONFIG?.trim();
  return override ? path.resolve(override) : path.join(homeDir(env), ".gemini", "config", "config.json");
}
function gatewayStatePath(env) {
  const override = env.ATOOL_OPENCODE_GATEWAY_STATE?.trim();
  return override ? path.resolve(override) : path.join(homeDir(env), ".config", "opencode", "atool-opencode-gateway.json");
}
function googleDirPath(env) {
  const override = env.ATOOL_ANTIGRAVITY_GOOGLE_DIR?.trim();
  return override ? path.resolve(override) : path.join(homeDir(env), ".local", "share", "atool", "antigravity-google");
}
function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function isOpenCodeUrl(value) {
  try {
    const host = new URL(String(value ?? "")).hostname;
    return host === "opencode.ai" || host.endsWith(".opencode.ai");
  } catch {
    return false;
  }
}
function activeGateway(config) {
  const gateway = config?.gateway;
  return gateway && typeof gateway === "object" && gateway.enabled === true ? gateway : void 0;
}
function isAtoolGateway(gateway, env) {
  if (isOpenCodeUrl(gateway.url)) return true;
  const saved = readJson(gatewayStatePath(env)) ?? {};
  if (saved.mode === "direct" && saved.directUrl && gateway.url === saved.directUrl) return true;
  return Boolean(saved.token) && gateway.apiKey === saved.token;
}
function antigravityModelSource(env = process.env) {
  const config = readJson(antigravityConfigPath(env));
  const gateway = activeGateway(config);
  if (!gateway || isAtoolGateway(gateway, env)) return "google";
  const list = Array.isArray(config.models?.list) ? config.models.list : [];
  return JSON.stringify([gateway.url, list.map((model) => model?.modelId)]);
}
function writeIfChanged(file, content) {
  try {
    if (fs.readFileSync(file).equals(content)) return;
  } catch {
  }
  const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  fs.writeFileSync(temp, content, { mode: 384 });
  try {
    fs.renameSync(temp, file);
  } catch (error) {
    fs.rmSync(temp, { force: true });
    throw error;
  }
}
function samePath(left, right) {
  try {
    return fs.realpathSync(left) === fs.realpathSync(right);
  } catch {
    return false;
  }
}
function linkDirectory(target, link) {
  let existing;
  try {
    existing = fs.lstatSync(link);
  } catch {
  }
  if (existing) {
    if (samePath(target, link)) return;
    if (existing.isSymbolicLink()) fs.unlinkSync(link);
    else fs.rmdirSync(link);
  }
  try {
    fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (error?.code !== "EEXIST" || !samePath(target, link)) throw error;
  }
}
function googleGeminiDir(env = process.env) {
  const configFile = antigravityConfigPath(env);
  const config = readJson(configFile);
  const gateway = activeGateway(config);
  if (!gateway || !isAtoolGateway(gateway, env)) return void 0;
  const sourceConfig = path.dirname(configFile);
  const source = path.dirname(sourceConfig);
  const target = googleDirPath(env);
  const targetConfig = path.join(target, "config");
  fs.mkdirSync(targetConfig, { recursive: true, mode: 448 });
  const cliData = path.join(source, "antigravity-cli");
  fs.mkdirSync(cliData, { recursive: true });
  linkDirectory(cliData, path.join(target, "antigravity-cli"));
  for (const entry of fs.readdirSync(sourceConfig, { withFileTypes: true })) {
    const from = path.join(sourceConfig, entry.name);
    if (fs.statSync(from, { throwIfNoEntry: false })?.isDirectory()) {
      try {
        linkDirectory(from, path.join(targetConfig, entry.name));
      } catch (error) {
        if (error?.code !== "ENOTEMPTY" && error?.code !== "EEXIST") throw error;
      }
    }
  }
  for (const [from, to] of [
    [path.join(sourceConfig, "mcp_config.json"), path.join(targetConfig, "mcp_config.json")],
    ...RULE_FILES.map((name) => [path.join(source, name), path.join(target, name)])
  ]) {
    if (fs.existsSync(from)) writeIfChanged(to, fs.readFileSync(from));
    else fs.rmSync(to, { force: true });
  }
  const { gateway: _gateway, models: _models, ...rest } = config;
  writeIfChanged(path.join(targetConfig, "config.json"), Buffer.from(`${JSON.stringify(rest, null, 2)}
`));
  return target;
}
function googleAgyArgs(env = process.env) {
  const dir = googleGeminiDir(env);
  return dir ? ["--gemini_dir", dir] : [];
}
function agyProcessCwd(cwd, env = process.env, platform = process.platform) {
  return platform === "win32" && /^[\\/]{2}/.test(String(cwd ?? "")) ? homeDir(env) : cwd;
}
function withoutAtoolGatewayEnv(source, platform = process.platform) {
  const env = { ...source };
  if (platform === "win32") {
    for (const key of Object.keys(env)) if (/^WSL_/i.test(key)) delete env[key];
  }
  if (!isOpenCodeUrl(env.AGY_LLM_GATEWAY_URL)) return env;
  for (const key of Object.keys(env)) if (key.toUpperCase().startsWith(GATEWAY_ENV_PREFIX)) delete env[key];
  return env;
}

// app/scripts/windows-shim.mjs
import { spawn, spawnSync } from "node:child_process";
import fs2 from "node:fs";
import path2 from "node:path";
var WINDOWS = process.platform === "win32";
function isFile(file) {
  try {
    return fs2.statSync(file).isFile();
  } catch {
    return false;
  }
}
function pathDirs(env) {
  const value = env?.PATH ?? env?.Path ?? (WINDOWS ? "" : process.env.PATH ?? "");
  return String(value || "").split(path2.delimiter).filter(Boolean);
}
function locateOnPath(command, env, cwd) {
  if (!WINDOWS) return command;
  if (path2.isAbsolute(command) || command.includes("/") || command.includes("\\")) {
    if (!path2.isAbsolute(command) && cwd) return path2.resolve(cwd, command);
    return command;
  }
  const extensions = path2.extname(command) ? [""] : [".exe", ".com", ".cmd", ".bat", ""];
  for (const dir of pathDirs(env)) {
    for (const extension of extensions) {
      const candidate = path2.join(dir, command + extension);
      if (isFile(candidate)) return candidate;
    }
  }
  return command;
}
function nodeBinary(env) {
  if (/^node(?:\.exe)?$/i.test(path2.basename(process.execPath))) return process.execPath;
  const programs = env?.ProgramFiles || process.env.ProgramFiles;
  const found = [...pathDirs(env), ...pathDirs(process.env), ...programs ? [path2.join(programs, "nodejs")] : []].map((dir) => path2.join(dir, "node.exe")).find(isFile);
  if (!found) throw new Error("Node.js was not found. Install Node.js 18 or newer, which this program needs to run.");
  return found;
}
function nodeTarget(script, args, env) {
  return { command: nodeBinary(env), args: [script, ...args] };
}
function parseShim(file, args, depth, env) {
  let text;
  try {
    text = fs2.readFileSync(file, "utf8");
  } catch {
    return null;
  }
  const dir = path2.dirname(file);
  const candidates = [];
  const add = (raw) => {
    const cleaned = String(raw || "").trim().replace(/^["']|["']$/g, "");
    if (!cleaned) return;
    const resolved = path2.isAbsolute(cleaned) ? cleaned : path2.resolve(dir, cleaned);
    if (!candidates.includes(resolved)) candidates.push(resolved);
  };
  for (const match of text.matchAll(/(?:%~?dp0%?)[\\/]([^"\r\n]+)/gi)) {
    add(match[1].replace(/%\*.*$/, "").replace(/%dp0%.*$/i, ""));
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(":") || /^@?echo\b/i.test(line)) continue;
    if (/^(?:set|if|goto|call|exit|endlocal|title)\b/i.test(line)) continue;
    const quoted = [...line.matchAll(/"([^"]+)"/g)].map((match) => match[1].trim()).filter(Boolean);
    if (quoted.length >= 2 && /^node(?:\.exe)?$/i.test(path2.basename(quoted[0])) && /\.(?:js|cjs|mjs)$/i.test(quoted[1])) {
      const script = path2.isAbsolute(quoted[1]) ? quoted[1] : path2.resolve(dir, quoted[1]);
      if (isFile(script)) return nodeTarget(script, args, env);
    }
    const unquoted = /^@?node(?:\.exe)?\s+["']?([^"'\s]+\.(?:js|cjs|mjs))["']?\s+%\*/i.exec(line);
    if (unquoted) {
      const script = path2.isAbsolute(unquoted[1]) ? unquoted[1] : path2.resolve(dir, unquoted[1]);
      if (isFile(script)) return nodeTarget(script, args, env);
    }
    if (/%\*|%~/.test(line) && quoted.length > 0) {
      for (const token of quoted) {
        const candidate = path2.isAbsolute(token) ? token : path2.resolve(dir, token);
        if (isFile(candidate) && /\.(?:exe|com|cmd|bat)$/i.test(candidate)) add(candidate);
      }
    }
  }
  for (const candidate of candidates) {
    if (!isFile(candidate)) continue;
    if (/^node\.exe$/i.test(path2.basename(candidate))) continue;
    if (/\.(?:exe|com)$/i.test(candidate)) return { command: candidate, args };
    if (/\.(?:js|cjs|mjs)$/i.test(candidate)) return nodeTarget(candidate, args, env);
    if (/\.(?:cmd|bat)$/i.test(candidate) && depth < 4) {
      const nested = parseShim(candidate, args, depth + 1, env);
      if (nested) return nested;
    }
  }
  return null;
}
function resolveSpawnTarget(command, args = [], options = {}) {
  if (!WINDOWS) return { command, args };
  const env = options.env ?? process.env;
  let file = String(command);
  file = locateOnPath(file, env, options.cwd);
  if (!/\.(?:cmd|bat)$/i.test(file)) return { command: file, args };
  if (!isFile(file)) return { command: file, args };
  const target = parseShim(file, args, 0, env);
  if (target) return target;
  throw new Error(
    `Cannot start "${file}" safely: ATool could not resolve the batch file to an executable or Node script. Set ATOOL_CODEX_BIN / ATOOL_CLAUDE_BIN / ATOOL_OPENCODE_BIN / AGY_BIN to the real executable instead.`
  );
}
function spawnPortable(command, args = [], options = {}) {
  const target = resolveSpawnTarget(command, args, options);
  return spawn(target.command, target.args, options);
}
function killTree(child) {
  if (!child || child.exitCode !== null) return;
  try {
    if (WINDOWS && child.pid) {
      spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  } catch {
  }
}

// app/src/acp.ts
var AgyNotFoundError = class extends Error {
  constructor(binary) {
    super(
      `Antigravity CLI ("${binary}") was not found. Install Antigravity CLI, sign in with "agy", and make sure "agy" is on PATH (or set AGY_BIN).`
    );
    this.name = "AgyNotFoundError";
  }
};
function isExecutableFile(filePath) {
  try {
    const stat = fs3.statSync(filePath);
    if (!stat.isFile()) return false;
    fs3.accessSync(filePath, process.platform === "win32" ? fs3.constants.F_OK : fs3.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
function resolveAgyBinary(options) {
  const env = options?.env ?? process.env;
  const configured = options?.command?.trim() || env.AGY_BIN?.trim();
  if (configured) return configured;
  const names = process.platform === "win32" ? ["agy.exe", "agy.cmd", "agy"] : ["agy"];
  const pathValue = env.PATH ?? env.Path ?? "";
  const dirs = pathValue.split(path3.delimiter).filter(Boolean);
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path3.join(dir, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  const home = env.HOME || env.USERPROFILE || os2.homedir();
  const localAppData = env.LOCALAPPDATA || (home ? path3.join(home, "AppData", "Local") : void 0);
  const fallbacks = process.platform === "win32" ? [
    ...localAppData ? [path3.join(localAppData, "agy", "bin", "agy.exe")] : [],
    ...localAppData ? [path3.join(localAppData, "Programs", "Antigravity", "bin", "agy.exe")] : [],
    ...home ? [path3.join(home, ".local", "bin", "agy.exe")] : []
  ] : [
    ...home ? [path3.join(home, ".local", "bin", "agy"), path3.join(home, "bin", "agy")] : [],
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
    "/opt/Antigravity/bin/agy",
    "/usr/bin/agy"
  ];
  for (const candidate of fallbacks) {
    if (isExecutableFile(candidate)) return candidate;
  }
  return "agy";
}
var OAUTH_COLLIDING_ENV_KEYS = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS"];
function buildAgyEnv(source = process.env) {
  const env = withoutAtoolGatewayEnv(source);
  if (process.platform === "win32") {
    const doomed = new Set(OAUTH_COLLIDING_ENV_KEYS.map((key) => key.toLowerCase()));
    for (const key of Object.keys(env)) {
      if (doomed.has(key.toLowerCase())) delete env[key];
    }
  } else {
    for (const key of OAUTH_COLLIDING_ENV_KEYS) delete env[key];
  }
  return env;
}
var MAX_STDOUT_BUFFER_BYTES = 32 * 1024 * 1024;
var MAX_STDERR_LINES = 100;
var AcpProcess = class {
  proc;
  binary;
  options;
  nextId = 1;
  pending = /* @__PURE__ */ new Map();
  decoder = new StringDecoder("utf8");
  stderrDecoder = new StringDecoder("utf8");
  buffer = "";
  stderrLines = [];
  closed = false;
  exitNotified = false;
  disposed = false;
  constructor(options) {
    this.options = options;
    this.binary = options.binary ?? resolveAgyBinary();
    const args = [
      ...options.launcherArgs ?? [],
      "acp",
      "--stdio",
      "--process-per-session",
      "--disable-telemetry",
      ...options.extraArgs ?? []
    ];
    this.proc = spawnPortable(this.binary, args, {
      cwd: agyProcessCwd(options.cwd),
      env: options.env ?? buildAgyEnv(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true
    });
    this.proc.stdin.on("error", (error) => {
      this.closed = true;
      this.failAllPending(error instanceof Error ? error : new Error(String(error)));
    });
    this.proc.stdout.on("error", () => {
    });
    this.proc.stderr.on("error", () => {
    });
    this.proc.stdout.on("data", (chunk) => {
      this.buffer += this.decoder.write(chunk);
      if (this.buffer.length > MAX_STDOUT_BUFFER_BYTES) {
        this.failAllPending(new Error("agy acp output exceeded the buffer limit"));
        this.killImmediate();
        return;
      }
      let nl;
      while ((nl = this.buffer.indexOf("\n")) !== -1) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (line) this.handleLine(line);
      }
    });
    this.proc.stderr.on("data", (chunk) => {
      const text = this.stderrDecoder.write(chunk);
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        this.stderrLines.push(line);
        if (this.stderrLines.length > MAX_STDERR_LINES) this.stderrLines.shift();
      }
    });
    this.proc.on("error", (error) => {
      this.closed = true;
      const wrapped = error?.code === "ENOENT" ? new AgyNotFoundError(this.binary) : error instanceof Error ? error : new Error(String(error));
      this.failAllPending(wrapped);
      this.notifyExit(null, null, this.stderrLines.join("\n"));
    });
    this.proc.on("exit", (code, signal) => {
      this.closed = true;
      const tail = this.stderrLines.join("\n");
      this.failAllPending(
        new Error(`agy acp exited unexpectedly (code=${code}, signal=${signal})${tail ? `
${tail}` : ""}`)
      );
      this.notifyExit(code, signal, tail);
    });
  }
  get isClosed() {
    return this.closed || this.disposed;
  }
  notifyExit(code, signal, stderrTail) {
    if (this.exitNotified) return;
    this.exitNotified = true;
    this.options.onExit?.(code, signal, stderrTail);
  }
  failAllPending(error) {
    for (const [id, entry] of this.pending) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.cleanupAbort?.();
      this.pending.delete(id);
      entry.reject(error);
    }
  }
  handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      this.options.onLog?.("warn", "Invalid JSON line from agy acp", { line: line.slice(0, 300) });
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.id !== void 0 && msg.method === void 0) {
      const entry = this.pending.get(Number(msg.id));
      if (!entry) return;
      if (entry.timer) clearTimeout(entry.timer);
      entry.cleanupAbort?.();
      this.pending.delete(Number(msg.id));
      if (msg.error) {
        const message = typeof msg.error?.message === "string" ? msg.error.message : JSON.stringify(msg.error);
        const error = new Error(
          `${message}${msg.error?.code !== void 0 ? ` (ACP code ${msg.error.code})` : ""}`
        );
        error.acpCode = msg.error?.code;
        error.acpData = msg.error?.data;
        entry.reject(error);
      } else {
        entry.resolve(msg.result);
      }
      return;
    }
    if (msg.id !== void 0 && typeof msg.method === "string") {
      void this.handleServerRequest(msg.id, msg.method, msg.params);
      return;
    }
    if (msg.method === "session/update" && msg.params?.update) {
      const sessionId = String(msg.params.sessionId ?? "");
      this.options.onUpdate?.(sessionId, msg.params.update);
    }
  }
  async handleServerRequest(id, method, params) {
    if (method === "session/request_permission") {
      let outcome = { outcome: "cancelled" };
      try {
        if (this.options.onPermission) {
          outcome = await this.options.onPermission(params);
        }
      } catch (error) {
        this.options.onLog?.("warn", "Permission handler failed", {
          error: error instanceof Error ? error.message : String(error)
        });
      }
      this.write({ jsonrpc: "2.0", id, result: { outcome } });
      return;
    }
    try {
      const payload = params ?? {};
      if (method === "fs/read_text_file" && this.options.onReadTextFile) {
        const result = await this.options.onReadTextFile(payload);
        this.write({ jsonrpc: "2.0", id, result: { content: String(result?.content ?? "") } });
        return;
      }
      if (method === "fs/write_text_file" && this.options.onWriteTextFile) {
        await this.options.onWriteTextFile(payload);
        this.write({ jsonrpc: "2.0", id, result: {} });
        return;
      }
      if (method === "terminal/create" && this.options.onTerminalCreate) {
        const result = await this.options.onTerminalCreate(payload);
        this.write({ jsonrpc: "2.0", id, result: { terminalId: String(result?.terminalId ?? "") } });
        return;
      }
      if (method === "terminal/output" && this.options.onTerminalOutput) {
        const result = await this.options.onTerminalOutput(payload);
        this.write({ jsonrpc: "2.0", id, result });
        return;
      }
      if (method === "terminal/wait_for_exit" && this.options.onTerminalWaitForExit) {
        const result = await this.options.onTerminalWaitForExit(payload);
        this.write({ jsonrpc: "2.0", id, result });
        return;
      }
      if (method === "terminal/kill" && this.options.onTerminalKill) {
        await this.options.onTerminalKill(payload);
        this.write({ jsonrpc: "2.0", id, result: {} });
        return;
      }
      if (method === "terminal/release" && this.options.onTerminalRelease) {
        await this.options.onTerminalRelease(payload);
        this.write({ jsonrpc: "2.0", id, result: {} });
        return;
      }
    } catch (error) {
      this.options.onLog?.("warn", "ACP client method failed", {
        method,
        error: error instanceof Error ? error.message : String(error)
      });
      this.write({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: error instanceof Error ? error.message : String(error) }
      });
      return;
    }
    this.write({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Unsupported client method: ${method}` }
    });
  }
  write(payload) {
    if (this.isClosed) return false;
    if (!this.proc.stdin.writable || this.proc.stdin.destroyed) {
      return false;
    }
    try {
      this.proc.stdin.write(`${JSON.stringify(payload)}
`);
      return true;
    } catch {
      return false;
    }
  }
  request(method, params, options) {
    if (this.isClosed) {
      return Promise.reject(new Error(`Cannot call ${method}: the agy acp process is closed`));
    }
    if (options?.signal?.aborted) {
      return Promise.reject(new Error(`ACP request ${method} cancelled`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let timer;
      let cleanupAbort;
      const timeoutMs = options?.timeoutMs ?? 3e4;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (!this.pending.has(id)) return;
          this.pending.delete(id);
          cleanupAbort?.();
          reject(new Error(`ACP request ${method} timed out (${timeoutMs} ms)`));
        }, timeoutMs);
      }
      const signal = options?.signal;
      if (signal) {
        const onAbort = () => {
          if (!this.pending.has(id)) return;
          if (timer) clearTimeout(timer);
          this.pending.delete(id);
          reject(new Error(`ACP request ${method} cancelled`));
        };
        signal.addEventListener("abort", onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener("abort", onAbort);
      }
      this.pending.set(id, { resolve, reject, timer, cleanupAbort });
      const ok = this.write({ jsonrpc: "2.0", id, method, params });
      if (!ok) {
        if (timer) clearTimeout(timer);
        cleanupAbort?.();
        this.pending.delete(id);
        reject(new Error(`Could not send ACP request "${method}": the agy acp process is not accepting input`));
      }
    });
  }
  notify(method, params) {
    this.write({ jsonrpc: "2.0", method, params });
  }
  initialize(timeoutMs) {
    const clientCapabilities = {};
    const fsCapabilities = {};
    if (this.options.onReadTextFile) fsCapabilities.readTextFile = true;
    if (this.options.onWriteTextFile) fsCapabilities.writeTextFile = true;
    if (Object.keys(fsCapabilities).length > 0) clientCapabilities.fs = fsCapabilities;
    if (this.options.onTerminalCreate && this.options.onTerminalOutput && this.options.onTerminalWaitForExit && this.options.onTerminalKill && this.options.onTerminalRelease) {
      clientCapabilities.terminal = true;
    }
    return this.request("initialize", {
      protocolVersion: 1,
      clientCapabilities,
      clientInfo: { name: "opencode-antigravity-local", version: "0.1.0" }
    }, timeoutMs !== void 0 ? { timeoutMs } : void 0);
  }
  async authenticate(methodId = "oauth-personal", timeoutMs = 15e3) {
    try {
      return await this.request("authenticate", { methodId }, { timeoutMs });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/Method not found|Unsupported client method|-32601/i.test(message)) return void 0;
      if (/already (authenticated|logged in|signed in)/i.test(message)) return void 0;
      throw error;
    }
  }
  sessionParams(cwd, mcpServers, meta) {
    const params = { cwd, mcpServers: [...mcpServers] };
    if (meta && Object.keys(meta).length > 0) params._meta = meta;
    return params;
  }
  newSession(cwd, mcpServers = [], meta, timeoutMs = 3e4) {
    return this.request("session/new", this.sessionParams(cwd, mcpServers, meta), { timeoutMs });
  }
  resumeSession(sessionId, cwd, mcpServers = [], meta) {
    return this.request(
      "session/resume",
      { sessionId, ...this.sessionParams(cwd, mcpServers, meta) },
      { timeoutMs: 2e4 }
    );
  }
  closeSession(sessionId) {
    return this.request("session/close", { sessionId }, { timeoutMs: 1e4 });
  }
  setConfigOption(sessionId, configId, value) {
    return this.request("session/set_config_option", { sessionId, configId, value }, { timeoutMs: 1e4 });
  }
  setMode(sessionId, modeId) {
    return this.request("session/set_mode", { sessionId, modeId }, { timeoutMs: 1e4 });
  }
  prompt(sessionId, prompt, signal) {
    return this.request("session/prompt", { sessionId, prompt: [...prompt] }, { timeoutMs: 0, signal });
  }
  cancel(sessionId) {
    this.notify("session/cancel", { sessionId });
  }
  killImmediate() {
    killTree(this.proc);
  }
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.closed = true;
    this.failAllPending(new Error("agy acp process closed by the plugin"));
    try {
      this.proc.stdin.end();
    } catch {
    }
    killTree(this.proc);
    for (const stream of [this.proc.stdin, this.proc.stdout, this.proc.stderr]) {
      try {
        ;
        stream.destroy?.();
      } catch {
      }
    }
  }
};
var DEFAULT_THOUGHT_ORDER = ["low", "medium", "high", "xhigh"];
function buildCatalog(sessionResult) {
  const availableModels = sessionResult?.models?.availableModels ?? [];
  const configOptions = sessionResult?.configOptions ?? [];
  const modelOpt = configOptions.find((option) => option?.id === "model");
  const thoughtOpt = configOptions.find((option) => option?.id === "thought_level");
  const thoughtOrder = Array.isArray(thoughtOpt?.options) && thoughtOpt.options.length > 0 ? thoughtOpt.options.map((option) => String(option.value)).filter(Boolean) : DEFAULT_THOUGHT_ORDER;
  const baseList = Array.isArray(modelOpt?.options) ? modelOpt.options.filter((option) => option && option.value).map((option) => ({ value: String(option.value), name: String(option.name ?? option.value) })) : [];
  const availableIds = new Set(
    availableModels.map((item) => String(item?.modelId ?? "")).filter(Boolean)
  );
  if (baseList.length === 0) {
    const seen = /* @__PURE__ */ new Set();
    const models = [];
    for (const item of availableModels) {
      const modelId = String(item?.modelId ?? "");
      if (!modelId || seen.has(modelId)) continue;
      seen.add(modelId);
      models.push({
        id: modelId,
        name: String(item?.name ?? modelId).replace(/\s*\(ACP\)\s*$/i, "").trim() || modelId,
        family: modelId,
        variants: [],
        apiModelId: modelId
      });
    }
    return models;
  }
  const baseIds = new Set(baseList.map((base) => base.value));
  const catalog = baseList.map((base) => {
    const variants = [];
    const variantModelIds = {};
    for (const level of thoughtOrder) {
      const candidate = `${base.value}-${level}`;
      if (availableIds.has(candidate) && !baseIds.has(candidate) && !variants.includes(level)) {
        variants.push(level);
        variantModelIds[level] = candidate;
      }
    }
    const prefix = `${base.value}-`;
    for (const availableId of availableIds) {
      if (!availableId.startsWith(prefix) || baseIds.has(availableId)) continue;
      const suffix = availableId.slice(prefix.length);
      if (!suffix || suffix.includes("-") || variants.includes(suffix)) continue;
      variants.push(suffix);
      variantModelIds[suffix] = availableId;
    }
    const defaultVariant = variants.includes("medium") ? "medium" : variants.includes("high") ? "high" : variants[0];
    return {
      id: base.value,
      name: base.name.replace(/\s*\(ACP\)\s*$/i, "").trim() || base.value,
      family: base.value,
      variants,
      ...Object.keys(variantModelIds).length > 0 ? { variantModelIds } : {},
      ...variants.length === 0 ? { apiModelId: base.value } : {},
      ...defaultVariant ? { defaultVariant } : {}
    };
  });
  for (const item of availableModels) {
    const modelId = String(item?.modelId ?? "");
    if (!modelId || baseIds.has(modelId)) continue;
    const alreadyGrouped = catalog.some(
      (model) => model.apiModelId === modelId || model.variants.some(
        (level) => (model.variantModelIds?.[level] ?? `${model.id}-${level}`) === modelId
      )
    );
    if (alreadyGrouped) continue;
    catalog.push({
      id: modelId,
      name: String(item?.name ?? modelId).replace(/\s*\(ACP\)\s*$/i, "").trim() || modelId,
      family: modelId,
      variants: [],
      apiModelId: modelId
    });
  }
  return catalog;
}
async function discoverModels(options) {
  const proc = new AcpProcess({
    cwd: options.cwd,
    binary: options.binary,
    env: options.env,
    launcherArgs: options.launcherArgs,
    // Discover the Google account's models even while the Antigravity app is on
    // ATool's OpenCode gateway.
    extraArgs: googleAgyArgs(options.env)
  });
  try {
    await proc.initialize(options.timeoutMs);
    const auth = await proc.authenticate("oauth-personal", options.timeoutMs);
    const session = await proc.newSession(options.cwd, [], void 0, options.timeoutMs);
    const models = buildCatalog(session);
    const tier = auth?._meta?.antigravity?.tier?.name;
    return { models, ...typeof tier === "string" ? { tier } : {} };
  } finally {
    await proc.dispose();
  }
}

// app/src/model-catalog-api.ts
import fs8 from "node:fs";

// app/src/agy-auth.ts
import { execFile } from "node:child_process";
import fs5 from "node:fs";
import os3 from "node:os";
import path5 from "node:path";
import { promisify } from "node:util";

// app/src/runtime.ts
import fs4 from "node:fs";
import path4 from "node:path";
function findInPath(names) {
  const pathValue = process.env.PATH ?? process.env.Path ?? "";
  for (const dir of pathValue.split(path4.delimiter).filter(Boolean)) {
    for (const name of names) {
      const candidate = path4.join(dir, name);
      try {
        if (fs4.statSync(candidate).isFile()) return candidate;
      } catch {
      }
    }
  }
  return void 0;
}
function resolvePowerShell() {
  if (process.platform !== "win32") return void 0;
  const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
  const candidates = [
    path4.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    path4.join(process.env.ProgramFiles ?? "C:\\Program Files", "PowerShell", "7", "pwsh.exe"),
    findInPath(["pwsh.exe", "powershell.exe"])
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs4.statSync(candidate).isFile()) return candidate;
    } catch {
    }
  }
  return void 0;
}

// app/src/agy-auth.ts
var execFileAsync = promisify(execFile);
var KEYRING_SERVICE = "gemini";
var SLOTS = {
  unified: { account: "antigravity-unified", file: "antigravity-oauth-token-unified" },
  legacy: { account: "antigravity", file: "antigravity-oauth-token" }
};
var OAUTH_CLIENT_ID = process.env.ATOOL_ANTIGRAVITY_OAUTH_CLIENT_ID?.trim() || "884354919052-36trc1jjb3tguiac32ov6cod268c5blh.apps.googleusercontent.com";
var OAUTH_CLIENT_SECRET = process.env.ATOOL_ANTIGRAVITY_OAUTH_CLIENT_SECRET?.trim() || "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";
var OAUTH_TOKEN_URL = "https://oauth2.googleapis.com/token";
var TOKEN_REFRESH_MARGIN_MS = 2 * 60 * 1e3;
var TOKEN_REQUEST_TIMEOUT_MS = 15e3;
var RETRY_DELAYS_MS = [500, 1500, 4e3];
var AntigravitySignedOutError = class extends Error {
  name = "AntigravitySignedOutError";
};
var AntigravityRenewalUnavailableError = class extends Error {
  name = "AntigravityRenewalUnavailableError";
};
function isRecord(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
var POWERSHELL_READ_CREDENTIAL = String.raw`
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class OpenCodeAgyCredential {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public uint Flags;
    public uint Type;
    public string TargetName;
    public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist;
    public uint AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias;
    public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode, EntryPoint = "CredReadW")]
  public static extern bool CredRead(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("advapi32.dll", SetLastError = true)]
  public static extern void CredFree(IntPtr buffer);
  public static string Read(string target) {
    IntPtr pointer;
    if (!CredRead(target, 1, 0, out pointer)) {
      int error = Marshal.GetLastWin32Error();
      if (error == 1168) return ""; // ERROR_NOT_FOUND
      throw new System.ComponentModel.Win32Exception(error);
    }
    try {
      CREDENTIAL credential = (CREDENTIAL)Marshal.PtrToStructure(pointer, typeof(CREDENTIAL));
      byte[] bytes = new byte[credential.CredentialBlobSize];
      if (bytes.Length > 0) Marshal.Copy(credential.CredentialBlob, bytes, 0, bytes.Length);
      return Convert.ToBase64String(bytes);
    } finally {
      CredFree(pointer);
    }
  }
}
"@
[Console]::Out.Write([OpenCodeAgyCredential]::Read("__TARGET__"))
`;
function decodeJwtExpiry(token) {
  if (!token) return void 0;
  const parts = token.split(".");
  if (parts.length < 2) return void 0;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return typeof payload?.exp === "number" ? payload.exp * 1e3 : void 0;
  } catch {
    return void 0;
  }
}
function parseExpiry(value, accessToken) {
  let expiresAt = Number.NaN;
  if (typeof value === "number" && Number.isFinite(value)) expiresAt = value < 1e12 ? value * 1e3 : value;
  else if (typeof value === "string" && value.trim()) {
    expiresAt = Date.parse(value);
    if (!Number.isFinite(expiresAt)) {
      expiresAt = Date.parse(value.replace(/(\.\d{3})\d+/, "$1"));
    }
  }
  if (Number.isFinite(expiresAt)) return expiresAt;
  return decodeJwtExpiry(accessToken) ?? 0;
}
function parseAntigravityCredential(raw) {
  const parsed = JSON.parse(raw.replace(/^\uFEFF/, "").replace(/\u0000+$/g, "").trim());
  const token = isRecord(parsed?.token) ? parsed.token : parsed;
  const accessToken = typeof token?.access_token === "string" ? token.access_token : typeof token?.accessToken === "string" ? token.accessToken : void 0;
  const refreshToken = typeof token?.refresh_token === "string" ? token.refresh_token : typeof token?.refreshToken === "string" ? token.refreshToken : void 0;
  const expiresAt = parseExpiry(token?.expiry ?? token?.expires_at ?? token?.expiresAt, accessToken);
  const email = typeof parsed?.id_token_email === "string" ? parsed.id_token_email : typeof parsed?.email === "string" ? parsed.email : void 0;
  if (!accessToken && !refreshToken) throw new Error("The Antigravity credential does not contain OAuth tokens.");
  const authMethod = typeof parsed?.auth_method === "string" ? parsed.auth_method : void 0;
  return {
    accessToken,
    refreshToken,
    expiresAt,
    ...email ? { email } : {},
    ...authMethod ? { authMethod } : {}
  };
}
function decodeKeyringSecret(raw) {
  const text = raw.trim();
  if (text.startsWith("go-keyring-base64:")) {
    return Buffer.from(text.slice("go-keyring-base64:".length), "base64").toString("utf8");
  }
  if (text.startsWith("go-keyring-encoded:")) {
    return Buffer.from(text.slice("go-keyring-encoded:".length), "hex").toString("utf8");
  }
  if (!text.startsWith("{") && /^[A-Za-z0-9+/=\r\n]+$/.test(text)) {
    const decoded = Buffer.from(text, "base64").toString("utf8").trim();
    if (decoded.startsWith("{")) return decoded;
  }
  return raw;
}
var runCommand = async (command, args, options) => {
  const result = await execFileAsync(command, [...args], {
    windowsHide: true,
    timeout: 2e4,
    maxBuffer: 2 * 1024 * 1024,
    encoding: "utf8",
    ...options?.env ? { env: options.env } : {}
  });
  return String(result.stdout ?? "").trim();
};
function isIsolatedLinux() {
  if (fs5.existsSync("/.dockerenv") || fs5.existsSync("/run/.containerenv")) return true;
  try {
    return /microsoft|wsl/i.test(fs5.readFileSync("/proc/sys/kernel/osrelease", "utf8"));
  } catch {
    return false;
  }
}
function usesFileStorage(options) {
  const { env, platform } = options;
  if (/^(1|true)$/i.test(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE?.trim() ?? "")) return true;
  if (platform !== "darwin" && (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY)) return true;
  if (platform !== "linux") return false;
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP || env.KUBERNETES_SERVICE_HOST) return true;
  if (options.isolatedLinux ?? isIsolatedLinux()) return true;
  if (env.DBUS_SESSION_BUS_ADDRESS) return false;
  const runtimeDir = env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 0}`;
  return !fs5.existsSync(path5.join(runtimeDir, "bus"));
}
function commandFailure(error) {
  const failure = error;
  if (failure?.code === "ENOENT") return "command not found";
  if (failure?.killed) return "timed out";
  const stderr = String(failure?.stderr ?? "").split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  return stderr ?? (typeof failure?.code === "number" ? `exit code ${failure.code}` : "could not be read");
}
async function readKeyring(slot, platform, env, run) {
  const account = SLOTS[slot].account;
  if (platform === "win32") {
    const childEnv = Object.fromEntries(Object.entries(env).filter(([name]) => name.toLowerCase() !== "psmodulepath"));
    const script = POWERSHELL_READ_CREDENTIAL.replace("__TARGET__", `${KEYRING_SERVICE}:${account}`);
    const encoded = await run(
      resolvePowerShell() ?? "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { env: childEnv }
    );
    return Buffer.from(encoded, "base64").toString("utf8");
  }
  if (platform === "darwin") {
    return run("/usr/bin/security", ["find-generic-password", "-s", KEYRING_SERVICE, "-a", account, "-w"]);
  }
  return run("secret-tool", ["lookup", "service", KEYRING_SERVICE, "username", account]);
}
var KEYRING_NAMES = {
  win32: "Windows Credential Manager",
  darwin: "macOS Keychain"
};
async function readAntigravityCredential(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const run = options.run ?? runCommand;
  const envJson = env.ANTIGRAVITY_CREDENTIAL_JSON?.trim();
  if (envJson) return { ...parseAntigravityCredential(envJson), source: "ANTIGRAVITY_CREDENTIAL_JSON" };
  const geminiDir = path5.join(options.homeDir ?? os3.homedir(), ".gemini");
  const cliDir = path5.join(geminiDir, "antigravity-cli");
  const stores = usesFileStorage({ ...options, env, platform }) ? ["file", "keyring"] : ["keyring", "file"];
  const markers = {
    keyring: path5.join(geminiDir, "antigravity-unified-session"),
    file: path5.join(cliDir, "antigravity-oauth-token-unified-session")
  };
  const failures = [];
  const readSlot = async (store, slot) => {
    const name = store === "file" ? SLOTS[slot].file : SLOTS[slot].account;
    const source = `${store === "file" ? "agy session file" : KEYRING_NAMES[platform] ?? "Secret Service"} (${name})`;
    try {
      const file = path5.join(cliDir, SLOTS[slot].file);
      if (store === "file" && !fs5.existsSync(file)) return void 0;
      const raw = store === "file" ? fs5.readFileSync(file, "utf8") : await readKeyring(slot, platform, env, run);
      if (!raw.trim()) return void 0;
      return { ...parseAntigravityCredential(decodeKeyringSecret(raw)), source };
    } catch (error) {
      const code = error?.code;
      const missing = platform === "linux" && code === 1 && !error.stderr || platform === "darwin" && code === 44;
      const irrelevant = store === "keyring" && stores[0] === "file" && code === "ENOENT";
      if (!missing && !irrelevant) {
        const detail = error instanceof SyntaxError ? "invalid JSON" : code === void 0 ? "unreadable credential" : commandFailure(error);
        failures.push(`${source}: ${detail}`);
      }
      return void 0;
    }
  };
  for (const store of stores) {
    if (fs5.existsSync(markers[store])) {
      const active = await readSlot(store, "unified");
      if (active) return active;
      continue;
    }
    const found = [await readSlot(store, "legacy"), await readSlot(store, "unified")].filter((item) => item !== void 0);
    if (found.length > 0) return found.reduce((best, item) => item.expiresAt > best.expiresAt ? item : best);
  }
  const secretToolHint = platform === "linux" && failures.some((item) => item.includes("command not found")) ? " Install secret-tool (libsecret-tools on Debian/Ubuntu)." : "";
  throw new (failures.length > 0 ? Error : AntigravitySignedOutError)(
    `Direct mode could not read the Antigravity session.${failures.length > 0 ? ` ${failures.join("; ")}.` : " No saved session was found."}${secretToolHint} Run \`agy login\` as the same user that runs OpenCode, or use ACP mode.`
  );
}
async function checkDirectCredential(options = {}) {
  try {
    const credential = await readAntigravityCredential(options);
    return {
      ok: true,
      source: credential.source ?? "unknown",
      ...credential.authMethod ? { authMethod: credential.authMethod } : {}
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
var DirectTokenProvider = class {
  readCredential;
  fetchFn;
  now;
  sleep;
  cached;
  reading;
  refreshing;
  constructor(options = {}) {
    this.readCredential = options.readCredential ?? (() => readAntigravityCredential());
    this.fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.now = options.now ?? (() => Date.now());
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }
  /**
   * Reads the saved session. When it worked before in this process, a failed read is
   * repeated, and a store that stays unreadable falls back to the session in memory.
   * A store that stays empty means the user signed out, so the old session is dropped.
   */
  async loadCredential() {
    this.reading ??= (async () => {
      for (let attempt = 0; ; attempt++) {
        try {
          return await this.readCredential();
        } catch (error) {
          const known = this.cached;
          if (!known?.refreshToken) throw error;
          if (attempt < 2) {
            await this.sleep(RETRY_DELAYS_MS[attempt]);
            continue;
          }
          if (error instanceof AntigravitySignedOutError) {
            this.cached = void 0;
            throw error;
          }
          return known;
        }
      }
    })().finally(() => {
      this.reading = void 0;
    });
    return this.reading;
  }
  /** Asks Google for a new access token, repeating the request while the failure looks temporary. */
  async requestToken(refreshToken) {
    for (let attempt = 0; ; attempt++) {
      let detail;
      try {
        const response = await this.fetchFn(OAUTH_TOKEN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: OAUTH_CLIENT_ID,
            client_secret: OAUTH_CLIENT_SECRET,
            refresh_token: refreshToken,
            grant_type: "refresh_token"
          }).toString(),
          signal: AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS)
        });
        const text = await response.text();
        let parsed;
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = void 0;
        }
        if (response.ok && typeof parsed?.access_token === "string") {
          const expiresIn = typeof parsed.expires_in === "number" ? parsed.expires_in : 3600;
          return {
            accessToken: parsed.access_token,
            expiresAt: this.now() + expiresIn * 1e3,
            refreshToken: typeof parsed.refresh_token === "string" ? parsed.refresh_token : refreshToken
          };
        }
        detail = `${response.status}: ${parsed?.error_description ?? parsed?.error ?? text.slice(0, 300)}`;
        if (parsed?.error && response.status >= 400 && response.status < 500 && ![408, 429].includes(response.status)) {
          throw new SessionRejectedError(detail);
        }
      } catch (error) {
        if (error instanceof SessionRejectedError) throw error;
        detail = error instanceof Error ? error.message : String(error);
      }
      const delay = RETRY_DELAYS_MS[attempt];
      if (delay === void 0) {
        throw new AntigravityRenewalUnavailableError(
          `Could not reach Google to renew the Antigravity session (${detail}). You are still signed in; check the connection and try again.`
        );
      }
      await this.sleep(delay);
    }
  }
  async renew(credential) {
    const refreshToken = credential.refreshToken;
    if (!refreshToken) throw new SessionRejectedError("the saved session has no refresh_token");
    this.refreshing ??= this.requestToken(refreshToken).finally(() => {
      this.refreshing = void 0;
    });
    this.cached = await this.refreshing;
    return this.cached.accessToken;
  }
  /** Keeps and returns the saved token when it is valid for at least `marginMs`. */
  useSaved(credential, marginMs) {
    const { accessToken, expiresAt, refreshToken } = credential;
    if (!accessToken || expiresAt <= this.now() + marginMs) return void 0;
    this.cached = { accessToken, expiresAt, ...refreshToken ? { refreshToken } : {} };
    return accessToken;
  }
  async getAccessToken(forceRefresh = false) {
    if (!forceRefresh && this.cached && this.cached.expiresAt > this.now() + TOKEN_REFRESH_MARGIN_MS) {
      return this.cached.accessToken;
    }
    const credential = await this.loadCredential();
    const saved = forceRefresh ? void 0 : this.useSaved(credential, TOKEN_REFRESH_MARGIN_MS);
    if (saved) return saved;
    try {
      return await this.renew(credential);
    } catch (error) {
      const stillValid = forceRefresh ? void 0 : this.useSaved(credential, 5e3);
      if (stillValid) return stillValid;
      const latest = await this.loadCredential();
      if (latest.accessToken !== credential.accessToken) {
        const renewed = this.useSaved(latest, 5e3);
        if (renewed) return renewed;
      }
      if (!(error instanceof SessionRejectedError)) throw error;
      if (latest.refreshToken && latest.refreshToken !== credential.refreshToken) {
        try {
          return await this.renew(latest);
        } catch (second) {
          if (!(second instanceof SessionRejectedError)) throw second;
        }
      }
      this.cached = void 0;
      throw new Error(`Google no longer accepts the saved Antigravity session (${error.message}). Sign in again with \`agy login\`.`);
    }
  }
};
var SessionRejectedError = class extends Error {
};

// app/src/agy-version.ts
import { spawn as spawn2 } from "node:child_process";
import fs6 from "node:fs";
var AGY_USER_AGENT_FALLBACK_VERSION = "1.6.1";
var AGY_USER_AGENT_CLIENT_BUILD = "1048171266";
var DEFAULT_TIMEOUT_MS = 5e3;
var DEFAULT_CACHE_TTL_MS = 10 * 6e4;
var MAX_VERSION_OUTPUT_CHARS = 2048;
var buildCache = /* @__PURE__ */ new Map();
var inflight = /* @__PURE__ */ new Map();
function parseAgyVersion(output) {
  const text = String(output ?? "");
  const match = /(?:^|[^\d.])v?(\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.-]+)?)(?![\d.])/m.exec(text);
  return match ? match[1] : void 0;
}
function buildAgyCliUserAgent(version, options = {}) {
  const osType = options.osType ?? (process.platform === "win32" ? "windows" : process.platform === "darwin" ? "darwin" : "linux");
  const arch = options.arch ?? (process.arch === "arm64" ? "arm64" : "amd64");
  const detected = typeof version === "string" ? version.trim().replace(/^v/i, "") : "";
  const cliVersion = detected || AGY_USER_AGENT_FALLBACK_VERSION;
  const clientBuild = options.clientBuild ?? AGY_USER_AGENT_CLIENT_BUILD;
  return `antigravity/cli/${cliVersion} (aidev_client; os_type=${osType}; arch=${arch}; cl=${clientBuild}; auth_method=consumer; datacollection_opt_in=false; host_path=capture/1.0)`;
}
function cacheKeyFor(binary) {
  try {
    const stat = fs6.statSync(binary);
    return `${binary}|${stat.mtimeMs}|${stat.size}`;
  } catch {
    return binary;
  }
}
function runAgyVersion(binary, env, timeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let child;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        child?.kill();
      } catch {
      }
      finish(void 0);
    }, timeoutMs);
    timer.unref?.();
    try {
      const target = resolveSpawnTarget(binary, ["--version"], { env });
      child = spawn2(target.command, target.args, {
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"]
      });
    } catch {
      finish(void 0);
      return;
    }
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      if (stdout.length >= MAX_VERSION_OUTPUT_CHARS) return;
      stdout += chunk.slice(0, MAX_VERSION_OUTPUT_CHARS - stdout.length);
    });
    child.on("error", () => finish(void 0));
    child.on("close", (code) => {
      finish(code === 0 ? parseAgyVersion(stdout) : void 0);
    });
  });
}
async function readAgyClientBuild(binary) {
  let handle;
  try {
    handle = await fs6.promises.open(binary, "r");
    const stat = await handle.stat();
    const fileSize = stat.size;
    const marker = Buffer.from("Built on ");
    const chunkSize = 4 * 1024 * 1024;
    const overlap = 256;
    const buffer = Buffer.allocUnsafe(chunkSize + overlap);
    let position = 0;
    let carry = 0;
    while (position < fileSize) {
      const toRead = Math.min(chunkSize, fileSize - position);
      const { bytesRead } = await handle.read(buffer, carry, toRead, position);
      if (bytesRead <= 0) break;
      const total = carry + bytesRead;
      const view = buffer.subarray(0, total);
      let searchFrom = 0;
      while (true) {
        const markerIndex = view.indexOf(marker, searchFrom);
        if (markerIndex === -1) break;
        if (markerIndex >= 48) {
          const first = view.readUInt32LE(markerIndex - 48);
          const second = view.readUInt32LE(markerIndex - 16);
          if (first === second && first >= 1e8 && first < 2147483647) {
            return String(first);
          }
        }
        searchFrom = markerIndex + 1;
      }
      carry = Math.min(overlap, total);
      if (carry > 0) view.copy(buffer, 0, total - carry, total);
      position += bytesRead;
    }
  } catch {
    return void 0;
  } finally {
    try {
      await handle?.close();
    } catch {
    }
  }
  return void 0;
}
async function detectAgyBuildInfo(options = {}) {
  const env = options.env ?? process.env;
  const binary = options.binary?.trim() || resolveAgyBinary({ env });
  const key = cacheKeyFor(binary);
  const ttlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  if (!options.force) {
    const cached = buildCache.get(key);
    if (cached && Date.now() - cached.checkedAt < ttlMs) return cached.info;
  }
  const existing = inflight.get(key);
  if (existing) return existing;
  const pending = Promise.all([
    runAgyVersion(binary, env, options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    readAgyClientBuild(binary)
  ]).then(([version, clientBuild]) => {
    const info = {
      ...version ? { version } : {},
      ...clientBuild ? { clientBuild } : {}
    };
    buildCache.set(key, { checkedAt: Date.now(), info });
    return info;
  }).finally(() => {
    if (inflight.get(key) === pending) inflight.delete(key);
  });
  inflight.set(key, pending);
  return pending;
}

// app/src/model-meta.ts
import os4 from "node:os";
import path7 from "node:path";

// app/src/atomic-write.ts
import crypto from "node:crypto";
import fs7 from "node:fs";
import path6 from "node:path";
function writeFileAtomic(file, content, options = {}) {
  fs7.mkdirSync(path6.dirname(file), { recursive: true, mode: 448 });
  const tempPath = `${file}.tmp-${process.pid}-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;
  try {
    fs7.writeFileSync(tempPath, content, { encoding: "utf8", mode: options.mode ?? 384 });
    try {
      fs7.renameSync(tempPath, file);
    } catch {
      fs7.copyFileSync(tempPath, file);
      try {
        fs7.unlinkSync(tempPath);
      } catch {
      }
    }
  } catch (error) {
    try {
      fs7.unlinkSync(tempPath);
    } catch {
    }
    throw error;
  }
}

// app/src/model-meta.ts
function modelCatalogFile() {
  return process.env.ANTIGRAVITY_MODEL_CATALOG_FILE?.trim() || path7.join(os4.homedir(), ".config", "opencode", "antigravity-model-catalog.json");
}
function normalizeId(value) {
  return String(value ?? "").trim().toLowerCase();
}
function familyFromProviders(apiProvider, modelProvider, protocolFamily) {
  if (protocolFamily === "claude" || protocolFamily === "gpt" || protocolFamily === "gemini") {
    return protocolFamily;
  }
  const providers = `${String(apiProvider ?? "")} ${String(modelProvider ?? "")}`.toUpperCase();
  if (providers.trim() && providers.includes("ANTHROPIC")) return "claude";
  if (providers.trim() && providers.includes("OPENAI")) return "gpt";
  if (providers.trim() && (providers.includes("GOOGLE") || providers.includes("GEMINI"))) return "gemini";
  return void 0;
}
function classifyModelFamily(modelID, info) {
  const fromAgent = familyFromProviders(info?.apiProvider, info?.modelProvider, info?.protocolFamily);
  if (fromAgent) return fromAgent;
  const id = normalizeId(modelID);
  if (!id) return "unknown";
  if (/claude/.test(id)) return "claude";
  if (/gpt[-_.]?oss|(?:^|[/:_-])gpt(?:[-_.]|$)|^openai\//.test(id)) return "gpt";
  if (/gemini/.test(id)) return "gemini";
  return "unknown";
}
function writeCatalogMetadata(models) {
  try {
    if (antigravityModelSource() !== "google") return;
    const file = modelCatalogFile();
    const map = {};
    for (const model of models) {
      if (!model || typeof model.id !== "string" || !model.id) continue;
      map[model.id] = model;
    }
    const payload = JSON.stringify({ version: 2, updatedAt: Date.now(), models: map }, null, 2);
    writeFileAtomic(file, payload);
  } catch {
  }
}

// app/src/model-catalog-api.ts
var AGENT_MODELS_ENDPOINT = "https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels";
async function metadataUserAgent() {
  const info = await detectAgyBuildInfo();
  return buildAgyCliUserAgent(info.version, { clientBuild: info.clientBuild });
}
async function fetchAgentModelDetails(options = {}) {
  const endpoint = options.endpoint?.trim() || process.env.ANTIGRAVITY_MODELS_ENDPOINT?.trim() || AGENT_MODELS_ENDPOINT;
  const fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);
  let token;
  if (options.getAccessToken) {
    token = await options.getAccessToken();
  } else if (!options.tokenProvider && process.env.ANTIGRAVITY_ACCESS_TOKEN?.trim()) {
    token = process.env.ANTIGRAVITY_ACCESS_TOKEN.trim();
  } else {
    const provider = options.tokenProvider ?? new DirectTokenProvider({ fetch: fetchFn });
    token = await provider.getAccessToken();
  }
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 8e3;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  const signal = options.signal ? typeof AbortSignal.any === "function" ? AbortSignal.any([controller.signal, options.signal]) : controller.signal : controller.signal;
  try {
    const response = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": await metadataUserAgent(),
        "x-aicode-account-track": "consumer"
      },
      body: JSON.stringify({ project: "aicode-consumers" }),
      signal
    });
    const text = await response.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = void 0;
    }
    if (!response.ok) {
      const detail = parsed?.error?.message ?? parsed?.error?.status ?? text.slice(0, 200);
      throw new Error(`fetchAvailableModels HTTP ${response.status}: ${detail}`);
    }
    const models = parsed?.models;
    if (!models || typeof models !== "object" || Array.isArray(models)) {
      throw new Error("fetchAvailableModels returned an invalid catalog");
    }
    return models;
  } finally {
    clearTimeout(timer);
  }
}
async function loadAgentModelDetails() {
  const file = process.env.ANTIGRAVITY_MODEL_DETAILS_FILE?.trim();
  if (file) {
    try {
      const parsed = JSON.parse(fs8.readFileSync(file, "utf8"));
      const models = parsed?.models ?? parsed;
      if (models && typeof models === "object" && !Array.isArray(models)) {
        return models;
      }
    } catch {
    }
    return void 0;
  }
  if (process.env.ANTIGRAVITY_DISABLE_MODEL_METADATA === "1") return void 0;
  try {
    return await fetchAgentModelDetails();
  } catch {
    return void 0;
  }
}
function positiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : void 0;
}
function inputModalitiesFromAgentDetail(detail) {
  if (!detail) return void 0;
  const mimes = detail.supportedMimeTypes ? Object.entries(detail.supportedMimeTypes).filter(([, supported]) => supported === true).map(([mime]) => mime.toLowerCase()) : [];
  const modalities = /* @__PURE__ */ new Set(["text"]);
  if (detail.supportsImages === true || mimes.some((mime) => mime.startsWith("image/"))) {
    modalities.add("image");
  }
  if (mimes.some((mime) => mime.startsWith("audio/"))) modalities.add("audio");
  if (detail.supportsVideo === true || mimes.some((mime) => mime.startsWith("video/"))) {
    modalities.add("video");
  }
  if (detail.supportsPdf === true || mimes.includes("application/pdf")) modalities.add("pdf");
  const ordered = ["text", "image", "audio", "video", "pdf"].filter((item) => modalities.has(item));
  return ordered;
}
function fieldsFromAgentDetail(detail) {
  if (!detail) return {};
  const context = positiveNumber(detail.maxTokens);
  const output = positiveNumber(detail.maxOutputTokens);
  const inputModalities = inputModalitiesFromAgentDetail(detail);
  return {
    ...context !== void 0 ? { context } : {},
    ...output !== void 0 ? { output } : {},
    ...inputModalities ? { inputModalities } : {},
    ...inputModalities ? { outputModalities: ["text"] } : {},
    ...typeof detail.thinkingLevel === "string" || typeof detail.thinkingLevel === "number" ? { thinkingLevel: detail.thinkingLevel } : {},
    ...typeof detail.supportsThinking === "boolean" ? { supportsThinking: detail.supportsThinking } : {},
    ...typeof detail.supportsTemperature === "boolean" ? { supportsTemperature: detail.supportsTemperature } : {},
    ...typeof detail.apiProvider === "string" && detail.apiProvider ? { apiProvider: detail.apiProvider } : {},
    ...typeof detail.modelProvider === "string" && detail.modelProvider ? { modelProvider: detail.modelProvider } : {}
  };
}
function lookupAgentModelDetail(details, apiModelId, baseId, variant) {
  if (!details) return void 0;
  const lower = /* @__PURE__ */ new Map();
  for (const [key, detail] of Object.entries(details)) {
    if (detail && typeof detail === "object") lower.set(key.toLowerCase(), detail);
  }
  const keys = [];
  const push = (key) => {
    if (!key) return;
    const normalized = key.toLowerCase();
    if (!keys.includes(normalized)) keys.push(normalized);
  };
  const cleanApiId = apiModelId?.trim().replace(/@(?:default|latest)$/i, "");
  push(apiModelId);
  push(cleanApiId);
  if (apiModelId) push(`${apiModelId}-disabled`);
  if (baseId && variant) {
    push(`${baseId}-${variant}`);
    push(`${baseId}-tiered-${variant}`);
    push(`${baseId}-${variant}-disabled`);
  }
  if (baseId) {
    push(baseId);
    push(`${baseId}-tiered`);
    push(`${baseId}-disabled`);
  }
  for (const key of keys) {
    const detail = lower.get(key);
    if (detail && detail.disabled !== true) return detail;
  }
  const needles = [apiModelId, cleanApiId, baseId].filter((value) => typeof value === "string" && value.length > 0).map((value) => value.toLowerCase());
  const wantedVariant = variant?.toLowerCase();
  for (const [key, detail] of lower) {
    if (!detail || detail.disabled === true) continue;
    const matchesBase = needles.some(
      (needle) => key === needle || key.startsWith(`${needle}-`) || key.startsWith(`${needle}@`)
    );
    if (!matchesBase) continue;
    if (!wantedVariant || key.includes(`-${wantedVariant}`) || key === baseId?.toLowerCase()) {
      return detail;
    }
  }
  for (const key of keys) {
    const detail = lower.get(key);
    if (detail) return detail;
  }
  return void 0;
}
function protocolFamilyFor(modelID, detail) {
  const family = classifyModelFamily(modelID, {
    apiProvider: detail?.apiProvider,
    modelProvider: detail?.modelProvider
  });
  return family === "unknown" ? void 0 : family;
}
function enrichCatalogWithAgentMetadata(models, details) {
  return models.map((model) => {
    if (!details) {
      const protocolFamily2 = protocolFamilyFor(model.id);
      return protocolFamily2 ? { ...model, protocolFamily: protocolFamily2 } : { ...model };
    }
    const variants = Array.isArray(model.variants) ? [...model.variants] : [];
    if (variants.length === 0) {
      const apiModelId = model.apiModelId ?? model.variantModelIds?.[model.defaultVariant ?? ""] ?? model.id;
      const detail = lookupAgentModelDetail(details, apiModelId, model.id);
      const fields = fieldsFromAgentDetail(detail);
      const protocolFamily2 = protocolFamilyFor(model.id, detail);
      return {
        ...model,
        apiModelId,
        ...protocolFamily2 ? { protocolFamily: protocolFamily2 } : {},
        ...fields
      };
    }
    const variantModelIds = { ...model.variantModelIds ?? {} };
    const variantMeta = {};
    for (const variant of variants) {
      const apiModelId = variantModelIds[variant] ?? `${model.id}-${variant}`;
      variantModelIds[variant] = apiModelId;
      const detail = lookupAgentModelDetail(details, apiModelId, model.id, variant);
      variantMeta[variant] = {
        id: variant,
        apiModelId,
        ...fieldsFromAgentDetail(detail)
      };
    }
    const representativeKey = model.defaultVariant && variantMeta[model.defaultVariant] ? model.defaultVariant : variants[0];
    const representative = representativeKey ? variantMeta[representativeKey] : void 0;
    const representativeDetail = lookupAgentModelDetail(
      details,
      representative?.apiModelId,
      model.id,
      representative?.id
    );
    const protocolFamily = protocolFamilyFor(model.id, representativeDetail);
    return {
      ...model,
      variantModelIds,
      variantMeta,
      ...protocolFamily ? { protocolFamily } : {},
      ...representative?.context !== void 0 ? { context: representative.context } : {},
      ...representative?.output !== void 0 ? { output: representative.output } : {},
      ...representative?.inputModalities ? { inputModalities: representative.inputModalities } : {},
      ...representative?.outputModalities ? { outputModalities: representative.outputModalities } : {},
      ...representative?.thinkingLevel !== void 0 ? { thinkingLevel: representative.thinkingLevel } : {},
      ...typeof representative?.supportsThinking === "boolean" ? { supportsThinking: representative.supportsThinking } : {},
      ...typeof representative?.supportsTemperature === "boolean" ? { supportsTemperature: representative.supportsTemperature } : {},
      ...representative?.apiProvider ? { apiProvider: representative.apiProvider } : {},
      ...representative?.modelProvider ? { modelProvider: representative.modelProvider } : {}
    };
  });
}

// app/provider/antigravity-catalog.ts
async function syncAntigravityCatalog(options = {}) {
  const discovered = await discoverModels({
    cwd: options.cwd ?? process.cwd(),
    ...options.binary ? { binary: options.binary } : {},
    ...options.env ? { env: options.env } : {},
    ...options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}
  });
  const details = await loadAgentModelDetails();
  const enriched = enrichCatalogWithAgentMetadata(discovered.models, details);
  writeCatalogMetadata(enriched);
  return {
    models: enriched.length,
    ...typeof discovered.tier === "string" ? { tier: discovered.tier } : {}
  };
}
export {
  checkDirectCredential,
  syncAntigravityCatalog
};
