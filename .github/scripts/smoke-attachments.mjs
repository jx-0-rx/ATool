// Files attached in OpenCode must reach Antigravity in a form it can read, in
// Direct and ACP, and never disappear silently. Neither must the conversation or
// the real limits when ATool works in ACP mode. Offline. Runs with Node.js 24.
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const src = (name) => new URL(`../../app/src/${name}`, import.meta.url).href
const { carryMedia, originalMediaType, readableAttachment } = await import(src("attachments.ts"))
const { createDirectLanguageModel } = await import(src("direct-language-model.ts"))
const { buildPromptBlocks } = await import(src("bridge.ts"))
const { historyText, missedMessages, syncAfter } = await import(src("acp-history.ts"))
const { discoverAntigravityModels } = await import(new URL("../../app/scripts/antigravity-harness.mjs", import.meta.url).href)
const { resolveModelMeta } = await import(src("model-meta.ts"))

const gemini = { family: "gemini", inputModalities: ["text", "image", "audio", "video", "pdf"] }
const claude = resolveModelMeta("claude-sonnet-5-5", { modelInfo: undefined })
const b64 = (value) => Buffer.from(value, value.startsWith?.("\x89") ? "latin1" : "utf8").toString("base64")
const binary = (text) => Buffer.from(text, "latin1")
const PNG = binary("\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
const WAV = binary("RIFF\x24\0\0\0WAVEfmt \x10\0\0\0")
const MP4 = binary("\0\0\0\x20ftypisom\0\0\x02\0isomiso2")
const ZIP = binary("PK\x03\x04\x14\0\0\0\x08\0")
const read = (mime, bytes, name, model = gemini) => readableAttachment({ mime, name, data: Buffer.from(bytes).toString("base64") }, model)
let passed = 0
async function test(name, run) {
  await run()
  passed += 1
  console.log(`ok - ${name}`)
}

await test("text and code are sent as text, whatever type they declare", () => {
  for (const mime of ["text/plain", "text/x-log", "application/json", "application/yaml", "application/octet-stream", "", "image/svg+xml", "video/mp2t"]) {
    for (const model of [gemini, claude]) {
      assert.match(read(mime, "secret: ñandú", "notes", model).text, /<attachment name="notes">\nsecret: ñandú\n<\/attachment>/, mime)
    }
  }
})

await test("UTF-16 and Windows-1252 texts are decoded", () => {
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("año", "utf16le")])
  assert.equal(read("text/plain", utf16, "a.txt").content, "año")
  assert.equal(read("text/plain", binary("a\xf1o"), "a.txt").content, "año")
})

await test("a long text with an accent at the sampling limit stays a text", () => {
  for (let pad = 12_280; pad < 12_292; pad += 1) assert.ok(read("text/plain", `${"a".repeat(pad)}ñ${"b".repeat(9000)}`, "a").content?.includes("ñ"))
})

await test("files without a known type are recognized by their content", () => {
  assert.equal(read("application/octet-stream", PNG, "x").mime, "image/png")
  assert.equal(read("application/octet-stream", WAV, "x").mime, "audio/wav")
  assert.equal(read("", MP4, "x").mime, "video/mp4")
  assert.equal(read("application/octet-stream", binary("%PDF-1.7\n"), "x").mime, "application/pdf")
})

await test("what a model cannot read becomes a visible note", () => {
  assert.match(read("application/zip", ZIP, "a.zip").text, /a\.zip/)
  assert.match(read("audio/wav", WAV, "a.wav", claude).text, /does not accept audio/)
  assert.match(read("video/mp4", MP4, "a.mp4", claude).text, /does not accept video/)
  assert.match(read("image/bmp", binary("BM\0\0\0\x01"), "a.bmp", claude).text, /a\.bmp/)
  assert.equal(read("image/png", PNG, "a.png", claude).mime, "image/png")
})

await test("audio and video pass through OpenCode only when the model accepts them", () => {
  // OpenCode only accepts instances of its own class.
  class Asset {
    constructor({ source }) {
      this.source = source
    }
    get mediaType() {
      return this.source.mediaType
    }
  }
  const part = (mediaType) => ({ type: "media", media: new Asset({ source: { type: "base64", data: "AAAA", mediaType } }) })
  const event = () => ({
    messages: [
      { role: "user", content: [part("audio/wav"), part("video/mp4"), part("image/png")] },
      { role: "tool", content: [{ type: "tool-result", id: "1", name: "read", result: { type: "content", value: [{ type: "file", uri: "data:audio/mpeg;base64,AAAA", mime: "audio/mpeg" }] } }] },
    ],
  })
  const carried = event()
  carryMedia(carried, gemini.inputModalities)
  const types = carried.messages[0].content.map((item) => item.media.mediaType)
  for (const item of carried.messages[0].content) assert.ok(item.media instanceof Asset && item.media.source.data === "AAAA")
  // OpenCode only inspects types that start with image/, audio/ or video/, and PDF.
  assert.ok(types.slice(0, 2).every((type) => type.startsWith("application/") && type !== "application/pdf"))
  assert.deepEqual(types.map(originalMediaType), ["audio/wav", "video/mp4", "image/png"])
  const [file] = carried.messages[1].content[0].result.value
  assert.equal(originalMediaType(file.mime), "audio/mpeg")
  assert.ok(file.uri.startsWith(`data:${file.mime};base64,AAAA`))
  const untouched = event()
  carryMedia(untouched, claude.inputModalities)
  assert.deepEqual(untouched, event())
})

const carriedWav = (() => {
  const event = { messages: [{ role: "user", content: [{ type: "media", media: "data:audio/wav;base64,AAAA", mediaType: "audio/wav" }] }] }
  carryMedia(event, ["audio"])
  return event.messages[0].content[0].mediaType
})()
const prompt = [
  {
    role: "user",
    content: [
      { type: "text", text: "hi" },
      { type: "file", data: new Uint8Array(WAV), mediaType: carriedWav, filename: "a.wav" },
      { type: "file", data: b64('{"a":1}'), mediaType: "application/json", filename: "a.json" },
      { type: "file", data: new Uint8Array(ZIP), mediaType: "application/zip", filename: "a.zip" },
    ],
  },
]

await test("Direct sends the real types, in messages and tool results", async () => {
  let request
  const manager = {
    async *stream(args) {
      request = args.request
      yield { type: "finish", reason: "stop" }
    },
  }
  const tool = {
    role: "tool",
    content: [{
      type: "tool-result", toolCallId: "1", toolName: "read",
      output: { type: "content", value: [
        { type: "file-data", data: WAV.toString("base64"), mediaType: carriedWav },
        { type: "file-data", data: b64("a: 1"), mediaType: "application/yaml", filename: "a.yaml" },
      ] },
    }],
  }
  await createDirectLanguageModel({ modelID: "gemini-test", manager, resolveMissingInfo: () => undefined }).doGenerate({ prompt: [...prompt, tool] })
  const [text, audio, json, zip] = request.messages[0].content
  assert.equal(text.text, "hi")
  assert.equal(audio.media.source.mediaType, "audio/wav")
  assert.equal(audio.media.source.data, WAV.toString("base64"))
  assert.match(json.text, /\{"a":1\}/)
  assert.match(zip.text, /a\.zip/)
  const [toolAudio, toolText] = request.messages[1].content[0].result.value
  assert.equal(toolAudio.mime, "audio/wav")
  assert.ok(toolAudio.uri.startsWith("data:audio/wav;base64,"))
  assert.match(toolText.text, /a: 1/)
  assert.doesNotMatch(JSON.stringify(request), /vnd\.atool/)
})

await test("ACP sends the same files as blocks agy reads", () => {
  const [text, audio, json, zip] = buildPromptBlocks(prompt, gemini)
  assert.equal(text.text, "hi")
  assert.deepEqual(audio, { type: "audio", data: WAV.toString("base64"), mimeType: "audio/wav" })
  assert.deepEqual(json.resource, { uri: "attachment:///a.json", mimeType: "text/plain", text: '{"a":1}' })
  assert.match(zip.text, /a\.zip/)
})

await test("ACP receives the turns agy has not seen, and only those", () => {
  const user = (text) => ({ role: "user", content: [{ type: "text", text }] })
  const reply = (text) => ({ role: "assistant", content: [{ type: "text", text }] })
  const first = [{ role: "system", content: "rules" }, user("one"), reply("1")]
  const two = [...first, user("two")]
  assert.deepEqual(missedMessages(two, undefined).map((message) => message.role), ["user", "assistant"])
  const sync = syncAfter(two)
  assert.deepEqual(missedMessages([...two, reply("2"), user("three")], sync), [], "agy answered the previous turn")
  const direct = [...two, reply("2"), user("three"), reply("3"), user("four")]
  assert.deepEqual(missedMessages(direct, sync).map((message) => message.content[0].text), ["three", "3"])
  assert.deepEqual(missedMessages([user("rewritten one"), reply("1"), user("rewritten two"), reply("2"), user("three")], sync), [])
  assert.equal(missedMessages([user("summary"), user("three")], sync).length, 1, "after a compaction the summary is sent")
  const [history, message] = buildPromptBlocks(direct, gemini, missedMessages(direct, sync))
  assert.match(history.text, /User:\nthree[\s\S]*Assistant:\n3/)
  assert.equal(message.text, "four")
  const long = historyText([user("old"), reply("x".repeat(1_599_990)), user("new")])
  assert.ok(long.includes("new") && long.includes("omitted") && long.length < 1_700_000)
})

await test("without synced limits other apps still get the real context", () => {
  const catalogFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "atool-limits-")), "catalog.json")
  fs.writeFileSync(catalogFile, JSON.stringify({ models: { a: { id: "gemini-helium" }, b: { id: "claude-sonnet-5-5" } } }))
  const [g, c] = discoverAntigravityModels({ catalogFile })
  assert.equal(g.context, 1_048_576)
  assert.equal(c.context, 1_000_000)
  assert.ok(g.supportsImages && c.supportsImages)
  fs.rmSync(path.dirname(catalogFile), { recursive: true, force: true })
})

console.log(`Attachments: ${passed} checks passed`)
process.exit(0)
