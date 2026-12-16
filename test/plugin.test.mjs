import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { mkdtemp } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, beforeEach, test } from "node:test"
import { PROTOCOL } from "../src/mcp.mjs"
import { authorize } from "../src/oauth.mjs"
import { RemePlugin } from "../src/plugin.mjs"

// A stand-in for REME: dynamic registration, PKCE, rotating refresh tokens (REME's one grace
// reuse left out), and the 2026-07-28 MCP request checks the real /api/mcp makes.
const reme = { registrations: 0, refreshes: 0, access: "", refresh: "", challenge: "" }
let server
let base

function body(req) {
  return new Promise((resolve) => {
    let s = ""
    req.on("data", (c) => (s += c))
    req.on("end", () => resolve(s))
  })
}

function issue(res) {
  reme.access = `access-${Math.random()}`
  reme.refresh = `refresh-${Math.random()}`
  res.end(JSON.stringify({ token_type: "Bearer", expires_in: 900, access_token: reme.access, refresh_token: reme.refresh }))
}

before(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url, base)
    res.setHeader("content-type", "application/json")
    if (url.pathname === "/.well-known/oauth-authorization-server") {
      return res.end(JSON.stringify({
        issuer: base,
        authorization_endpoint: `${base}/oauth/authorize`,
        token_endpoint: `${base}/oauth/token`,
        registration_endpoint: `${base}/oauth/register`,
        code_challenge_methods_supported: ["S256"],
      }))
    }
    if (url.pathname === "/oauth/register") {
      reme.registrations++
      return res.writeHead(201).end(JSON.stringify({ client_id: `client-${reme.registrations}` }))
    }
    if (url.pathname === "/oauth/token") {
      const p = new URLSearchParams(await body(req))
      if (p.get("resource") !== `${base}/api/mcp`) return res.writeHead(400).end('{"error":"invalid_target"}')
      if (p.get("grant_type") === "authorization_code") {
        const s256 = createHash("sha256").update(p.get("code_verifier")).digest("base64url")
        if (p.get("code") !== "the-code" || s256 !== reme.challenge) return res.writeHead(400).end('{"error":"invalid_grant"}')
        return issue(res)
      }
      reme.refreshes++
      if (p.get("refresh_token") !== reme.refresh) return res.writeHead(400).end('{"error":"invalid_grant"}')
      return issue(res)
    }
    if (url.pathname === "/api/mcp") {
      const rpc = JSON.parse(await body(req))
      if (req.headers.authorization !== `Bearer ${reme.access}`) return res.writeHead(401).end("{}")
      const meta = rpc.params._meta ?? {}
      const ok = req.headers["mcp-protocol-version"] === PROTOCOL && meta["io.modelcontextprotocol/protocolVersion"] === PROTOCOL &&
        req.headers["mcp-method"] === rpc.method && req.headers["mcp-name"] === rpc.params.name
      if (!ok) return res.writeHead(400).end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, error: { code: -32001, message: "Header mismatch" } }))
      const failed = rpc.params.arguments?.fail === true
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: {
        content: [{ type: "text", text: failed ? "The page field must be an integer." : JSON.stringify({ tool: rpc.params.name, args: rpc.params.arguments }) }],
        isError: failed,
      } }))
    }
    res.writeHead(404).end("{}")
  })
  await new Promise((r) => server.listen(0, "127.0.0.1", r))
  base = `http://127.0.0.1:${server.address().port}`
})

after(() => server.close())

beforeEach(() => {
  reme.refreshes = 0
})

// magpie's plugin-auth.json and its renewal lock, as client.auth gives them to a plugin.
function magpieClient(stored) {
  let queue = Promise.resolve()
  const client = {
    stored,
    auth: {
      set: async ({ body }) => {
        client.stored = body
        return { data: true }
      },
      lock: (_opts, fn) => {
        const run = queue.then(() => fn(structuredClone(client.stored)))
        queue = run.catch(() => {})
        return run
      },
    },
  }
  return client
}

async function signIn(dir) {
  const started = await authorize(base, dir, { timeout: 5000 })
  const url = new URL(started.url)
  reme.challenge = url.searchParams.get("code_challenge")
  const redirect = url.searchParams.get("redirect_uri")
  const forged = await fetch(`${redirect}?code=the-code&state=someone-else`)
  assert.equal(forged.status, 400, "a callback with another state must not finish the sign-in")
  await fetch(`${redirect}?code=the-code&state=${url.searchParams.get("state")}`)
  return { auth: await started.callback(), redirect }
}

test("signs in with PKCE and reuses the registered client and its port", async () => {
  const dir = await mkdtemp(join(tmpdir(), "reme-plugin-"))
  const registered = reme.registrations
  const first = await signIn(dir)
  assert.equal(first.auth.type, "success")
  assert.equal(first.auth.access, reme.access)
  assert.equal(first.auth.refresh, reme.refresh)
  assert.equal(first.auth.resource, `${base}/api/mcp`)
  const second = await signIn(dir)
  assert.equal(second.auth.type, "success")
  assert.equal(reme.registrations, registered + 1, "the second sign-in reuses the saved client")
  assert.equal(second.redirect, first.redirect)
})

async function signedInPlugin({ expires }) {
  const dir = await mkdtemp(join(tmpdir(), "reme-plugin-"))
  const { auth } = await signIn(dir)
  const { type, ...saved } = auth
  const client = magpieClient({ type: "oauth", ...saved, expires })
  const hooks = await RemePlugin({ client, directory: dir }, { url: base })
  const call = (name, args) => hooks.tool[name].execute(args, { abort: AbortSignal.timeout(5000) })
  return { client, hooks, call }
}

test("two tool calls on an expiring token renew it once, so one refresh token is never spent twice", async () => {
  const { client, call } = await signedInPlugin({ expires: Date.now() })
  const [a, b] = await Promise.all([call("list_projects", {}), call("get_todo", { id: 7 })])
  assert.equal(reme.refreshes, 1)
  assert.equal(client.stored.refresh, reme.refresh, "the rotated refresh token is saved to magpie")
  assert.deepEqual(JSON.parse(a.content[0].text), { tool: "list_projects", args: {} })
  assert.deepEqual(JSON.parse(b.content[0].text), { tool: "get_todo", args: { id: 7 } })
})

test("a refused access token is renewed and the call tried once more", async () => {
  const { call } = await signedInPlugin({ expires: Date.now() + 3_600_000 })
  const old = reme.access
  reme.access = "revoked-on-the-server"
  const out = await call("list_projects", {})
  assert.equal(reme.refreshes, 1)
  assert.notEqual(reme.access, old)
  assert.equal(JSON.parse(out.content[0].text).tool, "list_projects")
})

test("REME's tool error reaches the agent as an error", async () => {
  const { call } = await signedInPlugin({ expires: Date.now() + 3_600_000 })
  await assert.rejects(call("list_recordings", { fail: true }), /page field must be an integer/)
})

test("a refresh REME refuses asks the user to sign in again", async () => {
  const { client, hooks, call } = await signedInPlugin({ expires: Date.now() })
  client.stored.refresh = "spent-elsewhere"
  await assert.rejects(call("list_projects", {}), /Sign in to REME again/)
  await assert.rejects(hooks.auth.refresh(client.stored), (e) => e.signIn === "expired")
})
