// Keeps copies of one conversation together, and copies new turns between them.
//
// A link is { id, title, sync, members: { [harness]: member } }. A member is
// { id, origin, seen, expected, waiting, revision, error }:
//   seen      IDs of turns that were already copied, or that are copies
//   expected  fingerprints of turns ATool wrote there, so they never bounce back
//   waiting   turns from the other members that this one has not received yet
//
// ATool only adds turns. When two apps answer at once, every member gets both.

import crypto from "node:crypto"
import path from "node:path"
import { HARNESSES, HARNESS_NAMES, readJson, stateDir, userText, withLock, withoutEnvelope, writeJson } from "./common.mjs"
import { antigravityAppIsOpen } from "./antigravity-app.mjs"
import { listConversations, readConversation, readers } from "./readers.mjs"
import { claudeHasLeftovers, writers } from "./writers.mjs"

const linksFile = () => path.join(stateDir(), "links.json")
const MAX_COPY_CHARS = 400_000

export const readLinks = () => readJson(linksFile(), { links: [], syncAll: false })

// Changes run one at a time, also between processes.
function changeLinks(task) {
  return withLock("links", async () => {
    const state = readLinks()
    try {
      return await task(state)
    } finally {
      writeJson(linksFile(), state)
    }
  }, { waitMs: 120_000 })
}

const fingerprint = (turn) => crypto.createHash("sha256").update(userText(turn).replace(/\s+/g, " ").trim().slice(0, 2000)).digest("hex").slice(0, 16)

const findLink = (state, { harness, id }) => state.links.find((link) => link.members[harness]?.id === id)

export function linkFor(reference) {
  return findLink(readLinks(), reference)
}

const newMember = (id, extra = {}) => ({ id, seen: [], expected: [], waiting: [], revision: "", error: "", ...extra })

const portable = (turn, harness) => ({
  at: turn.at,
  user: withoutEnvelope(turn.user),
  reply: turn.reply,
  tools: turn.tools.slice(0, 40),
  images: turn.images.map((image) => ({ mime: image.mime, data: image.data })),
  model: turn.model,
  error: turn.error,
  from: harness,
})

function ensureLink(state, conversation) {
  let link = findLink(state, conversation)
  if (!link) {
    link = {
      id: crypto.randomUUID(),
      title: conversation.title,
      directory: conversation.directory,
      sync: false,
      createdAt: Date.now(),
      members: { [conversation.harness]: newMember(conversation.id, { origin: true }) },
    }
    state.links.push(link)
  }
  return link
}

/** Finds finished turns the member has not shared, and queues them for the others. */
async function collect(link, harness, { force = false } = {}) {
  const member = link.members[harness]
  const revision = await readers[harness].revision(member.id)
  if (!force && revision === member.revision) return 0
  const { turns } = await readConversation({ harness, id: member.id })
  const seen = new Set(member.seen)
  let added = 0
  for (const turn of turns) {
    if (seen.has(turn.id) || !turn.done) continue
    seen.add(turn.id)
    const mark = fingerprint(turn)
    const known = member.expected.indexOf(mark)
    if (known >= 0) member.expected.splice(known, 1)
    if (known >= 0 || turn.from) continue
    added += 1
    for (const [other, target] of Object.entries(link.members)) if (other !== harness) target.waiting.push(portable(turn, harness))
  }
  member.seen = [...seen]
  // An unfinished turn is read again even if the file does not change.
  member.revision = turns.every((turn) => turn.done) ? revision : ""
  return added
}

/** Writes the queued turns to one member. */
async function deliver(link, harness) {
  const member = link.members[harness]
  const leftovers = harness === "claude" && claudeHasLeftovers(member.id)
  if (!member.waiting.length && !leftovers) return 0
  const turns = [...member.waiting].sort((a, b) => a.at - b.at)
  if (!(await writers[harness].append(member.id, turns))) return 0
  member.expected = [...member.expected, ...turns.map(fingerprint)].slice(-500)
  member.waiting = []
  return turns.length
}

// Very long conversations keep their latest part, which is what matters to go on.
function latestTurns(turns) {
  let size = 0
  let start = turns.length
  while (start > 0) {
    const turn = turns[start - 1]
    size += turn.user.length + turn.reply.length
    if (size > MAX_COPY_CHARS && start < turns.length) break
    start -= 1
  }
  if (!start) return turns
  const [first, ...rest] = turns.slice(start)
  return [{ ...first, user: `[ATool left out ${start} earlier turn${start === 1 ? "" : "s"} of this long conversation]\n\n${first.user}` }, ...rest]
}

// A copy of a copy names only the last app.
export const copyTitle = (conversation) => `${conversation.title.replace(/( \(from [\w ]+\))+$/, "")} (from ${HARNESS_NAMES[conversation.harness]})`

async function addMember(link, harness, conversation, directory) {
  const done = conversation.turns.filter((turn) => turn.done)
  if (!done.length) throw new Error("This conversation has no finished replies yet.")
  const turns = latestTurns(done.map((turn) => ({ ...portable(turn, conversation.harness), ...(turn.from ? { from: turn.from } : {}) })))
  const id = await writers[harness].create({ title: copyTitle(conversation), directory: directory || conversation.directory, turns })
  const copy = await readConversation({ harness, id })
  link.members[harness] = newMember(id, { seen: copy.turns.map((turn) => turn.id), expected: turns.map(fingerprint).slice(copy.turns.length), waiting: [...link.members[conversation.harness].waiting] })
}

/**
 * Copies a conversation to another app, or adds what is missing if a copy exists.
 * Returns { harness, id, created, added }.
 */
export function copyConversation(reference, harness, { directory = "" } = {}) {
  if (reference.harness === harness) throw new Error("Choose a different app from the one the conversation is in.")
  return changeLinks((state) => copyWithin(state, reference, harness, directory))
}

async function copyWithin(state, reference, harness, directory) {
  const conversation = await readConversation(reference)
  const known = findLink(state, conversation)
  const link = known || ensureLink(state, conversation)
  try {
    if (link.members[harness]) {
      try {
        await readers[harness].summary(link.members[harness].id)
      } catch {
        delete link.members[harness] // The user deleted the copy.
      }
    }
    const member = link.members[reference.harness]
    if (!link.members[harness]) {
      // The other copies still need the turns that this one is about to include.
      await collect(link, reference.harness)
      member.seen = [...new Set([...member.seen, ...conversation.turns.filter((turn) => turn.done).map((turn) => turn.id)])]
      await addMember(link, harness, conversation, directory)
      return { harness, id: link.members[harness].id, created: true, added: conversation.turns.length }
    }
    await collect(link, reference.harness, { force: true })
    const waiting = link.members[harness].waiting.length
    const added = await deliver(link, harness)
    if (waiting && !added) throw new Error(`${HARNESS_NAMES[harness]} has that conversation open. ATool will add ${waiting === 1 ? "the new turn" : `the ${waiting} new turns`} when it can.`)
    return { harness, id: link.members[harness].id, created: false, added }
  } finally {
    if (!known && Object.keys(link.members).length < 2) state.links = state.links.filter((entry) => entry !== link)
  }
}

/** Marks a conversation for sync and makes the missing copies. */
export function startSync(reference, harnesses = HARNESSES) {
  return changeLinks(async (state) => {
    const errors = {}
    for (const harness of harnesses) {
      if (harness === reference.harness || findLink(state, reference)?.members[harness]) continue
      try {
        await copyWithin(state, reference, harness, "")
      } catch (error) {
        errors[harness] = error.message
      }
    }
    const link = findLink(state, reference)
    if (!link) throw new Error(Object.values(errors)[0] || "No other app could take a copy.")
    link.sync = true
    link.wanted = harnesses.filter((harness) => harness !== reference.harness || link.members[harness])
    return { link, errors }
  })
}

/** Stops the sync. The conversations stay as they are. */
export function stopSync(reference) {
  return changeLinks((state) => {
    const link = findLink(state, reference)
    if (!link) return { stopped: false }
    link.sync = false
    for (const member of Object.values(link.members)) member.error = ""
    return { stopped: true }
  })
}

export function setSyncAll(enabled) {
  return changeLinks((state) => {
    state.syncAll = Boolean(enabled)
    // Only conversations used from now on, so old ones do not fill every history.
    state.syncAllSince = enabled ? Date.now() : 0
    return { syncAll: state.syncAll }
  })
}

const canTry = (harness) => harness !== "antigravity" || antigravityAppIsOpen()

async function syncLink(link) {
  let moved = 0
  for (const harness of Object.keys(link.members)) {
    const member = link.members[harness]
    try {
      await collect(link, harness)
      Object.assign(member, { error: "", missing: 0 })
    } catch (error) {
      member.error = error.message
      // Checked more than once, in case the app was only rewriting its file.
      if (error.code === "GONE") member.missing = (member.missing || 0) + 1
      if (member.missing >= 3) delete link.members[harness]
    }
  }
  if (Object.keys(link.members).length < 2) link.sync = false
  for (const harness of Object.keys(link.members)) {
    const member = link.members[harness]
    if (!canTry(harness)) continue
    try {
      moved += await deliver(link, harness)
    } catch (error) {
      member.error = error.message
    }
  }
  return moved
}

async function needsWork(link) {
  for (const [harness, member] of Object.entries(link.members)) {
    if (member.waiting.length && canTry(harness)) return true
    if (harness === "claude" && claudeHasLeftovers(member.id)) return true
    try {
      if (!member.revision || (await readers[harness].revision(member.id)) !== member.revision) return true
    } catch (error) {
      if (!member.error || error.code === "GONE") return true
    }
  }
  return false
}

/** One pass over the synced conversations. Returns how many turns were copied. */
export async function syncOnce() {
  const state = readLinks()
  if (state.syncAll) await adoptRecent(state)
  const waiting = []
  for (const link of readLinks().links) if (link.sync && (await needsWork(link))) waiting.push(link.id)
  if (!waiting.length) return 0
  return changeLinks(async (current) => {
    let moved = 0
    for (const link of current.links) if (link.sync && waiting.includes(link.id)) moved += await syncLink(link)
    return moved
  })
}

// "Sync all" looks for new conversations less often than synced ones are checked,
// and does not read one again until it changes.
const ADOPT_EVERY_MS = 10_000
const looked = new Map()
let nextAdopt = 0

async function adoptRecent(state) {
  if (Date.now() < nextAdopt) return
  nextAdopt = Date.now() + ADOPT_EVERY_MS
  const { conversations } = await listConversations({ limit: 20 })
  for (const conversation of conversations) {
    const key = `${conversation.harness}:${conversation.id}`
    // Filesystem mtimes can trail Date.now() by a fraction of a millisecond on Windows.
    if (conversation.updatedAt + 1 < state.syncAllSince || conversation.place === "cli" || looked.get(key) === conversation.updatedAt || findLink(readLinks(), conversation)) continue
    looked.set(key, conversation.updatedAt)
    const { turns } = await readConversation(conversation)
    if (turns.at(-1)?.done) await startSync(conversation).catch(() => {})
  }
}
