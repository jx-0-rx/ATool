// Minimal, dependency-free ZIP and TAR.GZ extractor for ATool releases.
// Pure Node.js so Windows never needs PowerShell, tar.exe or unzip. Entry names
// are validated so an archive cannot write outside the destination folder.

import fs from "node:fs"
import path from "node:path"
import zlib from "node:zlib"

export const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024
const MAX_ARCHIVE_TOTAL_BYTES = 512 * 1024 * 1024
const MAX_ENTRY_BYTES = 512 * 1024 * 1024

function entryPath(destination, rawName) {
  let name = String(rawName || "").replace(/\\/g, "/").replace(/^\.\//, "")
  if (!name || name === "." || name === "/") return undefined
  if (name.includes("\0")) throw new Error("Archive contains an invalid file name")
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) throw new Error(`Archive entry uses an absolute path: ${name}`)
  const parts = name.split("/").filter((part) => part !== "" && part !== ".")
  if (parts.some((part) => part === "..")) throw new Error(`Archive entry escapes the destination: ${name}`)
  if (parts.length === 0) return undefined
  const root = path.resolve(destination)
  const target = path.resolve(root, ...parts)
  const relative = path.relative(root, target)
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Archive entry escapes the destination: ${name}`)
  }
  return { target, isDirectory: name.endsWith("/") || String(rawName).endsWith("\\") }
}

function writeExtractedFile(file, data, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data, mode ? { mode } : undefined)
  if (process.platform !== "win32" && mode) {
    try {
      fs.chmodSync(file, mode)
    } catch {}
  }
}

// ------------------------------------------------------------------- ZIP

function findZipEnd(buffer) {
  const min = Math.max(0, buffer.length - 22 - 0xffff)
  for (let offset = buffer.length - 22; offset >= min; offset -= 1) {
    if (buffer.readUInt32LE(offset) !== 0x06054b50) continue
    const commentLength = buffer.readUInt16LE(offset + 20)
    if (offset + 22 + commentLength === buffer.length) return offset
  }
  return -1
}

function extractZip(buffer, destination) {
  if (buffer.length > MAX_ARCHIVE_BYTES) throw new Error(`Archive is larger than ${MAX_ARCHIVE_BYTES} bytes`)
  const end = findZipEnd(buffer)
  if (end < 0) throw new Error("The file is not a valid ZIP archive")
  const entries = buffer.readUInt16LE(end + 10)
  const directorySize = buffer.readUInt32LE(end + 12)
  const directoryOffset = buffer.readUInt32LE(end + 16)
  if (entries === 0xffff || directoryOffset === 0xffffffff || directorySize === 0xffffffff) {
    throw new Error("ZIP64 archives are not supported")
  }
  if (directoryOffset + directorySize > buffer.length) throw new Error("The ZIP directory is damaged")
  let offset = directoryOffset
  let total = 0
  let count = 0
  for (let index = 0; index < entries; index += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("The ZIP directory is damaged")
    }
    const flags = buffer.readUInt16LE(offset + 8)
    const method = buffer.readUInt16LE(offset + 10)
    if (flags & 0x1) throw new Error("Encrypted ZIP archives are not supported")
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const uncompressedSize = buffer.readUInt32LE(offset + 24)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const externalAttributes = buffer.readUInt32LE(offset + 38)
    const localOffset = buffer.readUInt32LE(offset + 42)
    if (offset + 46 + nameLength + extraLength + commentLength > buffer.length) throw new Error("The ZIP directory is damaged")
    const rawName = buffer.toString(flags & 0x800 ? "utf8" : "latin1", offset + 46, offset + 46 + nameLength)
    offset += 46 + nameLength + extraLength + commentLength
    if (compressedSize > MAX_ENTRY_BYTES || uncompressedSize > MAX_ENTRY_BYTES) {
      throw new Error(`Archive entry is too large: ${rawName}`)
    }
    const entry = entryPath(destination, rawName)
    if (!entry) continue
    const unixMode = (externalAttributes >>> 16) & 0o170777
    const fileType = unixMode & 0o170000
    if (fileType === 0o120000) throw new Error(`Archive contains a symbolic link: ${rawName}`)
    if (entry.isDirectory || fileType === 0o040000) {
      fs.mkdirSync(entry.target, { recursive: true })
      continue
    }
    if (fileType !== 0 && fileType !== 0o100000) throw new Error(`Archive entry has an unsupported type: ${rawName}`)
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error(`The ZIP entry is damaged: ${rawName}`)
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    if (dataStart + compressedSize > buffer.length) throw new Error(`The ZIP entry is truncated: ${rawName}`)
    total += uncompressedSize
    if (total > MAX_ARCHIVE_TOTAL_BYTES) throw new Error("The archive expands beyond the allowed size")
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize)
    let data
    if (method === 0) data = compressed
    else if (method === 8) {
      try {
        // Never inflate more than the entry declares (plus one byte to notice it).
        data = zlib.inflateRawSync(compressed, { maxOutputLength: uncompressedSize + 1 })
      } catch (error) {
        if (error?.code === "ERR_BUFFER_TOO_LARGE") throw new Error(`The ZIP entry has an unexpected size: ${rawName}`)
        throw error
      }
    } else throw new Error(`Unsupported ZIP compression method ${method} for ${rawName}`)
    if (data.length !== uncompressedSize) throw new Error(`The ZIP entry has an unexpected size: ${rawName}`)
    writeExtractedFile(entry.target, data, unixMode ? unixMode & 0o777 : 0o644)
    count += 1
  }
  return count
}

// ------------------------------------------------------------------- TAR(.gz)

function readTarString(buffer, start, length) {
  let end = start
  while (end < start + length && buffer[end] !== 0) end += 1
  return buffer.toString("utf8", start, end).trim()
}

function readTarSize(header) {
  const text = readTarString(header, 124, 12)
  if (!text) return 0
  if (text.charCodeAt(0) >= 0x80) throw new Error("TAR base-256 sizes are not supported")
  const size = Number.parseInt(text, 8)
  if (!Number.isFinite(size) || size < 0) throw new Error("TAR entry has an invalid size")
  return size
}

function parsePax(data) {
  const result = {}
  let offset = 0
  while (offset < data.length) {
    const space = data.indexOf(0x20, offset)
    if (space < 0) break
    const length = Number.parseInt(data.toString("latin1", offset, space), 10)
    if (!Number.isFinite(length) || length <= 0 || offset + length > data.length) break
    const record = data.toString("utf8", space + 1, offset + length).replace(/\n$/, "")
    const equals = record.indexOf("=")
    if (equals > 0) result[record.slice(0, equals)] = record.slice(equals + 1)
    offset += length
  }
  return result
}

function extractTar(buffer, destination) {
  if (buffer.length > MAX_ARCHIVE_TOTAL_BYTES) throw new Error("The archive expands beyond the allowed size")
  let offset = 0
  let total = 0
  let count = 0
  let longName = ""
  let pax = {}
  while (offset + 512 <= buffer.length) {
    const header = buffer.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const rawName = readTarString(header, 0, 100)
    const prefix = readTarString(header, 345, 155)
    const size = readTarSize(header)
    const mode = Number.parseInt(readTarString(header, 100, 8) || "644", 8) || 0o644
    const type = String.fromCharCode(header[156] || 0x30)
    const dataStart = offset + 512
    if (dataStart + size > buffer.length) throw new Error("The TAR archive is truncated")
    const data = buffer.subarray(dataStart, dataStart + size)
    offset = dataStart + Math.ceil(size / 512) * 512
    if (type === "L") {
      longName = data.toString("utf8").replace(/\0+$/, "")
      continue
    }
    if (type === "x") {
      pax = { ...pax, ...parsePax(data) }
      continue
    }
    if (type === "g") continue
    const name = pax.path || longName || (prefix ? `${prefix}/${rawName}` : rawName)
    if (type === "0" || type === "\0") {
      const entry = entryPath(destination, name)
      if (entry) {
        total += data.length
        if (total > MAX_ARCHIVE_TOTAL_BYTES) throw new Error("The archive expands beyond the allowed size")
        writeExtractedFile(entry.target, data, process.platform === "win32" ? 0o644 : mode & 0o777)
        count += 1
      }
    } else if (type === "5") {
      const entry = entryPath(destination, name.endsWith("/") ? name : `${name}/`)
      if (entry) fs.mkdirSync(entry.target, { recursive: true })
    } else if (type === "1" || type === "2") {
      throw new Error(`Archive contains a link entry: ${name}`)
    }
    longName = ""
    pax = {}
  }
  return count
}

// ------------------------------------------------------------------- public

/**
 * Extracts a `.zip`, `.tar.gz` or `.tgz` archive to `destination`.
 * Returns the number of regular files written.
 */
export function extractArchive(archivePath, destination) {
  if (fs.statSync(archivePath).size > MAX_ARCHIVE_BYTES) {
    throw new Error(`Archive is larger than ${MAX_ARCHIVE_BYTES} bytes`)
  }
  const buffer = fs.readFileSync(archivePath)
  fs.mkdirSync(destination, { recursive: true })
  const lower = archivePath.toLowerCase()
  if (lower.endsWith(".zip") || (buffer.length >= 4 && buffer.readUInt32LE(0) === 0x04034b50)) {
    return extractZip(buffer, destination)
  }
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz") || (buffer[0] === 0x1f && buffer[1] === 0x8b)) {
    let raw
    try {
      raw = zlib.gunzipSync(buffer, { maxOutputLength: MAX_ARCHIVE_TOTAL_BYTES })
    } catch (error) {
      throw new Error(`Could not decompress ${path.basename(archivePath)}: ${error instanceof Error ? error.message : String(error)}`)
    }
    return extractTar(raw, destination)
  }
  throw new Error(`Unsupported archive format: ${path.basename(archivePath)}`)
}
