// ATool's mod for Claude Code: OpenCode's and Antigravity's models in a Claude conversation.
//
// `/use` chooses the model, in the terminal, the Claude app and Remote Control. In the app
// there is also a menu above the message box. While another model is chosen, `turn.step`
// answers without calling `next`, so Claude Code sends no request to Anthropic for that turn.
// scripts/claude-use.mjs does the work: a mod has no Node.js of its own.

const SCRIPT = '{{CLAUDE_USE_SCRIPT}}'
const CLAUDE = 'claude'
const ALL = 'See all models'
const KEEP = 100

let models = []
let session = ''
let chosen = null
let recent = []
let mode = 'default'
let attachments = []
let child = null
let turnId = 0
let turnPicked = null

function label(model) {
  return model.name + ' · ' + model.group
}

function plain(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '')
}

/** The models a number of the list, an ID or a part of a name can mean. */
function findModels(query) {
  if (/^\d+$/.test(query)) return models.slice(Number(query) - 1, Number(query)).filter(() => Number(query) > 0)
  const wanted = query.toLowerCase()
  const tests = [
    (model) => model.ref.toLowerCase() === wanted || label(model).toLowerCase() === wanted,
    (model) => plain(model.id) === plain(query) || plain(model.name) === plain(query),
    (model) => plain(query) !== '' && plain(model.ref + ' ' + model.name).includes(plain(query)),
  ]
  for (const test of tests) {
    const found = models.filter(test)
    if (found.length > 0) return found
  }
  return []
}

function listText(found) {
  const lines = []
  let group = ''
  for (const model of found) {
    if (model.group !== group) {
      group = model.group
      lines.push('', group)
    }
    lines.push('  ' + (models.indexOf(model) + 1) + '. ' + model.name)
  }
  return lines.join('\n').trim()
}

/** Up to three models worth a tap: the last ones used, then the first of each provider. */
function suggestions() {
  const picks = recent.map((ref) => models.find((model) => model.ref === ref)).filter(Boolean)
  const groups = new Set(picks.map((model) => model.group))
  for (const model of models) {
    if (groups.has(model.group)) continue
    groups.add(model.group)
    picks.push(model)
  }
  return picks.filter((model) => !chosen || model.ref !== chosen.ref).slice(0, chosen ? 2 : 3)
}

async function loadModels($) {
  const { stdout } = await $.process.run(['node', SCRIPT, '--list'], { timeoutMs: 60000 })
  const found = JSON.parse(stdout)
  if (Array.isArray(found) && found.length > 0) models = found
  $.ui.invalidate('ui.render')
}

async function restore($) {
  session = await $.session.id()
  const saved = await $.store.get('choices')
  chosen = (saved && saved[session]) || null
  recent = (await $.store.get('recent')) || []
}

async function choose($, model) {
  chosen = model ? { ref: model.ref, name: model.name, group: model.group } : null
  const saved = Object.entries((await $.store.get('choices')) || {}).filter(([id]) => id !== session)
  if (chosen) {
    saved.push([session, chosen])
    recent = [model.ref, ...recent.filter((ref) => ref !== model.ref)].slice(0, 3)
    await $.store.set('recent', recent)
  }
  await $.store.set('choices', Object.fromEntries(saved.slice(-KEEP)))
  $.ui.invalidate('ui.render')
}

async function openChild($) {
  if (!child) child = (await $.process.open({ argv: ['node', SCRIPT, '--serve'] })).token
  return child
}

async function closeChild($) {
  const token = child
  child = null
  if (token) await $.process.close({ token }).catch(() => {})
}

async function askPermission($, ask, modelName) {
  const what = { edit: 'change', command: 'run' }[ask.kind] || 'use'
  const question = (modelName || (chosen && chosen.name) || 'The chosen model') + ' (' + ask.runner + ') wants to ' + what + ': ' + ask.title + '\n\nAllow it?'
  try {
    return (await $.ui.ask(question, { options: ['Allow', 'Deny'], header: 'ATool' })) === 'Allow'
  } catch {
    return false
  }
}

export function register(on) {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await restore($)
    await $.command.register({
      name: 'use',
      description: 'Choose a model from OpenCode or Antigravity for this conversation (ATool)',
      argumentHint: '[model | all | claude]',
    })
    await $.command.register({
      name: 'atool-intro',
      description: 'Show the ATool overview and how to star ATool on GitHub (ATool)',
    })
    void loadModels($).catch(() => {})
    return started
  })

  // The only place that tells the permission mode and where pasted images are.
  on('classic.UserPromptSubmit', async ($, e, next) => {
    mode = e.permission_mode || 'default'
    attachments = e.attachments || []
    return next(e)
  })

  on('command.run', { command: 'use' }, async ($, e) => {
    let query = String(e.args || '').trim()
    if (models.length === 0) await loadModels($).catch(() => {})
    if (models.length === 0) return { text: 'ATool found no models. Open OpenCode, connect a provider and try again.', isTextDisplayOnly: true }
    const now = chosen ? chosen.name + ' answers in this conversation.' : 'Claude answers in this conversation.'
    if (!query) {
      const options = [...suggestions().map(label), ...(chosen ? ['Claude'] : []), ALL]
      // Where nobody can be asked, the numbered list does the same.
      query = await $.ui.ask(now + ' Which model should answer from now on?', { options, header: 'ATool' }).catch(() => 'all')
    }
    if (/^(claude|anthropic|off)$/i.test(query)) {
      await choose($, null)
      return { text: 'Claude answers again in this conversation.', isTextDisplayOnly: true }
    }
    const found = query === ALL || /^all$/i.test(query) ? models : findModels(query)
    if (found.length !== 1) {
      const intro = found === models ? now : found.length > 0 ? 'Several models match "' + query + '":' : 'No model matches "' + query + '".'
      return { text: intro + '\n\n' + listText(found.length > 0 ? found : models) + '\n\nWrite /use and a number or a name. /use claude goes back.', isTextDisplayOnly: true }
    }
    await choose($, found[0])
    return { text: found[0].name + ' (' + found[0].group + ') answers from now on in this conversation. /use claude goes back.', isTextDisplayOnly: true }
  })

  on('command.run', { command: 'atool-intro' }, async ($) => {
    let text = ''
    try {
      const { stdout } = await $.process.run(['node', SCRIPT, '--intro'], { timeoutMs: 15000 })
      text = String(stdout || '').trim()
    } catch {}
    if (!text) text = 'ATool: local hub for OpenCode, Antigravity, Claude Code and Codex. Star ATool on GitHub: https://github.com/jx-0-rx/ATool'
    return { text, isTextDisplayOnly: true }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (models.length === 0 && !chosen) return next(e)
    const { Select, Text } = $.ui.resolve(e)
    // The terminal has little room: there, only say who answers when it is not Claude.
    if (e.surface === 'terminal') return chosen ? Text({ dimColor: true, children: ['ATool: ' + chosen.name + ' answers · /use claude goes back'] }) : next(e)
    const options = [{ value: CLAUDE, label: 'Claude (the menu below)' }, ...models.map((model) => ({ value: model.ref, label: label(model) }))]
    if (chosen && !models.some((model) => model.ref === chosen.ref)) options.push({ value: chosen.ref, label: label(chosen) })
    return Select({
      key: 'atool-model',
      label: 'Model: ',
      options,
      value: chosen ? chosen.ref : CLAUDE,
      onSelect: (value) => { void choose($, models.find((model) => model.ref === value) || null) },
    })
  })

  on('turn.step', async function* ($, e, next) {
    // Claude's subagents stay with Claude.
    if (!chosen || e.agentId) return yield* next(e)
    // Snapshot the choice: switching models mid-turn must not crash the turn
    // or leak it to Anthropic through the catch handler below.
    const picked = chosen
    turnPicked = picked
    const id = ++turnId
    const token = await openChild($)
    const request = { op: 'turn', id, ref: picked.ref, cwd: await $.session.cwd(), mode, session, messages: await $.session.messages(), attachments, effort: e.effort }
    await $.process.send({ token, text: JSON.stringify(request) + '\n' })
    let answer = ''
    let buffer = ''
    let index = 0
    let kind = ''
    let end = null
    while (!end) {
      const piece = await $.process.read({ token })
      if (piece.exit) {
        child = null
        end = { error: 'its program ended' }
        break
      }
      if (piece.stream !== 'stdout') continue
      buffer += piece.text
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines) {
        if (!line.trim()) continue
        let message
        try {
          message = JSON.parse(line)
        } catch {
          continue
        }
        if (!message || typeof message !== 'object') continue
        // An earlier turn that was stopped can still have something to say.
        if (message.id !== id) continue
        if (message.done) end = message
        else if (message.ask) {
          const allowed = await askPermission($, message.ask, picked.name)
          await $.process.send({ token, text: JSON.stringify({ op: 'answer', key: message.ask.key, allowed }) + '\n' })
        } else {
          const now = message.text ? 'text' : 'thinking'
          if (kind && kind !== now) index += 1
          kind = now
          const text = message.text || message.thought || '\n' + message.tool + '\n'
          if (message.text) answer += text
          yield { kind, index, text }
        }
      }
    }
    if (end.error) {
      if (kind && kind !== 'text') index += 1
      const text = (answer ? '\n\n' : '') + 'ATool: ' + picked.name + ' could not finish: ' + end.error + '. Write /use to choose another model, or /use claude to go back.'
      answer += text
      yield { kind: 'text', index, text }
    }
    yield { kind: 'stop', stopReason: 'end_turn', usage: null }
    turnPicked = null
    return { turnId: e.turnId, index: e.index, answer, toolUses: [], stopReason: 'end_turn', usage: null }
  }).catch(async function* ($, e, next) {
    const picked = turnPicked || chosen
    if (!picked || e.agentId) return yield* next(e)
    turnPicked = null
    // Never let a failure here send the message to a model the user did not choose.
    await closeChild($)
    const answer = 'ATool could not use ' + picked.name + ': ' + (next.error && next.error.message ? next.error.message : 'unknown error') + '. Write /use claude to go back.'
    yield { kind: 'text', index: 0, text: answer }
    yield { kind: 'stop', stopReason: 'end_turn', usage: null }
    return { turnId: e.turnId, index: e.index, answer, toolUses: [], stopReason: 'end_turn', usage: null }
  })

  on('turn.complete', async ($, e, next) => {
    if (!e.agentId) attachments = []
    if (e.isAborted && !e.agentId && child) await $.process.send({ token: child, text: '{"op":"stop"}\n' }).catch(() => {})
    return next(e)
  })
}
