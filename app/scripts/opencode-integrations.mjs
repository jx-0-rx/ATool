// Connects new providers to OpenCode from ATool's panel. OpenCode's own service keeps
// the keys and does the sign-ins; ATool only passes on what the user typed.

import { openCodeRequest } from "./conversations/readers.mjs"

const call = async (method, pathname, body) => (await openCodeRequest(method, pathname, body))?.data

const connectPath = (id, rest) => `/api/integration/${encodeURIComponent(id)}/connect/${rest}`

/** Every provider OpenCode knows, with the ways to connect it that fit in a form. */
export async function listIntegrations() {
  const list = await call("GET", "/api/integration")
  return list.map(({ id, name, methods, connections }) => ({
    id,
    name,
    connected: connections.length > 0,
    methods: methods
      .filter((method) => method.type === "key" || method.type === "oauth")
      .map((method) => ({
        type: method.type,
        id: method.id,
        label: method.label || (method.type === "key" ? "API key" : "Sign in"),
        form: method.form || [],
      })),
    env: methods.flatMap((method) => (method.type === "env" ? method.names : [])),
  }))
}

export async function connectWithKey({ id, key, answer }) {
  if (!String(key || "").trim()) throw new Error("Type the API key.")
  await call("POST", connectPath(id, "key"), { key: String(key).trim(), ...(answer ? { answer } : {}) })
}

/** Returns the page to open. `mode` says whether the user has to paste a code back. */
export async function startSignIn({ id, methodID, answer }) {
  const { attemptID, url, instructions, mode } = await call("POST", connectPath(id, "oauth"), {
    methodID,
    ...(answer ? { answer } : {}),
  })
  return { attemptID, url, instructions, mode }
}

export async function signInStatus({ id, attemptID }) {
  const { status, message } = await call("GET", connectPath(id, `oauth/${encodeURIComponent(attemptID)}`))
  return { status, message }
}

export async function finishSignIn({ id, attemptID, code }) {
  await call("POST", connectPath(id, `oauth/${encodeURIComponent(attemptID)}/complete`), { code: String(code || "").trim() })
}
