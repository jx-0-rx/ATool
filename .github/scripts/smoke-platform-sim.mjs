// Cross-platform simulator: runs ATool's discovery, install, persisted-env,
// notification and launcher flows under a simulated macOS (platform override +
// fake /Applications, Homebrew and ~/.local/bin layout + fake launchctl/
// osascript/bun binaries), then repeats the discovery sanity checks on the
// real host platform. POSIX hosts run the full fake-binary matrix; Windows
// hosts run the platform-override sections and skip POSIX binary execution.
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..")
const PRELOAD = path.join(ROOT, ".github", "scripts", "platform-sim-preload.cjs")
const POSIX = process.platform !== "win32"
const results = []
function record(name, ok, detail = "") {
  results.push({ name, ok, detail })
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` - ${detail}` : ""}`)
  if (!ok) process.exitCode = 1
}
function skip(name, why) {
  console.log(`SKIP ${name} - ${why}`)
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), "atool-platform-sim-"))
const home = path.join(work, "Users", "sim")
const stateDir = path.join(work, "state")
const localBin = path.join(home, ".local", "bin")
fs.mkdirSync(localBin, { recursive: true })
fs.mkdirSync(stateDir, { recursive: true })
fs.mkdirSync(path.join(home, "tmp"), { recursive: true })

function writeFake(file, code) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `#!/usr/bin/env node\n${code}\n`, { mode: 0o755 })
  try {
    fs.chmodSync(file, 0o755)
  } catch {}
  return file
}
const versionFake = (version) =>
  `const a=process.argv.slice(2); if(a[0]==='--version'||a[0]==='-v'||a[0]==='version'){console.log(${JSON.stringify(version)});process.exit(0)} if(a[0]==='login'){console.log('signed in');process.exit(0)} console.log(${JSON.stringify(version)});`

const fakeOpenCode = writeFake(path.join(localBin, "opencode"), versionFake("opencode v2.7.0-sim"))
const fakeClaude = writeFake(path.join(localBin, "claude"), versionFake("2.1.0 (Claude Code)"))
const fakeCodex = writeFake(path.join(localBin, "codex"), versionFake("codex-cli 0.180.0-sim"))
const fakeAgy = writeFake(path.join(localBin, "agy"), versionFake("1.6.6"))
writeFake(
  path.join(home, ".bun", "bin", "bun"),
  `const {spawnSync}=require('node:child_process'); const fs=require('node:fs'); const path=require('node:path');
   const args=process.argv.slice(2);
   if(args[0]==='-e' && String(args[1]||'').includes('versions.bun')){console.log('1.2.0');process.exit(0)}
   const preload=path.join(__dirname,'fake-bun-preload.cjs');
   const r=spawnSync(process.execPath,['--require',preload,...args],{stdio:'inherit',env:process.env});
   process.exit(r.status??1);`,
)
fs.writeFileSync(
  path.join(home, ".bun", "bin", "fake-bun-preload.cjs"),
  `try{Object.defineProperty(process,'versions',{value:{...process.versions,bun:'1.2.0'}})}catch{}\n`,
)
const fakeLaunchctl = writeFake(
  path.join(localBin, "launchctl"),
  `const fs=require('node:fs'); const path=require('node:path');
   const stateFile=path.join(process.env.ATOOL_SIM_STATE,'launchctl.json');
   fs.appendFileSync(path.join(process.env.ATOOL_SIM_STATE,'launchctl.log'), JSON.stringify({args:process.argv.slice(2),envValue:typeof process.env.ATOOL_PERSIST_VALUE})+'\\n');
   let state={}; try{state=JSON.parse(fs.readFileSync(stateFile,'utf8'))}catch{}
   const [op,name,value]=process.argv.slice(2);
   if(op==='setenv'){state[name]=value;fs.writeFileSync(stateFile,JSON.stringify(state))}
   else if(op==='unsetenv'){delete state[name];fs.writeFileSync(stateFile,JSON.stringify(state))}
   else if(op==='getenv'){if(state[name])console.log(state[name]);else process.exit(1)}
   process.exit(0)`,
)
writeFake(
  path.join(localBin, "osascript"),
  `const fs=require('node:fs'); const path=require('node:path'); fs.appendFileSync(path.join(process.env.ATOOL_SIM_STATE,'osascript.log'), process.argv.slice(2).join(' ')+'\\n');`,
)

// Absolute macOS locations, only on POSIX hosts where we can create them.
const createdAbs = []
function tryCreateAbs(file) {
  if (!POSIX || fs.existsSync(file)) return null
  try {
    writeFake(file, versionFake("bundled-sim"))
    createdAbs.push(file)
    return file
  } catch {
    try {
      const tmpFake = path.join(work, `abs-${createdAbs.length}.fake`)
      writeFake(tmpFake, versionFake("bundled-sim"))
      const r = spawnSync("sudo", ["-n", "install", "-D", "-m", "755", tmpFake, file], { encoding: "utf8", timeout: 15_000 })
      fs.rmSync(tmpFake, { force: true })
      if (r.status !== 0) return null
      createdAbs.push(file)
      return file
    } catch {
      return null
    }
  }
}
const bundledOpenCode = tryCreateAbs("/Applications/OpenCode.app/Contents/MacOS/opencode-cli")
const homebrewOpenCode = tryCreateAbs("/opt/homebrew/bin/opencode")

function simEnv({ pathValue, shell = "/bin/zsh", extra = {} }) {
  return {
    PATH: pathValue,
    HOME: home,
    SHELL: shell,
    TMPDIR: path.join(home, "tmp"),
    LANG: "C.UTF-8",
    ATOOL_SIM_PLATFORM: "darwin",
    ATOOL_SIM_STATE: stateDir,
    ATOOL_CODEX_BIN: fakeCodex,
    ...extra,
  }
}
const nodeDir = path.dirname(process.execPath)
// The notify check imports TypeScript sources directly (like the other TS
// smoke tests, which CI runs under Node 24). Node < 22.6 cannot strip types,
// so that single check is skipped there instead of failing; Node 22.6-23.x
// needs the explicit flag, Node >= 24 strips types by default.
const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number)
const canStripTypes = nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 6)
const stripTypesArgs = canStripTypes && nodeMajor < 24 ? ["--experimental-strip-types"] : []
function runSim(args, env, nodeArgs = []) {
  return spawnSync(process.execPath, ["--require", PRELOAD, ...nodeArgs, ...args], {
    cwd: ROOT,
    env,
    encoding: "utf8",
    timeout: 120_000,
  })
}
const minimalPath = `${nodeDir}:/usr/bin:/bin`

try {
  // 0. Platform override sanity on every host.
  {
    const r = runSim(["-e", "console.log(process.platform)"], simEnv({ pathValue: minimalPath }))
    record("preload overrides process.platform to darwin", r.status === 0 && r.stdout.trim() === "darwin", r.stdout.trim())
  }

  if (!POSIX) {
    skip("macOS fake-binary matrix", "POSIX host required for shebang fakes; run under WSL/Linux/macOS");
  } else {
    // 1. Discovery through PATH.
    {
      const env = simEnv({ pathValue: `${localBin}:${minimalPath}` })
      const r = runSim([path.join(ROOT, "app", "scripts", "atool.mjs"), "status", "--json"], env)
      const j = JSON.parse(r.stdout)
      record("darwin-sim: platform reported as darwin", j.cli.platform === "darwin")
      record("darwin-sim: opencode found on PATH", j.apps.opencode.cli === fakeOpenCode, j.apps.opencode.cli)
      record("darwin-sim: claude found on PATH", j.apps.claude.cli === fakeClaude, j.apps.claude.cli)
      record("darwin-sim: codex found via ATOOL_CODEX_BIN/PATH", j.apps.codex.cli === fakeCodex, j.apps.codex.cli)
    }
    // 2. Discovery without bin dirs on PATH: bundled app or ~/.local/bin fallback.
    {
      const env = simEnv({ pathValue: minimalPath })
      const r = runSim([path.join(ROOT, "app", "scripts", "atool.mjs"), "status", "--json"], env)
      const j = JSON.parse(r.stdout)
      const expected = bundledOpenCode || fakeOpenCode
      record("darwin-sim: opencode found without PATH (bundled or ~/.local/bin)", j.apps.opencode.cli === expected, j.apps.opencode.cli)
    }
    // 3. Homebrew discovery when .local/bin copy is temporarily removed.
    if (homebrewOpenCode) {
      const hidden = `${fakeOpenCode}.hidden`
      fs.renameSync(fakeOpenCode, hidden)
      try {
        const env = simEnv({ pathValue: `/opt/homebrew/bin:${minimalPath}` })
        const r = runSim([path.join(ROOT, "app", "scripts", "atool.mjs"), "status", "--json"], env)
        const j = JSON.parse(r.stdout)
        record("darwin-sim: opencode found in /opt/homebrew/bin", j.apps.opencode.cli === homebrewOpenCode || j.apps.opencode.cli === bundledOpenCode, j.apps.opencode.cli)
      } finally {
        fs.renameSync(hidden, fakeOpenCode)
      }
    } else {
      skip("darwin-sim: Homebrew discovery", "could not create /opt/homebrew/bin/opencode")
    }
    // 4. Install/check/uninstall cycle under simulated darwin + zsh.
    {
      const configDir = path.join(work, "config")
      fs.writeFileSync(path.join(home, ".zshrc"), "# user zshrc\n")
      const env = simEnv({ pathValue: minimalPath })
      const install = runSim([path.join(ROOT, "install.mjs"), "install", "--config-dir", configDir, "--no-reload"], env)
      record("darwin-sim: install exits 0", install.status === 0, (install.stderr || "").slice(0, 200))
      const rc = fs.readFileSync(path.join(home, ".zshrc"), "utf8")
      record("darwin-sim: .zshrc gained ATool PATH line", rc.includes("# Added by ATool") && rc.includes(".local/bin") && rc.includes("# user zshrc"), rc)
      record("darwin-sim: atool shim executable in ~/.local/bin", fs.existsSync(path.join(localBin, "atool")))
      const check = runSim([path.join(ROOT, "install.mjs"), "check", "--config-dir", configDir], env)
      record("darwin-sim: check runs", check.status === 0, (check.stdout || "").split("\n").slice(0, 2).join(" | "))
      const again = runSim([path.join(ROOT, "install.mjs"), "install", "--config-dir", configDir, "--no-reload"], env)
      const rc2 = fs.readFileSync(path.join(home, ".zshrc"), "utf8")
      const markers = (rc2.match(/# Added by ATool/g) || []).length
      record("darwin-sim: reinstall is PATH-idempotent", again.status === 0 && markers === 1, `markers=${markers}`)
      const uninstall = runSim([path.join(ROOT, "install.mjs"), "uninstall", "--config-dir", configDir, "--no-reload"], env)
      const rc3 = fs.readFileSync(path.join(home, ".zshrc"), "utf8")
      record("darwin-sim: uninstall cleans PATH line and shim", uninstall.status === 0 && !rc3.includes("# Added by ATool") && !fs.existsSync(path.join(localBin, "atool")))
    }
    // 5. persisted-env darwin branch with fake launchctl.
    {
      const child = path.join(stateDir, "persist-test.mjs")
      fs.writeFileSync(
        child,
        `import { setPersistedUserEnv, readPersistedUserEnv, removePersistedUserEnv } from ${JSON.stringify(path.join(ROOT, "app", "scripts", "gateway", "persisted-env.mjs"))};
         const s=setPersistedUserEnv('ATOOL_SIM_TEST','s3cr3t-value'); console.log('SET', s.ok);
         console.log('READ', readPersistedUserEnv('ATOOL_SIM_TEST'));
         const r=removePersistedUserEnv('ATOOL_SIM_TEST'); console.log('REMOVE', r.ok);
         console.log('AFTER', readPersistedUserEnv('ATOOL_SIM_TEST') ?? 'unset');\n`,
      )
      const env = simEnv({ pathValue: `${localBin}:${minimalPath}` })
      const r = runSim([child], env)
      const log = fs.existsSync(path.join(stateDir, "launchctl.log")) ? fs.readFileSync(path.join(stateDir, "launchctl.log"), "utf8") : ""
      record("darwin-sim: persisted-env set/read/remove via launchctl", r.status === 0 && r.stdout.includes("SET true") && r.stdout.includes("READ s3cr3t-value") && r.stdout.includes("REMOVE true") && r.stdout.includes("AFTER unset"), r.stdout)
      record("darwin-sim: secret passed via env, not sh argv", log.includes('"envValue":"string"'), log.trim().split("\n")[0] || "")
    }
    // 6. desktop-notify darwin branch with fake osascript.
    if (!canStripTypes) {
      skip("darwin-sim: desktop notification via osascript", `Node ${process.versions.node} cannot import .ts sources; run under Node >= 22.6 (CI uses Node 24)`)
    } else {
      const child = path.join(stateDir, "notify-test.mjs")
      fs.writeFileSync(
        child,
        `import { showDesktopNotification } from ${JSON.stringify(path.join(ROOT, "app", "src", "desktop-notify.ts"))};
         console.log('NOTIFY', showDesktopNotification('-rf title','hello message'));\n`,
      )
      const env = simEnv({ pathValue: `${localBin}:${minimalPath}` })
      const r = runSim([child], env, stripTypesArgs)
      let log = ""
      const logFile = path.join(stateDir, "osascript.log")
      for (let attempt = 0; attempt < 20 && !log; attempt += 1) {
        if (fs.existsSync(logFile)) log = fs.readFileSync(logFile, "utf8")
        if (!log) spawnSync(process.execPath, ["-e", "setTimeout(()=>{},100)"])
      }
      const detail = log.trim() || `${r.status} ${(r.stderr || "").trim().slice(0, 200)}`
      record("darwin-sim: desktop notification via osascript", r.status === 0 && r.stdout.includes("NOTIFY true") && log.includes("display notification"), detail)
    }
    // 7. Bun resolution for Codex launch under simulated darwin.
    {
      const child = path.join(stateDir, "bun-test.mjs")
      const fakeBun = path.join(home, ".bun", "bin", "bun")
      fs.writeFileSync(
        child,
        `import { resolveBun } from ${JSON.stringify(path.join(ROOT, "app", "scripts", "claude-launch.mjs"))};
         console.log('BUN', resolveBun(process.env));\n`,
      )
      const env = simEnv({ pathValue: minimalPath })
      const r = runSim([child], env)
      record("darwin-sim: resolveBun finds ~/.bun/bin/bun", r.status === 0 && r.stdout.includes(`BUN ${fakeBun}`), `${r.status} ${(r.stdout || r.stderr || "").trim().slice(0, 160)}`)
    }
    // 8. Gateway doctor under simulated darwin.
    {
      const env = simEnv({ pathValue: minimalPath })
      const r = runSim([path.join(ROOT, "app", "scripts", "opencode-gateway.mjs"), "--doctor", "--json"], env)
      let ok = false
      try {
        ok = JSON.parse(r.stdout).platform === "darwin"
      } catch {}
      record("darwin-sim: gateway doctor reports darwin", r.status === 0 && ok)
    }
  }

  // Real-host sanity: status JSON parses and reports the real platform.
  {
    const r = spawnSync(process.execPath, [path.join(ROOT, "app", "scripts", "atool.mjs"), "status", "--json"], {
      cwd: ROOT,
      env: { ...process.env },
      encoding: "utf8",
      timeout: 120_000,
    })
    let ok = false
    try {
      ok = JSON.parse(r.stdout).cli.platform === process.platform
    } catch {}
    record(`real-host (${process.platform}): status JSON platform matches`, r.status === 0 && ok)
  }
} finally {
  for (const file of createdAbs.reverse()) {
    try {
      fs.rmSync(file, { force: true })
    } catch {}
    if (fs.existsSync(file)) {
      try {
        spawnSync("sudo", ["-n", "rm", "-f", file], { timeout: 15_000 })
      } catch {}
    }
    let dir = path.dirname(file)
    while (dir && dir !== "/Applications" && dir !== "/opt/homebrew/bin" && dir !== "/") {
      let removed = false
      try {
        fs.rmdirSync(dir)
        removed = true
      } catch {
        try {
          removed = spawnSync("sudo", ["-n", "rmdir", dir], { timeout: 15_000 }).status === 0
        } catch {}
      }
      if (!removed) break
      dir = path.dirname(dir)
    }
    // Remove the top-level dirs too when they ended up empty (rmdir is a no-op
    // failure when a real install lives there, so this is safe on real Macs).
    try {
      spawnSync("sudo", ["-n", "rmdir", "/Applications", "/opt/homebrew/bin", "/opt/homebrew"], { timeout: 15_000 })
    } catch {}
  }
  try {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch {}
}

const failed = results.filter((r) => !r.ok)
console.log(`\nPlatform simulator: ${results.length - failed.length}/${results.length} checks passed`)
if (failed.length > 0) process.exit(1)
console.log("OK platform simulator")
