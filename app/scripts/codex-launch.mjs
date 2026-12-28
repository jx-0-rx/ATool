// Runs one Codex session with Antigravity models in `/model`, without localhost
// or an open port.
//
// Codex accepts HTTP model endpoints only, but its screen can attach to an
// app-server through `codex --remote unix://PATH`. ATool listens on that private
// socket and starts the real `codex app-server` over stdio behind it. Everything
// passes through unchanged except `antigravity/*`: those models are added to
// `model/list`, and their turns run in the official `agy acp` and are reported
// with Codex's own events, including its approval prompts.

import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import readline from "node:readline"
import { codexHomeDir, resolveCodexBinary, spawnCodexProcess } from "./codex-runtime.mjs"
import { resolveSpawnTarget } from "./windows-shim.mjs"

const OWN_ID = "atool-"
const MAX_STORED_THREADS = 200
const IMAGE_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" }
const EFFORT_TEXT = {
  low: "Fast responses with lighter reasoning",
  medium: "Balances speed and reasoning depth",
  high: "Greater reasoning depth for complex problems",
  xhigh: "Extra reasoning depth for complex problems",
}

// Codex rejects any other level.
const EFFORTS = new Set(["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"])
const runnerName = (model) => model?.runner ?? "Antigravity"

const seconds = (ms) => Math.floor(ms / 1000)
const splitLines = (text) => (text ? String(text).replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n") : [])

/** One hunk that covers everything between the first and the last changed line. */
export function unifiedDiff(oldText, newText) {
  const before = splitLines(oldText)
  const after = splitLines(newText)
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1
  let end = 0
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end += 1
  }
  const from = Math.max(0, start - 3)
  const tail = Math.max(0, end - 3)
  const lead = before.slice(from, start)
  const trail = before.slice(before.length - end, before.length - tail)
  const removed = before.slice(start, before.length - end)
  const added = after.slice(start, after.length - end)
  const count = (changed) => lead.length + changed.length + trail.length
  const at = (length) => (length === 0 ? 0 : from + 1)
  return [
    `@@ -${at(count(removed))},${count(removed)} +${at(count(added))},${count(added)} @@`,
    ...lead.map((line) => ` ${line}`),
    ...removed.map((line) => `-${line}`),
    ...added.map((line) => `+${line}`),
    ...trail.map((line) => ` ${line}`),
    "",
  ].join("\n")
}

/** The diffs of an ACP tool call, as Codex reports them. */
function fileChanges(content) {
  return content
    .filter((part) => part?.type === "diff")
    .map((part) => {
      const file = process.platform === "win32" ? part.path.replace(/^\/(?=[a-z]:)/i, "") : part.path
      return part.oldText
        ? { path: path.normalize(file), kind: { type: "update", move_path: null }, diff: unifiedDiff(part.oldText, part.newText) }
        : { path: path.normalize(file), kind: { type: "add" }, diff: String(part.newText ?? "") }
    })
}

// OpenCode sends no diff for a file it wrote without asking.
function writtenFile(call) {
  const file = call?.locations?.[0]?.path
  const text = call?.rawInput?.content
  return file && typeof text === "string" ? [{ path: path.normalize(file), kind: { type: "add" }, diff: text }] : []
}

function inputToContent(input) {
  const parts = []
  for (const item of Array.isArray(input) ? input : []) {
    if (item?.type === "text") parts.push({ type: "text", text: item.text })
    else if (item?.type === "image" && item.url) parts.push({ type: "image_url", image_url: { url: item.url } })
    else if (item?.type === "localImage") {
      const type = IMAGE_TYPES[path.extname(item.path).toLowerCase()]
      if (type) {
        const data = fs.readFileSync(item.path).toString("base64")
        parts.push({ type: "image_url", image_url: { url: `data:${type};base64,${data}` } })
      }
    } else if (item?.type === "mention" || item?.type === "skill") {
      parts.push({ type: "text", text: `${item.name}: ${item.path}` })
    }
  }
  return parts
}

const contentText = (content) =>
  content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n")

function itemsPage(method, params, items) {
  const entries = items.map((item) => ({ item, startedAtMs: item.startedAtMs ?? null, completedAtMs: item.completedAtMs ?? null, turnId: params.turnId }))
  if (method === "thread/items/read") return { data: entries.filter((entry) => params.itemIds.includes(entry.item.id)) }
  if (params.sortDirection === "desc") entries.reverse()
  return { data: params.cursor ? [] : entries, nextCursor: null, backwardsCursor: null }
}

/** Turns answered by Antigravity or OpenCode. Codex's own history cannot hold them as turns. */
export function createTurnStore(dir) {
  // Codex does not save temporary chats, so neither does this.
  const temporary = new Map()
  const fileFor = (threadId) => path.join(dir, `${String(threadId).replace(/[^\w-]/g, "")}.json`)
  return {
    keepInMemory(threadId) {
      temporary.set(threadId, { turns: [] })
    },
    read(threadId) {
      if (temporary.has(threadId)) return temporary.get(threadId)
      try {
        return JSON.parse(fs.readFileSync(fileFor(threadId), "utf8"))
      } catch {
        return { turns: [] }
      }
    },
    add(threadId, model, effort, turn) {
      this.write(threadId, { model, effort, turns: [...this.read(threadId).turns, turn] })
    },
    write(threadId, value) {
      if (temporary.has(threadId)) {
        temporary.set(threadId, value)
        return
      }
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      fs.writeFileSync(fileFor(threadId), JSON.stringify(value), { mode: 0o600 })
      const files = fs.readdirSync(dir).map((name) => path.join(dir, name))
      if (files.length <= MAX_STORED_THREADS) return
      const byAge = files.map((file) => ({ file, time: fs.statSync(file).mtimeMs })).sort((a, b) => a.time - b.time)
      for (const { file } of byAge.slice(0, files.length - MAX_STORED_THREADS)) fs.rmSync(file, { force: true })
    },
  }
}

export class CodexAntigravityProxy {
  constructor({ sendClient, sendServer, models, nativeModels = [], modelsReady, runTurn, store, preferred = {}, ownDefaults = false, inApp = false, onChosen = () => {}, configFile = "" }) {
    this.sendClientRaw = sendClient
    this.sendServerRaw = sendServer
    this.setModels(models)
    this.nativeModels = Array.isArray(nativeModels) ? nativeModels : []
    // Settles once `setModels()` has the first list, for a session that starts without one.
    this.modelsReady = modelsReady
    this.runTurn = runTurn
    this.store = store
    this.preferred = preferred
    // With ATool's own provider, a chosen model must not become plain `codex`'s default.
    this.ownDefaults = ownDefaults
    // Codex's app reads the default model from the settings and shows its own models first.
    this.inApp = inApp
    this.onChosen = onChosen
    this.configFile = configFile
    this.threads = new Map()
    this.waiting = new Map()
    this.own = new Map()
    this.nextId = 1
  }

  setModels(models) {
    this.models = new Map(models.map((model) => [model.id, model]))
  }

  toClient(message) {
    this.sendClientRaw(JSON.stringify(message))
  }

  toServer(message) {
    this.sendServerRaw(JSON.stringify(message))
  }

  notify(method, params) {
    this.toClient({ method, params, emittedAtMs: Date.now() })
  }

  ask(send, method, params) {
    const id = `${OWN_ID}${this.nextId++}`
    return new Promise((resolve, reject) => {
      this.own.set(id, { resolve, reject })
      send.call(this, { id, method, params })
    })
  }

  settleOwn(message) {
    const entry = this.own.get(message.id)
    if (!entry || message.method) return false
    this.own.delete(message.id)
    if (message.error) entry.reject(new Error(message.error.message || JSON.stringify(message.error)))
    else entry.resolve(message.result)
    return true
  }

  // --- Codex screen -> app-server -------------------------------------------

  fromClient(raw) {
    let message
    try {
      message = JSON.parse(raw)
    } catch {
      return
    }
    if (!message || typeof message !== "object" || Array.isArray(message)) return
    if (this.settleOwn(message)) return
    const params = message.params ?? {}
    const thread = this.threads.get(params.threadId)
    switch (message.method) {
      case "model/list":
        this.waiting.set(message.id, { kind: "models", first: !params.cursor })
        break
      case "config/read":
        if (this.preferred.model && (this.inApp || this.models.has(this.preferred.model))) {
          this.waiting.set(message.id, { kind: "config" })
        }
        break
      case "thread/start":
      case "thread/resume":
        this.openThread(message, params)
        return
      case "thread/fork":
        void this.reply(message.id, () => this.fork(message, params))
        return
      case "thread/revert":
        if (this.store.read(params.threadId).turns.length > 0) {
          void this.reply(message.id, () => this.revert(params))
          return
        }
        break
      case "thread/items/list":
      case "thread/items/read": {
        const items = this.ownItems(params.threadId, params.turnId)
        if (items) {
          this.toClient({ id: message.id, result: itemsPage(message.method, params, items) })
          return
        }
        break
      }
      case "thread/queue/add":
      case "thread/queue/list":
      case "thread/queue/update":
      case "thread/queue/delete":
      case "thread/queue/reorder":
      case "thread/queue/start":
        // Codex would start a queued message at once, because it does not know of these turns.
        if (thread && (thread.model || thread.queue.length > 0)) {
          this.useQueue(message, params, thread)
          return
        }
        break
      case "thread/read":
        this.waiting.set(message.id, { kind: "read" })
        break
      case "thread/turns/list":
        this.waiting.set(message.id, { kind: "turns", threadId: params.threadId, first: !params.cursor, asc: params.sortDirection === "asc" })
        break
      case "thread/settings/update":
        if (thread) {
          this.applySettings(thread, params)
          this.toServer({ ...message, params: this.withoutOwnModel(thread, params) })
          if (thread.model) this.announceSettings(thread)
          return
        }
        break
      case "turn/start":
        if (thread) {
          this.applySettings(thread, params)
          if (thread.model) {
            void this.startTurn(message.id, thread, params)
            return
          }
        }
        break
      case "turn/steer":
        if (thread?.turn && thread.turn.id === params.expectedTurnId) {
          thread.turn.steered.push(params)
          this.toClient({ id: message.id, result: { turnId: thread.turn.id } })
          return
        }
        break
      case "turn/settings/update":
        if (thread?.turn && thread.turn.id === params.turnId) {
          // The agent keeps its model until the turn ends.
          this.toClient({ id: message.id, result: { status: "targetUnavailable" } })
          return
        }
        break
      case "turn/interrupt":
        if (thread?.turn && (!params.turnId || thread.turn.id === params.turnId)) {
          thread.turn.abort.abort()
          this.toClient({ id: message.id, result: {} })
          return
        }
        break
      case "config/value/write":
      case "config/batchWrite":
        if (this.keepDefaults(message, params)) return
        break
    }
    this.sendServerRaw(raw)
  }

  /** Answers a request with what `task` returns, or with its error. */
  async reply(id, task) {
    try {
      const result = await task()
      if (result) this.toClient({ id, result })
    } catch (error) {
      this.toClient({ id, error: { code: -32600, message: error instanceof Error ? error.message : String(error) } })
    }
  }

  openThread(message, params, kept) {
    const requested = params.model ?? (message.method === "thread/start" ? this.preferred.model : undefined)
    const own = this.models.has(requested) ? requested : null
    const serverParams = this.models.has(params.model)
      ? { ...params, model: null }
      : message.method === "thread/start" && !params.model && this.preferred.model && !own
        ? { ...params, model: this.preferred.model }
        : params
    this.waiting.set(message.id, { kind: "open", own, effort: this.preferred.effort, isNew: message.method === "thread/start", kept })
    this.toServer({ ...message, params: serverParams })
  }

  // --- History that Codex does not have ---------------------------------------

  ownItems(threadId, turnId) {
    if (!turnId) return undefined
    const running = this.threads.get(threadId)?.turn
    return running?.id === turnId ? running.items : this.store.read(threadId).turns.find((turn) => turn.id === turnId)?.items
  }

  /** Codex's own turns, oldest first. */
  async codexTurns(threadId, itemsView) {
    const { data } = await this.ask(this.toServer, "thread/turns/list", { threadId, limit: 100, sortDirection: "desc", itemsView })
    return data.reverse()
  }

  /** Splits a thread at one turn: which stored turns come before it, and where Codex has to cut. */
  async cutAt(threadId, turnId, included) {
    const { turns } = this.store.read(threadId)
    const native = await this.codexTurns(threadId, "notLoaded")
    const index = turns.findIndex((turn) => turn.id === turnId)
    if (index >= 0) {
      const next = native.find((turn) => (turn.startedAt ?? 0) >= turns[index].startedAt)
      return { kept: turns.slice(0, index + (included ? 1 : 0)), next: next?.id }
    }
    const at = native.findIndex((turn) => turn.id === turnId)
    const limit = native[included ? at + 1 : at]?.startedAt ?? Infinity
    return { kept: turns.filter((turn) => turn.startedAt < limit), next: included ? native[at + 1]?.id : turnId }
  }

  async revert({ threadId, beforeTurnId }) {
    const { kept, next } = await this.cutAt(threadId, beforeTurnId, false)
    const result = next
      ? await this.ask(this.toServer, "thread/revert", { threadId, beforeTurnId: next })
      : { ...(await this.ask(this.toServer, "thread/read", { threadId, includeTurns: false })), turnsBackwardsCursor: null, itemsBackwardsCursor: null }
    this.store.write(threadId, { ...this.store.read(threadId), turns: kept })
    const thread = this.threads.get(threadId)
    if (thread) {
      // The agent also remembers what was removed, so it starts over with the rest.
      Object.assign(thread, { history: [], seen: 0, loaded: false, epoch: thread.epoch + 1 })
      if (thread.model) result.thread.model = thread.model
    }
    if (!next) this.notify("thread/reverted", { threadId })
    return result
  }

  async fork(message, params) {
    const stored = this.store.read(params.threadId)
    if (stored.turns.length === 0) return this.openThread(message, params)
    const { lastTurnId, beforeTurnId, ...rest } = params
    if (!lastTurnId && !beforeTurnId) return this.openThread(message, params, stored)
    const { kept, next } = await this.cutAt(params.threadId, lastTurnId ?? beforeTurnId, Boolean(lastTurnId))
    this.openThread(message, next ? { ...rest, beforeTurnId: next } : rest, { ...stored, turns: kept })
  }

  /** What was said before this app-server started. Codex only sends it in pages. */
  async loadHistory(thread) {
    if (thread.loaded) return
    thread.loaded = true
    const native = await this.codexTurns(thread.id, "full").catch(() => [])
    thread.history = []
    const turns = [...native, ...this.store.read(thread.id).turns].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
    for (const turn of turns) for (const item of turn.items ?? []) this.remember(thread, item)
  }

  // --- Messages waiting for a turn to end -------------------------------------

  useQueue(message, params, thread) {
    const { queue } = thread
    const at = queue.findIndex((item) => item.id === params.queuedSubmissionId)
    const done = (result, changed = true) => {
      this.toClient({ id: message.id, result })
      if (changed) this.notify("thread/queue/changed", { threadId: thread.id })
    }
    const action = message.method.slice("thread/queue/".length)
    if (action === "list") return done({ data: params.cursor ? [] : queue, nextCursor: null }, false)
    if (action === "add") {
      const added = {
        id: crypto.randomUUID(),
        input: params.input,
        clientUserMessageId: params.clientUserMessageId,
        responsesapiClientMetadata: params.responsesapiClientMetadata ?? null,
      }
      queue.push(added)
      done({ queuedSubmission: added })
      return this.startQueued(thread)
    }
    if (action === "delete") {
      if (at >= 0) queue.splice(at, 1)
      return done({ deleted: at >= 0 }, at >= 0)
    }
    if (action === "reorder") {
      const place = (item) => (params.queuedSubmissionIds.includes(item.id) ? params.queuedSubmissionIds.indexOf(item.id) : Infinity)
      queue.sort((a, b) => place(a) - place(b) || 0)
      return done({})
    }
    const index = params.queuedSubmissionId ? at : 0
    const problem = !queue[index] ? "That message is no longer waiting." : action === "start" && (thread.turn || thread.codexBusy) ? "A turn is still running." : ""
    if (problem) return this.toClient({ id: message.id, error: { code: -32600, message: problem } })
    if (action === "update") {
      queue[index] = { ...queue[index], input: params.input, responsesapiClientMetadata: params.responsesapiClientMetadata ?? null }
      return done({ queuedSubmission: queue[index] })
    }
    this.startQueued(thread, index, message.id)
  }

  startQueued(thread, index = 0, requestId) {
    if (thread.turn || thread.codexBusy || !thread.queue[index]) return
    const [{ input, clientUserMessageId }] = thread.queue.splice(index, 1)
    this.notify("thread/queue/changed", { threadId: thread.id })
    const params = { threadId: thread.id, input, clientUserMessageId }
    if (thread.model) void this.startTurn(requestId, thread, params)
    // One of Codex's own models was chosen meanwhile.
    else if (requestId === undefined) this.ask(this.toServer, "turn/start", params).catch(() => {})
    else void this.reply(requestId, () => this.ask(this.toServer, "turn/start", params))
  }

  applySettings(thread, params) {
    const mode = params.collaborationMode
    const model = mode?.settings?.model ?? params.model
    if (model) thread.model = this.models.has(model) ? model : null
    const effort = mode?.settings?.reasoning_effort ?? params.effort
    if (effort) thread.effort = effort
    if (mode) thread.collaborationMode = mode
    if (params.approvalPolicy) thread.approvalPolicy = params.approvalPolicy
    if (params.sandboxPolicy) thread.sandbox = params.sandboxPolicy
    if (params.cwd) thread.cwd = params.cwd
  }

  withoutOwnModel(thread, params) {
    if (!thread.model) return params
    const next = { ...params }
    if (next.model) next.model = null
    if (next.effort) next.effort = null
    if (next.collaborationMode) {
      const { settings } = next.collaborationMode
      next.collaborationMode = {
        ...next.collaborationMode,
        settings: { ...settings, model: thread.baseModel, reasoning_effort: thread.baseEffort ?? null },
      }
    }
    return next
  }

  keepDefaults(message, params) {
    const edits = message.method === "config/batchWrite" ? params.edits : [params]
    const isModel = (edit) => /(^|\.)model$/.test(edit.keyPath)
    const isEffort = (edit) => /(^|\.)model_reasoning_effort$/.test(edit.keyPath)
    const chosen = edits.find(isModel)
    const effort = edits.find(isEffort)
    const own = this.models.has(chosen?.value)
    // In the Codex app the base config.toml belongs to plain `codex` (the ATool
    // gateway profile). Keep the app's selected model (native or ATool) in its own
    // state instead of overwriting the base default, and forward unrelated edits.
    if (this.inApp) {
      if (!chosen && !effort) return false
      if (chosen?.value) {
        this.preferred = { model: chosen.value, effort: effort?.value ?? "" }
        this.onChosen(this.preferred)
      } else if (effort) {
        this.preferred = { ...this.preferred, effort: effort.value ?? "" }
        if (this.preferred.model) this.onChosen(this.preferred)
      }
      const rest = edits.filter((edit) => !isModel(edit) && !isEffort(edit))
      if (rest.length > 0) {
        if (message.method === "config/batchWrite") this.toServer({ ...message, params: { ...params, edits: rest } })
        else this.toServer({ ...message, params: rest[0] })
      } else {
        this.toClient({ id: message.id, result: { status: "ok", version: "atool", filePath: this.configFile, overriddenMetadata: null } })
      }
      return true
    }
    if (chosen && !own && !this.ownDefaults && this.preferred.model) {
      // One of Codex's own models is the default again.
      this.preferred = {}
      this.onChosen(this.preferred)
    }
    if (!edits.some((edit) => isModel(edit) || isEffort(edit)) || !(this.ownDefaults || own)) return false
    if (chosen?.value) {
      this.preferred = { model: chosen.value, effort: effort?.value ?? "" }
      this.onChosen(this.preferred)
    }
    const rest = edits.filter((edit) => !isModel(edit) && !isEffort(edit))
    if (rest.length > 0) {
      if (message.method === "config/batchWrite") this.toServer({ ...message, params: { ...params, edits: rest } })
      else this.toServer({ ...message, params: rest[0] })
    } else {
      this.toClient({ id: message.id, result: { status: "ok", version: "atool", filePath: this.configFile, overriddenMetadata: null } })
    }
    return true
  }

  // --- app-server -> Codex screen -------------------------------------------

  fromServer(raw) {
    let message
    try {
      message = JSON.parse(raw)
    } catch {
      return
    }
    if (!message || typeof message !== "object") return
    if (this.settleOwn(message)) return
    if (message.id !== undefined && !message.method) {
      const wait = this.waiting.get(message.id)
      this.waiting.delete(message.id)
      if (wait?.kind === "models" && this.modelsReady) {
        void this.modelsReady.then(() => {
          if (message.result) this.patchResult(wait, message.result)
          this.toClient(message)
        })
        return
      }
      if (wait && message.result && this.patchResult(wait, message.result)) {
        this.toClient(message)
        return
      }
    } else if (message.method === "thread/settings/updated") {
      const thread = this.threads.get(message.params.threadId)
      if (thread) {
        this.rememberBase(thread, message.params.threadSettings)
        if (thread.model) {
          message.params.threadSettings = this.ownSettings(thread)
          this.toClient(message)
          return
        }
      }
    } else if (message.method === "item/completed") {
      this.remember(this.threads.get(message.params.threadId), message.params.item)
    } else if (message.method === "turn/started" || message.method === "turn/completed") {
      const thread = this.threads.get(message.params.threadId)
      if (thread) {
        thread.codexBusy = message.method === "turn/started"
        if (!thread.codexBusy && message.params.turn?.status === "completed" && thread.queue.length > 0) setImmediate(() => this.startQueued(thread))
      }
    }
    this.sendClientRaw(raw)
  }

  patchResult(wait, result) {
    if (wait.kind === "models") {
      if (!wait.first || !Array.isArray(result.data)) return false
      const template = result.data.find((model) => !model.hidden) ?? result.data[0]
      if (!template) return false
      // Include hidden/unavailable Codex models from the bundled catalog and caches.
      const listed = new Set(result.data.map((model) => String(model.model ?? model.id ?? "")))
      for (const model of this.nativeModels) {
        if (!model?.id || listed.has(model.id)) continue
        const efforts = (model.supportedReasoningEfforts || []).filter((effort) => EFFORTS.has(effort))
        const levels = efforts.length > 0 ? efforts : ["medium"]
        result.data.push({
          ...template,
          id: model.id,
          model: model.id,
          upgrade: null,
          upgradeInfo: null,
          availabilityNux: null,
          displayName: model.name || model.id,
          description: model.description || `Codex model ${model.id}`,
          modelSpecialty: null,
          hidden: false,
          supportedReasoningEfforts: levels.map((effort) => ({
            reasoningEffort: effort,
            description: EFFORT_TEXT[effort] ?? effort,
          })),
          defaultReasoningEffort: levels.includes(model.defaultReasoningEffort) ? model.defaultReasoningEffort : levels[0],
          inputModalities: (model.inputModalities || ["text"]).filter((kind) => kind === "text" || kind === "image"),
          supportsPersonality: false,
          multiAgentVersion: null,
          additionalSpeedTiers: [],
          serviceTiers: [],
          defaultServiceTier: null,
          isDefault: false,
        })
        listed.add(model.id)
      }
      const own = [...this.models.values()].map((model) => this.describeModel(model, template))
      result.data = this.inApp ? [...result.data, ...own] : [...own, ...result.data]
      return true
    }
    if (wait.kind === "config") {
      if (!result.config || !this.preferred.model) return false
      if (!this.inApp && !this.models.has(this.preferred.model)) return false
      result.config.model = this.preferred.model
      if (this.preferred.effort) result.config.model_reasoning_effort = this.preferred.effort
      return true
    }
    if (wait.kind === "read") return this.addStoredTurns(result.thread)
    if (wait.kind === "turns") {
      if (!wait.first || !Array.isArray(result.data)) return false
      const known = new Set(result.data.map((turn) => turn.id))
      const stored = this.store.read(wait.threadId).turns.filter((turn) => !known.has(turn.id))
      if (stored.length === 0) return false
      result.data = [...result.data, ...stored].sort((a, b) => (wait.asc ? 1 : -1) * ((a.startedAt ?? 0) - (b.startedAt ?? 0)))
      return true
    }
    if (wait.kind === "open" && result.thread) return this.threadOpened(wait, result)
    return false
  }

  describeModel(model, template) {
    const known = model.variants.filter((effort) => EFFORTS.has(effort))
    const efforts = known.length > 0 ? known : ["medium"]
    const group = model.group ?? "Antigravity"
    return {
      ...template,
      id: model.id,
      model: model.id,
      upgrade: null,
      upgradeInfo: null,
      availabilityNux: null,
      // The app's narrow menu cuts the end of a long name.
      displayName: this.inApp ? `${model.name} · ${group}` : `${group} · ${model.name}`,
      description: model.runner ? `Runs in ${model.runner} with its own tools` : "Runs in the Antigravity CLI with its own tools",
      modelSpecialty: null,
      hidden: false,
      supportedReasoningEfforts: efforts.map((effort) => ({ reasoningEffort: effort, description: EFFORT_TEXT[effort] ?? effort })),
      defaultReasoningEffort: efforts.includes(model.defaultVariant) ? model.defaultVariant : efforts[0],
      inputModalities: model.supportsImages ? ["text", "image"] : ["text"],
      supportsPersonality: false,
      multiAgentVersion: null,
      additionalSpeedTiers: [],
      serviceTiers: [],
      defaultServiceTier: null,
      isDefault: false,
    }
  }

  addStoredTurns(thread) {
    if (!thread || !Array.isArray(thread.turns)) return false
    const { turns } = this.store.read(thread.id)
    const known = new Set(thread.turns.map((turn) => turn.id))
    const missing = turns.filter((turn) => !known.has(turn.id))
    if (missing.length === 0) return false
    thread.turns = [...thread.turns, ...missing].sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0))
    return true
  }

  threadOpened(wait, result) {
    if (result.thread.ephemeral) this.store.keepInMemory(result.thread.id)
    if (wait.kept) this.store.write(result.thread.id, wait.kept)
    const stored = this.store.read(result.thread.id)
    const own = wait.own ?? (this.models.has(stored.model) ? stored.model : null)
    const thread = {
      id: result.thread.id,
      cwd: result.cwd,
      approvalPolicy: result.approvalPolicy,
      sandbox: result.sandbox,
      baseModel: result.model,
      baseEffort: result.reasoningEffort,
      model: own,
      effort: own ? (wait.own ? wait.effort : stored.effort) || this.models.get(own).defaultVariant : result.reasoningEffort,
      named: Boolean(result.thread.preview || result.thread.name),
      history: [],
      seen: 0,
      total: 0,
      turn: null,
      queue: [],
      codexBusy: false,
      epoch: 0,
      loaded: wait.isNew || result.thread.historyMode !== "paginated",
    }
    this.threads.set(thread.id, thread)
    this.addStoredTurns(result.thread)
    for (const turn of result.thread.turns ?? []) for (const item of turn.items ?? []) this.remember(thread, item)
    if (!own) return true
    result.model = own
    result.reasoningEffort = thread.effort
    result.thread.model = own
    result.thread.reasoningEffort = thread.effort
    return true
  }

  remember(thread, item) {
    if (!thread) return
    if (item?.type === "userMessage") {
      const text = (item.content ?? []).map((part) => part.text ?? "").join("\n").trim()
      if (text) thread.history.push({ role: "user", content: text })
    } else if (item?.type === "agentMessage" && item.text) thread.history.push({ role: "assistant", content: item.text })
  }

  rememberBase(thread, settings) {
    thread.baseSettings = settings
    thread.baseModel = settings.model
    thread.baseEffort = settings.effort
    thread.cwd = settings.cwd
    thread.approvalPolicy = settings.approvalPolicy
    thread.sandbox = settings.sandboxPolicy
  }

  ownSettings(thread) {
    const base = thread.baseSettings
    const mode = thread.collaborationMode ?? base.collaborationMode
    return {
      ...base,
      model: thread.model,
      effort: thread.effort,
      collaborationMode: { ...mode, settings: { ...mode.settings, model: thread.model, reasoning_effort: thread.effort } },
    }
  }

  announceSettings(thread) {
    if (!thread.baseSettings) return
    this.notify("thread/settings/updated", { threadId: thread.id, threadSettings: this.ownSettings(thread) })
  }

  // --- Turns answered by Antigravity ----------------------------------------

  async startTurn(requestId, thread, params) {
    if (thread.turn) {
      if (requestId !== undefined) this.toClient({ id: requestId, error: { code: -32600, message: `${runnerName(this.models.get(thread.model))} is still answering in this session.` } })
      return
    }
    const model = this.models.get(thread.model)
    const startedMs = Date.now()
    const turn = { id: crypto.randomUUID(), abort: new AbortController(), steered: [], items: [], open: new Map(), early: new Map(), runner: runnerName(model) }
    thread.turn = turn
    const view = (extra) => ({
      id: turn.id,
      clientTurnId: null,
      rootTurnId: turn.id,
      items: [],
      itemsView: "notLoaded",
      status: "inProgress",
      error: null,
      startedAt: seconds(startedMs),
      completedAt: null,
      durationMs: null,
      ...extra,
    })
    if (requestId !== undefined) this.toClient({ id: requestId, result: { turn: view({ startedAt: null }) } })
    this.notify("thread/status/changed", { threadId: thread.id, status: { type: "active", activeFlags: [] } })
    this.notify("turn/started", { threadId: thread.id, turn: view() })

    let status = "completed"
    let error = null
    let next = params
    try {
      await this.loadHistory(thread)
      while (next) {
        await this.prompt(thread, turn, model, next)
        if (turn.abort.signal.aborted) break
        next = turn.steered.shift()
      }
    } catch (cause) {
      if (!turn.abort.signal.aborted) {
        status = "failed"
        error = { message: cause instanceof Error ? cause.message : String(cause), codexErrorInfo: "other", additionalDetails: null, misalignment: null }
      }
    }
    if (turn.abort.signal.aborted) status = "interrupted"
    this.closeText(thread, turn, "final_answer")
    for (const id of [...turn.open.keys()]) this.finishTool(thread, turn, id, { status: "failed" })
    if (error) this.notify("error", { error, willRetry: false, threadId: thread.id, turnId: turn.id })

    const completedMs = Date.now()
    const done = { status, error, completedAt: seconds(completedMs), durationMs: completedMs - startedMs }
    this.store.add(thread.id, thread.model, thread.effort, view({ ...done, items: turn.items, itemsView: "full" }))
    await this.shareWithCodex(thread, turn)
    thread.turn = null
    this.notify("thread/status/changed", { threadId: thread.id, status: { type: "idle" } })
    const answer = turn.items.findLast((item) => item.type === "agentMessage")
    this.notify("turn/completed", { threadId: thread.id, turn: view({ ...done, items: answer ? [answer] : [], itemsView: "summary" }) })
    // After a stop, the waiting messages stay until the user sends them.
    if (status === "completed") this.startQueued(thread)
  }

  async prompt(thread, turn, model, params) {
    const content = inputToContent(params.input)
    this.addItem(thread, turn, {
      type: "userMessage",
      id: crypto.randomUUID(),
      clientId: params.clientUserMessageId ?? null,
      content: params.input,
    })
    const readOnly = thread.sandbox?.type === "readOnly" || thread.collaborationMode?.mode === "plan"
    const result = await this.runTurn({
      entry: model,
      cwd: thread.cwd,
      sessionKey: `${thread.id}:${thread.epoch}`,
      mode: readOnly ? "plan" : "default",
      effort: thread.effort,
      fullAccess: !readOnly && thread.approvalPolicy === "never" && thread.sandbox?.type === "dangerFullAccess",
      signal: turn.abort.signal,
      // The agent keeps its own conversation; it only needs what other models said since.
      messages: (continues) => [...thread.history.slice(continues ? thread.seen : 0), { role: "user", content }],
      onUpdate: (update) => this.onUpdate(thread, turn, update),
      onPermission: (request) => this.onPermission(thread, turn, request, readOnly),
    })
    if (turn.declined && !turn.message && thread.approvalPolicy === "never" && !turn.abort.signal.aborted) {
      // Nobody was asked, so say why it ended.
      const text = `${turn.runner} runs outside Codex's sandbox, so in this session it may not change files or run commands. Choose a permission mode that asks, or full access.`
      this.onUpdate(thread, turn, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } })
    }
    this.closeText(thread, turn, turn.steered.length > 0 ? "commentary" : "final_answer")
    thread.history.push({ role: "user", content: contentText(content) })
    const reply = turn.items.filter((item) => item.type === "agentMessage").at(-1)?.text
    if (reply) thread.history.push({ role: "assistant", content: reply })
    thread.seen = thread.history.length
    if (result?.usage) this.reportUsage(thread, turn, model, result)
  }

  reportUsage(thread, turn, model, { usage, contextUsed }) {
    const last = {
      // Codex shows this as the context in use. A turn with tools adds up more than that.
      totalTokens: contextUsed ?? usage.total_tokens,
      inputTokens: usage.prompt_tokens,
      cachedInputTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
      cacheWriteInputTokens: 0,
      outputTokens: usage.completion_tokens,
      reasoningOutputTokens: usage.completion_tokens_details?.reasoning_tokens ?? 0,
    }
    thread.total += usage.total_tokens
    this.notify("thread/tokenUsage/updated", {
      threadId: thread.id,
      turnId: turn.id,
      tokenUsage: { total: { ...last, totalTokens: thread.total }, last, modelContextWindow: model.context || null },
    })
  }

  // The next Codex or OpenCode model in this session must know what was said.
  async shareWithCodex(thread, turn) {
    const items = turn.items.flatMap((item) => {
      if (item.type === "userMessage") {
        const text = contentText(inputToContent(item.content.filter((part) => part.type === "text")))
        return text ? [{ type: "message", role: "user", content: [{ type: "input_text", text }] }] : []
      }
      if (item.type !== "agentMessage" || !item.text) return []
      return [{ type: "message", role: "assistant", content: [{ type: "output_text", text: item.text }] }]
    })
    try {
      if (items.length > 0) await this.ask(this.toServer, "thread/inject_items", { threadId: thread.id, items })
      if (!thread.named) {
        thread.named = true
        const title = items[0]?.content[0].text.replace(/\s+/g, " ").trim().slice(0, 60)
        if (title) await this.ask(this.toServer, "thread/name/set", { threadId: thread.id, name: title })
      }
    } catch {}
  }

  startItem(thread, turn, item) {
    const now = Date.now()
    item.startedAtMs = now
    item.completedAtMs = null
    this.notify("item/started", { item, threadId: thread.id, turnId: turn.id, startedAtMs: now })
    return item
  }

  completeItem(thread, turn, item) {
    const now = Date.now()
    item.completedAtMs = now
    turn.items.push(item)
    this.notify("item/completed", { item, threadId: thread.id, turnId: turn.id, contentTokenCount: null, completedAtMs: now })
  }

  addItem(thread, turn, item) {
    this.completeItem(thread, turn, this.startItem(thread, turn, item))
  }

  closeText(thread, turn, phase) {
    for (const key of ["thought", "message"]) {
      const item = turn[key]
      if (!item) continue
      turn[key] = null
      if (key === "message") item.phase = phase
      this.completeItem(thread, turn, item)
    }
  }

  onUpdate(thread, turn, update) {
    const kind = update?.sessionUpdate
    const where = { threadId: thread.id, turnId: turn.id }
    if (kind === "agent_message_chunk") {
      const text = update.content?.text
      if (!text) return
      if (turn.thought) this.closeText(thread, turn, "commentary")
      turn.message ??= this.startItem(thread, turn, {
        type: "agentMessage",
        moderation: null,
        id: crypto.randomUUID(),
        text: "",
        phase: null,
        memoryCitation: null,
        delivery: null,
        questions: null,
        fileEnvironment: null,
      })
      turn.message.text += text
      this.notify("item/agentMessage/delta", { ...where, itemId: turn.message.id, delta: text })
    } else if (kind === "agent_thought_chunk") {
      const text = update.content?.text
      if (!text) return
      if (turn.message) this.closeText(thread, turn, "commentary")
      turn.thought ??= this.startItem(thread, turn, { type: "reasoning", id: crypto.randomUUID(), summary: [""], content: [] })
      turn.thought.summary[0] += text
      this.notify("item/reasoning/summaryTextDelta", { ...where, itemId: turn.thought.id, delta: text, summaryIndex: 0 })
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      this.closeText(thread, turn, "commentary")
      const id = update.toolCallId
      if (!turn.open.has(id)) {
        if (turn.items.some((item) => item.id === id)) return
        // OpenCode announces a tool before the model has written what to do with it.
        const { cwd, ...input } = update.rawInput ?? update.args ?? {}
        const known = { ...turn.early.get(id), ...update }
        turn.early.set(id, known)
        if (update.status === "pending" && turn.runner === "OpenCode" && Object.keys(input).length === 0) return
        const item = this.toolItem(thread, known, turn.runner)
        turn.open.set(id, item)
        // An edit is shown once its real changes are known.
        if (item.type !== "fileChange") this.startItem(thread, turn, item)
      }
      if (update.status === "completed" || update.status === "failed") this.finishTool(thread, turn, id, update)
    }
  }

  toolItem(thread, call, runner) {
    const id = call.toolCallId
    const input = call.rawInput ?? call.args ?? {}
    const title = String(call.title || call.name || "tool")
    const location = call.locations?.[0]?.path
    if (call.kind === "edit" || call.kind === "delete" || call.kind === "move") {
      return { type: "fileChange", id, changes: [], status: "inProgress" }
    }
    const actions = {
      execute: () => ({ type: "unknown", command: String(input.CommandLine ?? input.command ?? title) }),
      read: () => location && { type: "read", command: title, name: path.basename(location), path: location },
      search: () => ({ type: "search", command: title, query: input.Query ?? input.Pattern ?? input.pattern ?? title, path: location ?? null }),
    }
    const action = actions[call.kind]?.()
    if (action) {
      return {
        type: "commandExecution",
        id,
        pluginId: null,
        scriptPath: null,
        command: action.command,
        cwd: thread.cwd,
        processId: null,
        source: "agent",
        status: "inProgress",
        commandActions: [action],
        aggregatedOutput: null,
        exitCode: null,
        durationMs: null,
      }
    }
    return {
      type: "dynamicToolCall",
      id,
      namespace: runner.toLowerCase(),
      tool: String(call.name || title),
      arguments: input,
      status: "inProgress",
      contentItems: null,
      success: null,
      durationMs: null,
    }
  }

  finishTool(thread, turn, id, update) {
    const item = turn.open.get(id)
    turn.open.delete(id)
    const ok = update.status === "completed"
    const content = Array.isArray(update.content) ? update.content : []
    const text = content.map((part) => part?.content?.text ?? "").join("\n")
    if (item.type === "fileChange") {
      const changes = fileChanges(content)
      if (changes.length > 0) item.changes = changes
      else if (item.changes.length === 0) item.changes = writtenFile(turn.early.get(id))
      item.status = ok ? "completed" : turn.declined === id ? "declined" : "failed"
      if (item.startedAtMs) this.completeItem(thread, turn, item)
      else if (item.changes.length > 0) this.addItem(thread, turn, item)
      return
    }
    item.durationMs = Date.now() - (item.startedAtMs ?? Date.now())
    if (item.type === "commandExecution") {
      item.exitCode = update.rawOutput?.exit_code ?? update.rawOutput?.metadata?.exit ?? (ok ? 0 : 1)
      item.aggregatedOutput = text.replace(/^Command exited with code \d+\.\s*(Command output:\r?\n)?/, "")
      item.status = turn.declined === id ? "declined" : ok ? "completed" : "failed"
    } else {
      item.contentItems = text ? [{ type: "inputText", text }] : []
      item.success = ok
      item.status = ok ? "completed" : "failed"
    }
    this.completeItem(thread, turn, item)
  }

  /** Follows this session's Codex permissions. Returns whether agy may continue. */
  async onPermission(thread, turn, { toolCall }, readOnly) {
    const id = toolCall.toolCallId
    const isEdit = toolCall.kind === "edit" || toolCall.kind === "delete" || toolCall.kind === "move"
    const allowed = await this.decide(thread, turn, toolCall, isEdit, readOnly)
    if (!allowed) turn.declined = id
    return allowed
  }

  async decide(thread, turn, toolCall, isEdit, readOnly) {
    if (thread.approvalPolicy === "never") {
      // Without prompts Codex relies on its sandbox, which cannot contain agy.
      return !readOnly && thread.sandbox?.type === "dangerFullAccess"
    }
    const base = { threadId: thread.id, turnId: turn.id, itemId: toolCall.toolCallId, startedAtMs: Date.now() }
    // The app shows the changes of the edit it asks about.
    const edit = turn.open.get(toolCall.toolCallId)
    const changes = isEdit ? fileChanges(Array.isArray(toolCall.content) ? toolCall.content : []) : []
    if (edit?.type === "fileChange" && changes.length > 0) {
      edit.changes = changes
      if (!edit.startedAtMs) this.startItem(thread, turn, edit)
    }
    const command = String(toolCall.rawInput?.CommandLine ?? toolCall.rawInput?.command ?? toolCall.title ?? toolCall.name ?? "tool")
    const reply = await this.ask(
      this.toClient,
      isEdit ? "item/fileChange/requestApproval" : "item/commandExecution/requestApproval",
      isEdit
        ? { ...base, reason: `${turn.runner} wants to change ${toolCall.locations?.[0]?.path ?? command}`, grantRoot: null }
        : {
            ...base,
            kind: "command",
            environmentId: null,
            reason: `Requested by ${turn.runner}. It runs outside Codex's sandbox.`,
            command,
            cwd: thread.cwd,
            commandActions: [{ type: "unknown", command }],
            availableDecisions: ["accept", "decline", "cancel"],
          },
    )
    if (reply?.decision === "cancel") turn.abort.abort()
    return reply?.decision === "accept" || reply?.decision === "acceptForSession"
  }
}

/** `-c` options for the profile ATool wrote. The key travels in the environment. */
export function profileOverrides(profile, model) {
  if (!profile?.model_provider) return { args: [], env: {} }
  const name = profile.model_provider
  const { experimental_bearer_token: token, ...provider } = profile.model_providers[name]
  const toml = (value) =>
    value && typeof value === "object"
      ? `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}=${toml(item)}`).join(",")}}`
      : JSON.stringify(value)
  const settings = {
    model: model || profile.model,
    model_provider: name,
    ...(profile.model_catalog_json ? { model_catalog_json: profile.model_catalog_json } : {}),
    [`model_providers.${name}`]: { ...provider, env_key: "ATOOL_CODEX_PROVIDER_KEY" },
  }
  return {
    args: Object.entries(settings).flatMap(([key, value]) => ["-c", `${key}=${toml(value)}`]),
    env: { ATOOL_CODEX_PROVIDER_KEY: token },
  }
}

// Resolve Windows .cmd shims to the real executable or Node script, never cmd.exe.
function codexCommand(env) {
  const target = resolveSpawnTarget(resolveCodexBinary(env), [], { env })
  return { file: target.command, args: target.args }
}

function stopProcess(child) {
  if (!child || child.exitCode !== null) return
  try {
    if (process.platform === "win32" && child.pid) {
      spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true, stdio: "ignore" })
    } else {
      child.kill()
    }
  } catch {}
}

/** Serves one Codex session on the private socket. Needs Bun's WebSocket server. */
export async function runCodex({ socket, env, overrides, args, ...proxyOptions }) {
  const codex = codexCommand(env)
  const server = spawnCodexProcess(codex.file, [...codex.args, "app-server", ...overrides.args], {
    env: { ...env, ...overrides.env },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  })
  const debugLog = env.ATOOL_CODEX_DEBUG_LOG?.trim()
  const debug = (side, raw) => debugLog && fs.appendFileSync(debugLog, `${side} ${raw}\n`)
  let lastError = ""
  server.stderr.setEncoding("utf8").on("data", (chunk) => {
    lastError = (lastError + chunk).slice(-2_000)
    debug("E", chunk)
  })
  server.stdin.on("error", () => {})
  let client
  const proxy = new CodexAntigravityProxy({
    ...proxyOptions,
    configFile: path.join(codexHomeDir(env), "config.toml"),
    sendClient: (raw) => {
      debug(">C", raw)
      client?.send(raw)
    },
    sendServer: (raw) => {
      debug(">S", raw)
      server.stdin.write(`${raw}\n`)
    },
  })
  readline.createInterface({ input: server.stdout }).on("line", (line) => {
    debug("S>", line)
    proxy.fromServer(line)
  })
  const ignore = () => {}
  let listener
  let screen
  try {
    listener = globalThis.Bun.serve({
      unix: socket,
      fetch: (request, bun) => (bun.upgrade(request) ? undefined : new Response("Expected a WebSocket", { status: 400 })),
      websocket: {
        maxPayloadLength: 256 * 1024 * 1024,
        idleTimeout: 0,
        open: (connection) => {
          client = connection
        },
        message: (_connection, raw) => {
          debug("C>", String(raw))
          proxy.fromClient(String(raw))
        },
      },
    })
    screen = spawn(codex.file, [...codex.args, "--remote", `unix://${socket}`, ...args], { stdio: "inherit", env })
    process.on("SIGINT", ignore)
    return await new Promise((resolve, reject) => {
      screen.on("error", (error) => reject(new Error(`Could not start Codex: ${error.message}`)))
      screen.on("close", (exit) => resolve(exit ?? 0))
      server.on("close", () => {
        if (screen.exitCode === null) {
          stopProcess(screen)
          reject(new Error(`Codex's app-server stopped. ${lastError.trim()}`))
        }
      })
    })
  } finally {
    process.off("SIGINT", ignore)
    server.removeAllListeners("close")
    try { server.stdin.end() } catch {}
    stopProcess(server)
    try { listener?.stop(true) } catch {}
    stopProcess(screen)
  }
}
