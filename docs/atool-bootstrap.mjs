#!/usr/bin/env node

// app/scripts/atool-update.mjs
import crypto from "node:crypto";
import fs2 from "node:fs";
import os from "node:os";
import path2 from "node:path";
import { spawnSync } from "node:child_process";

// app/scripts/atool-archive.mjs
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
var MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
var MAX_ARCHIVE_TOTAL_BYTES = 512 * 1024 * 1024;
var MAX_ENTRY_BYTES = 512 * 1024 * 1024;
function entryPath(destination, rawName) {
  let name = String(rawName || "").replace(/\\/g, "/").replace(/^\.\//, "");
  if (!name || name === "." || name === "/") return void 0;
  if (name.includes("\0")) throw new Error("Archive contains an invalid file name");
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) throw new Error(`Archive entry uses an absolute path: ${name}`);
  const parts = name.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.some((part) => part === "..")) throw new Error(`Archive entry escapes the destination: ${name}`);
  if (parts.length === 0) return void 0;
  const root = path.resolve(destination);
  const target = path.resolve(root, ...parts);
  const relative = path.relative(root, target);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Archive entry escapes the destination: ${name}`);
  }
  return { target, isDirectory: name.endsWith("/") || String(rawName).endsWith("\\") };
}
function writeExtractedFile(file, data, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data, mode ? { mode } : void 0);
  if (process.platform !== "win32" && mode) {
    try {
      fs.chmodSync(file, mode);
    } catch {
    }
  }
}
function findZipEnd(buffer) {
  const min = Math.max(0, buffer.length - 22 - 65535);
  for (let offset = buffer.length - 22; offset >= min; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== 101010256) continue;
    const commentLength = buffer.readUInt16LE(offset + 20);
    if (offset + 22 + commentLength === buffer.length) return offset;
  }
  return -1;
}
function extractZip(buffer, destination) {
  if (buffer.length > MAX_ARCHIVE_BYTES) throw new Error(`Archive is larger than ${MAX_ARCHIVE_BYTES} bytes`);
  const end = findZipEnd(buffer);
  if (end < 0) throw new Error("The file is not a valid ZIP archive");
  const entries = buffer.readUInt16LE(end + 10);
  const directorySize = buffer.readUInt32LE(end + 12);
  const directoryOffset = buffer.readUInt32LE(end + 16);
  if (entries === 65535 || directoryOffset === 4294967295 || directorySize === 4294967295) {
    throw new Error("ZIP64 archives are not supported");
  }
  if (directoryOffset + directorySize > buffer.length) throw new Error("The ZIP directory is damaged");
  let offset = directoryOffset;
  let total = 0;
  let count = 0;
  for (let index = 0; index < entries; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 33639248) {
      throw new Error("The ZIP directory is damaged");
    }
    const flags = buffer.readUInt16LE(offset + 8);
    const method = buffer.readUInt16LE(offset + 10);
    if (flags & 1) throw new Error("Encrypted ZIP archives are not supported");
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const externalAttributes = buffer.readUInt32LE(offset + 38);
    const localOffset = buffer.readUInt32LE(offset + 42);
    if (offset + 46 + nameLength + extraLength + commentLength > buffer.length) throw new Error("The ZIP directory is damaged");
    const rawName = buffer.toString(flags & 2048 ? "utf8" : "latin1", offset + 46, offset + 46 + nameLength);
    offset += 46 + nameLength + extraLength + commentLength;
    if (compressedSize > MAX_ENTRY_BYTES || uncompressedSize > MAX_ENTRY_BYTES) {
      throw new Error(`Archive entry is too large: ${rawName}`);
    }
    const entry = entryPath(destination, rawName);
    if (!entry) continue;
    const unixMode = externalAttributes >>> 16 & 61951;
    const fileType = unixMode & 61440;
    if (fileType === 40960) throw new Error(`Archive contains a symbolic link: ${rawName}`);
    if (entry.isDirectory || fileType === 16384) {
      fs.mkdirSync(entry.target, { recursive: true });
      continue;
    }
    if (fileType !== 0 && fileType !== 32768) throw new Error(`Archive entry has an unsupported type: ${rawName}`);
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 67324752) {
      throw new Error(`The ZIP entry is damaged: ${rawName}`);
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    if (dataStart + compressedSize > buffer.length) throw new Error(`The ZIP entry is truncated: ${rawName}`);
    total += uncompressedSize;
    if (total > MAX_ARCHIVE_TOTAL_BYTES) throw new Error("The archive expands beyond the allowed size");
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    let data;
    if (method === 0) data = compressed;
    else if (method === 8) {
      try {
        data = zlib.inflateRawSync(compressed, { maxOutputLength: uncompressedSize + 1 });
      } catch (error) {
        if (error?.code === "ERR_BUFFER_TOO_LARGE") throw new Error(`The ZIP entry has an unexpected size: ${rawName}`);
        throw error;
      }
    } else throw new Error(`Unsupported ZIP compression method ${method} for ${rawName}`);
    if (data.length !== uncompressedSize) throw new Error(`The ZIP entry has an unexpected size: ${rawName}`);
    writeExtractedFile(entry.target, data, unixMode ? unixMode & 511 : 420);
    count += 1;
  }
  return count;
}
function readTarString(buffer, start, length) {
  let end = start;
  while (end < start + length && buffer[end] !== 0) end += 1;
  return buffer.toString("utf8", start, end).trim();
}
function readTarSize(header) {
  const text = readTarString(header, 124, 12);
  if (!text) return 0;
  if (text.charCodeAt(0) >= 128) throw new Error("TAR base-256 sizes are not supported");
  const size = Number.parseInt(text, 8);
  if (!Number.isFinite(size) || size < 0) throw new Error("TAR entry has an invalid size");
  return size;
}
function parsePax(data) {
  const result = {};
  let offset = 0;
  while (offset < data.length) {
    const space = data.indexOf(32, offset);
    if (space < 0) break;
    const length = Number.parseInt(data.toString("latin1", offset, space), 10);
    if (!Number.isFinite(length) || length <= 0 || offset + length > data.length) break;
    const record = data.toString("utf8", space + 1, offset + length).replace(/\n$/, "");
    const equals = record.indexOf("=");
    if (equals > 0) result[record.slice(0, equals)] = record.slice(equals + 1);
    offset += length;
  }
  return result;
}
function extractTar(buffer, destination) {
  if (buffer.length > MAX_ARCHIVE_TOTAL_BYTES) throw new Error("The archive expands beyond the allowed size");
  let offset = 0;
  let total = 0;
  let count = 0;
  let longName = "";
  let pax = {};
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const rawName = readTarString(header, 0, 100);
    const prefix = readTarString(header, 345, 155);
    const size = readTarSize(header);
    const mode = Number.parseInt(readTarString(header, 100, 8) || "644", 8) || 420;
    const type = String.fromCharCode(header[156] || 48);
    const dataStart = offset + 512;
    if (dataStart + size > buffer.length) throw new Error("The TAR archive is truncated");
    const data = buffer.subarray(dataStart, dataStart + size);
    offset = dataStart + Math.ceil(size / 512) * 512;
    if (type === "L") {
      longName = data.toString("utf8").replace(/\0+$/, "");
      continue;
    }
    if (type === "x") {
      pax = { ...pax, ...parsePax(data) };
      continue;
    }
    if (type === "g") continue;
    const name = pax.path || longName || (prefix ? `${prefix}/${rawName}` : rawName);
    if (type === "0" || type === "\0") {
      const entry = entryPath(destination, name);
      if (entry) {
        total += data.length;
        if (total > MAX_ARCHIVE_TOTAL_BYTES) throw new Error("The archive expands beyond the allowed size");
        writeExtractedFile(entry.target, data, process.platform === "win32" ? 420 : mode & 511);
        count += 1;
      }
    } else if (type === "5") {
      const entry = entryPath(destination, name.endsWith("/") ? name : `${name}/`);
      if (entry) fs.mkdirSync(entry.target, { recursive: true });
    } else if (type === "1" || type === "2") {
      throw new Error(`Archive contains a link entry: ${name}`);
    }
    longName = "";
    pax = {};
  }
  return count;
}
function extractArchive(archivePath, destination) {
  if (fs.statSync(archivePath).size > MAX_ARCHIVE_BYTES) {
    throw new Error(`Archive is larger than ${MAX_ARCHIVE_BYTES} bytes`);
  }
  const buffer = fs.readFileSync(archivePath);
  fs.mkdirSync(destination, { recursive: true });
  const lower = archivePath.toLowerCase();
  if (lower.endsWith(".zip") || buffer.length >= 4 && buffer.readUInt32LE(0) === 67324752) {
    return extractZip(buffer, destination);
  }
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz") || buffer[0] === 31 && buffer[1] === 139) {
    let raw;
    try {
      raw = zlib.gunzipSync(buffer, { maxOutputLength: MAX_ARCHIVE_TOTAL_BYTES });
    } catch (error) {
      throw new Error(`Could not decompress ${path.basename(archivePath)}: ${error instanceof Error ? error.message : String(error)}`);
    }
    return extractTar(raw, destination);
  }
  throw new Error(`Unsupported archive format: ${path.basename(archivePath)}`);
}

// app/scripts/atool-update.mjs
var REPO = "jx-0-rx/ATool";
var DEFAULT_RELEASE_API_URL = `https://api.github.com/repos/${REPO}/releases/latest`;
var MAX_METADATA_BYTES = 4 * 1024 * 1024;
var MAX_CHECKSUM_BYTES = 64 * 1024;
var MAX_REDIRECTS = 5;
var BACKUP_KEEP = 3;
var BACKUP_DIR = "antigravity-local-backups";
var LOG_FILE = "antigravity-update.log";
function homeDir(env = process.env) {
  return env.USERPROFILE || env.HOME || os.homedir();
}
function resolveConfigDir(env = process.env, override) {
  const configured = override || env.OPENCODE_CONFIG_DIR?.trim() || env.ATOOL_CONFIG_DIR?.trim();
  return path2.resolve(configured || path2.join(homeDir(env), ".config", "opencode"));
}
function resolveInstallDir(configDir) {
  return path2.join(configDir, "antigravity-local");
}
function resolveBackupDir(configDir, env = process.env) {
  return env.ATOOL_UPDATE_BACKUP_DIR?.trim() ? path2.resolve(env.ATOOL_UPDATE_BACKUP_DIR.trim()) : path2.join(configDir, BACKUP_DIR);
}
function resolveLogFile(configDir, env = process.env) {
  return env.ATOOL_UPDATE_LOG_FILE?.trim() ? path2.resolve(env.ATOOL_UPDATE_LOG_FILE.trim()) : path2.join(configDir, LOG_FILE);
}
function appendUpdateLog(configDir, env, { action, ok = true, version = "", message = "" }) {
  try {
    const file = resolveLogFile(configDir, env);
    fs2.mkdirSync(path2.dirname(file), { recursive: true });
    const stamp = (/* @__PURE__ */ new Date()).toISOString();
    const line = `${stamp} [${action}] ${ok ? "OK" : "ERROR"}${version ? ` version=${version}` : ""}${message ? ` ${String(message).replace(/[\r\n]+/g, " ")}` : ""}
`;
    fs2.appendFileSync(file, line, "utf8");
  } catch {
  }
}
function readPackageVersion(directory) {
  try {
    const parsed = JSON.parse(fs2.readFileSync(path2.join(directory, "package.json"), "utf8"));
    return typeof parsed?.version === "string" && parsed.version.trim() ? parsed.version.trim() : "";
  } catch {
    return "";
  }
}
function parseSemver(value) {
  const raw = String(value ?? "").trim().replace(/^v/i, "").split("+", 1)[0];
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?$/.exec(raw);
  if (!match) return void 0;
  return {
    parts: [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)],
    prerelease: (match[4] ?? "").split(".").filter(Boolean).map((part) => /^\d+$/.test(part) ? Number(part) : part)
  };
}
function compareVersions(left, right) {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) throw new Error(`Invalid version comparison: ${String(left)} vs ${String(right)}`);
  for (let index = 0; index < 3; index += 1) {
    if (a.parts[index] !== b.parts[index]) return a.parts[index] > b.parts[index] ? 1 : -1;
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index += 1) {
    const x = a.prerelease[index];
    const y = b.prerelease[index];
    if (x === void 0) return -1;
    if (y === void 0) return 1;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x > y ? 1 : -1;
    if (typeof x === "number") return -1;
    if (typeof y === "number") return 1;
    return String(x) > String(y) ? 1 : -1;
  }
  return 0;
}
function isLoopbackHost(hostname) {
  const host = String(hostname || "").replace(/^\[|\]$/g, "").toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1";
}
function assertSecureUrl(raw) {
  let url;
  try {
    url = new URL(String(raw));
  } catch {
    throw new Error(`Invalid release URL: ${String(raw)}`);
  }
  if (url.username || url.password) throw new Error("Release URLs must not contain credentials");
  if (url.protocol === "https:") return url;
  if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return url;
  throw new Error(`Release URLs must use HTTPS (got ${url.protocol}//${url.host})`);
}
function isGitHubHost(hostname) {
  return hostname === "github.com" || hostname === "api.github.com" || hostname.endsWith(".githubusercontent.com");
}
async function readLimitedBody(response, maxBytes, label = "Release response") {
  const reader = response.body?.getReader?.();
  if (!reader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error(`${label} exceeds ${maxBytes} bytes`);
    return buffer;
  }
  const chunks = [];
  let size = 0;
  for (; ; ) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks, size);
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {
      });
      throw new Error(`${label} exceeds ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
}
async function fetchLimited(url, { env = process.env, maxBytes = MAX_METADATA_BYTES, headers = {}, timeoutMs = 6e4 } = {}) {
  if (typeof fetch !== "function") throw new Error("Node.js 18+ with fetch is required to download releases");
  let current = assertSecureUrl(url);
  let requestHeaders = { "User-Agent": "atool-cli", ...headers };
  for (let hop = 0; ; hop += 1) {
    const response = await fetch(current, {
      method: "GET",
      redirect: "manual",
      headers: requestHeaders,
      signal: AbortSignal.timeout(timeoutMs)
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      try {
        await response.body?.cancel();
      } catch {
      }
      if (!location) throw new Error(`Release request redirect (${response.status}) has no Location header`);
      if (hop >= MAX_REDIRECTS) throw new Error("Release request redirected too many times");
      const next = assertSecureUrl(new URL(location, current).toString());
      if (next.origin !== current.origin) {
        requestHeaders = { ...requestHeaders };
        delete requestHeaders.Authorization;
      }
      current = next;
      continue;
    }
    const length = Number(response.headers.get("content-length") ?? "");
    if (Number.isFinite(length) && length > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
      }
      throw new Error(`Release response exceeds ${maxBytes} bytes`);
    }
    if (!response.ok) {
      const text = await readLimitedBody(response, MAX_CHECKSUM_BYTES).then(String, () => "");
      throw new Error(`Release request failed with HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ""}`);
    }
    return await readLimitedBody(response, maxBytes);
  }
}
async function fetchRelease({ env = process.env, tag = "", releaseApiUrl = "" } = {}) {
  const rawTag = String(tag || "").trim();
  const requestedTag = rawTag && !/^v/i.test(rawTag) ? `v${rawTag}` : rawTag;
  const feed = String(releaseApiUrl || env.ATOOL_RELEASE_API_URL?.trim() || DEFAULT_RELEASE_API_URL).trim();
  const apiUrl = requestedTag ? feed.replace(/\/latest\/?$/, `/tags/${encodeURIComponent(requestedTag)}`) : feed;
  const url = assertSecureUrl(apiUrl);
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  const token = env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim();
  if (token && isGitHubHost(url.hostname)) headers.Authorization = `Bearer ${token}`;
  const body = await fetchLimited(url, { env, headers, maxBytes: MAX_METADATA_BYTES });
  let parsed;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    throw new Error("The ATool release feed returned invalid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("The ATool release feed returned an invalid release");
  if (parsed.draft === true) throw new Error("The latest ATool release is a draft");
  const releaseTag = String(parsed.tag_name || "").trim();
  const version = releaseTag.replace(/^v/i, "");
  if (!releaseTag || !parseSemver(version)) throw new Error(`Release tag is not a valid version: ${releaseTag || "(missing)"}`);
  if (requestedTag && releaseTag.toLowerCase() !== requestedTag.toLowerCase()) {
    throw new Error(`The release feed returned ${releaseTag} instead of the requested ${requestedTag}`);
  }
  const assets = [];
  for (const asset of Array.isArray(parsed.assets) ? parsed.assets : []) {
    const name = typeof asset?.name === "string" ? asset.name.trim() : "";
    const rawUrl = typeof asset?.browser_download_url === "string" ? asset.browser_download_url : "";
    if (!name || !rawUrl) continue;
    let assetUrl;
    try {
      assetUrl = assertSecureUrl(rawUrl).toString();
    } catch {
      continue;
    }
    assets.push({
      name,
      url: assetUrl,
      size: typeof asset?.size === "number" && Number.isFinite(asset.size) && asset.size >= 0 ? asset.size : void 0
    });
  }
  return {
    tag: releaseTag,
    version,
    name: typeof parsed.name === "string" ? parsed.name.trim() : "",
    url: typeof parsed.html_url === "string" ? parsed.html_url.trim() : "",
    notes: typeof parsed.body === "string" ? parsed.body.trim().slice(0, 8e3) : "",
    publishedAt: typeof parsed.published_at === "string" ? parsed.published_at.trim() : "",
    assets
  };
}
function parseChecksum(text, archiveName) {
  const wanted = path2.basename(archiveName).toLowerCase();
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+\*?(.+?)\s*$/i.exec(line.trim());
    if (!match) continue;
    const name = path2.basename(match[2].replace(/\\/g, "/")).toLowerCase();
    if (name === wanted) return match[1].toLowerCase();
  }
  return void 0;
}
function pickAssets(release, platform) {
  const preferred = platform === "win32" ? ["ATool.zip", "ATool.tar.gz"] : ["ATool.tar.gz", "ATool.zip"];
  const archive = preferred.map((name) => release.assets.find((asset) => asset.name === name)).find(Boolean);
  const checksum = [`ATool-${release.tag}.sha256`, `ATool-v${release.version}.sha256`].map((name) => release.assets.find((asset) => asset.name === name)).find(Boolean);
  return { archive, checksum };
}
function timestampCompact(date = /* @__PURE__ */ new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}
function pruneBackups(root) {
  let entries = [];
  try {
    entries = fs2.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch {
    return;
  }
  const dirs = entries.map((entry) => {
    const dir = path2.join(root, entry.name);
    let mtime = 0;
    try {
      mtime = fs2.statSync(dir).mtimeMs;
    } catch {
    }
    return { dir, mtime };
  }).sort((a, b) => b.mtime - a.mtime);
  for (const stale of dirs.slice(BACKUP_KEEP)) {
    try {
      fs2.rmSync(stale.dir, { recursive: true, force: true });
    } catch {
    }
  }
}
function createInstallBackup(configDir, target, env = process.env) {
  if (!fs2.existsSync(target)) return "";
  const version = readPackageVersion(target) || "unknown";
  const root = resolveBackupDir(configDir, env);
  fs2.mkdirSync(root, { recursive: true });
  let backup = path2.join(root, `v${version}-${timestampCompact()}`);
  let suffix = 1;
  while (fs2.existsSync(backup)) {
    backup = path2.join(root, `v${version}-${timestampCompact()}-${suffix}`);
    suffix += 1;
  }
  fs2.cpSync(target, backup, { recursive: true });
  pruneBackups(root);
  return backup;
}
function runInstaller(extractDir, configDir, env, extraArgs = []) {
  const installer = path2.join(extractDir, "install.mjs");
  if (!fs2.existsSync(installer)) throw new Error("The downloaded release does not contain install.mjs");
  const result = spawnSync(process.execPath, [installer, "install", "--config-dir", configDir, ...extraArgs], {
    cwd: extractDir,
    env,
    stdio: "inherit",
    windowsHide: false
  });
  if (result.error) throw new Error(`Could not run the ATool installer: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`The ATool installer exited with code ${result.status}`);
}
async function installRelease({
  env = process.env,
  configDir,
  tag = "",
  releaseApiUrl = "",
  platform = process.platform,
  force = false,
  installArgs = ["--no-reload"],
  log = () => {
  }
} = {}) {
  const dir = resolveConfigDir(env, configDir);
  const target = resolveInstallDir(dir);
  const currentVersion = readPackageVersion(target);
  const release = await fetchRelease({ env, tag, releaseApiUrl });
  if (!force && currentVersion) {
    let comparison;
    try {
      comparison = compareVersions(release.version, currentVersion);
    } catch {
      comparison = 1;
    }
    if (comparison <= 0 && !tag) {
      return { installed: false, version: currentVersion, latestVersion: release.version };
    }
  }
  const { archive, checksum } = pickAssets(release, platform);
  if (!archive) {
    throw new Error(`Release v${release.version} has no downloadable ATool archive for ${platform}`);
  }
  if (!checksum) {
    throw new Error(`Release v${release.version} is missing its SHA-256 checksum asset; refusing an unverified update`);
  }
  if (archive.size !== void 0 && archive.size > MAX_ARCHIVE_BYTES) {
    throw new Error(`Release archive is larger than ${MAX_ARCHIVE_BYTES} bytes`);
  }
  log(`Downloading ${archive.name} (${release.tag})...`);
  const checksumText = (await fetchLimited(checksum.url, { env, maxBytes: MAX_CHECKSUM_BYTES, headers: { Accept: "text/plain" } })).toString("utf8");
  const expected = parseChecksum(checksumText, archive.name);
  if (!expected) throw new Error(`Checksum file does not contain an entry for ${archive.name}`);
  const archiveBuffer = await fetchLimited(archive.url, {
    env,
    maxBytes: MAX_ARCHIVE_BYTES,
    headers: { Accept: "application/octet-stream" },
    timeoutMs: 18e4
  });
  const actual = crypto.createHash("sha256").update(archiveBuffer).digest("hex");
  if (actual !== expected) {
    throw new Error(`Checksum mismatch for ${archive.name}: expected ${expected}, got ${actual}`);
  }
  const work = fs2.mkdtempSync(path2.join(os.tmpdir(), "atool-update-"));
  const archivePath = path2.join(work, archive.name);
  const extractDir = path2.join(work, "extracted");
  let backup = "";
  let previousVersion = currentVersion;
  try {
    fs2.writeFileSync(archivePath, archiveBuffer);
    extractArchive(archivePath, extractDir);
    const extractedVersion = readPackageVersion(path2.join(extractDir, "app"));
    if (!extractedVersion) throw new Error("The downloaded archive does not contain app/package.json");
    if (compareVersions(extractedVersion, release.version) !== 0) {
      throw new Error(`The downloaded archive is version ${extractedVersion}, expected ${release.version}; refusing to install`);
    }
    if (!fs2.existsSync(path2.join(extractDir, "app", "provider", "provider.mjs"))) {
      throw new Error("The downloaded archive is missing app/provider/provider.mjs");
    }
    backup = createInstallBackup(dir, target, env);
    try {
      log(`Installing ATool v${release.version} into ${target}...`);
      runInstaller(extractDir, dir, env, installArgs);
      const installedVersion = readPackageVersion(target);
      if (!installedVersion || compareVersions(installedVersion, release.version) !== 0) {
        throw new Error(`Installed version ${installedVersion || "(missing)"} does not match release ${release.version}`);
      }
      appendUpdateLog(dir, env, { action: "update", ok: true, version: installedVersion, message: `CLI updated from v${previousVersion || "none"} to v${installedVersion}` });
      return {
        installed: true,
        version: installedVersion,
        previousVersion: previousVersion || "",
        latestVersion: release.version,
        backup,
        archiveName: archive.name,
        sha256: actual,
        size: archiveBuffer.length
      };
    } catch (error) {
      if (backup) {
        try {
          fs2.rmSync(target, { recursive: true, force: true });
          fs2.cpSync(backup, target, { recursive: true });
        } catch {
        }
      }
      appendUpdateLog(dir, env, { action: "update", ok: false, version: release.version, message: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  } finally {
    try {
      fs2.rmSync(work, { recursive: true, force: true });
    } catch {
    }
  }
}

// app/scripts/atool-bootstrap.mjs
var help = `ATool bootstrap

Downloads, verifies and installs the latest ATool release, then leaves the
"atool" command ready to use in your user terminal.

Usage:
  node atool-bootstrap.mjs [options]

Options are forwarded to the ATool installer:
  --config-dir PATH     OpenCode config directory
  --transport MODE      acp (default) or direct
  --native-only         Skip optional Antigravity/Claude Code/Codex bridge plugins
  --no-connect          Do not connect Codex app/CLI, Hermes Agent, OpenClaw or Pi automatically
  --with-codex-app      Kept for compatibility: the Codex app is connected by default on Windows
  --no-reload           Do not run "opencode reload"
  --no-cli-link         Do not create the "atool" command shortcut
  --help, -h            Show this help

Environment:
  ATOOL_RELEASE_API_URL   Custom release feed (HTTPS; loopback HTTP allowed)
  GITHUB_TOKEN / GH_TOKEN Optional token to raise GitHub API rate limits
`;
async function main(argv = process.argv.slice(2)) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(help);
    return 0;
  }
  const forwarded = [];
  let configDir;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--config-dir") {
      configDir = argv[index + 1];
      if (!configDir || configDir.startsWith("--")) throw new Error("--config-dir requires a path");
      index += 1;
    } else if (arg.startsWith("--config-dir=")) {
      configDir = arg.slice("--config-dir=".length);
    } else {
      forwarded.push(arg);
    }
  }
  const result = await installRelease({
    env: process.env,
    configDir,
    force: true,
    installArgs: forwarded,
    log: (line) => console.log(line)
  });
  console.log(`ATool v${result.version} installed.`);
  console.log('Run "atool status" in a new terminal to see all detected apps and connections.');
  return 0;
}
main().then(
  (code) => {
    if (code) process.exitCode = code;
  },
  (error) => {
    console.error(`[X] ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
);
