import { createHash, randomBytes } from "node:crypto"
import { readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { join } from "node:path"

const SCOPE = "mcp"
const CLIENT_NAME = "REME for magpie"
const SIGN_IN_TIMEOUT = 5 * 60_000
const CALLBACK = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/callback$/
const CLIENT_FILE = "reme-oauth-client.json"

export const SIGN_IN_AGAIN = "Sign in to REME again in magpie: Plugins → Installed → REME → Sign in."

export function baseUrl(value) {
  const url = new URL(value)
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback))
    throw new Error("The REME address must be https://, or http:// on this computer.")
  return url.origin
}

async function json(url, init, what) {
  const response = await fetch(url, { ...init, redirect: "error" })
  // Token responses can hold secrets, so their bodies never reach an error message.
  if (!response.ok) throw Object.assign(new Error(`${what} failed (${response.status}).`), { status: response.status })
  return response.json()
}

export async function metadata(base) {
  const m = await json(`${base}/.well-known/oauth-authorization-server`, {}, "Reading REME's sign-in settings")
  if (m.issuer !== base) throw new Error("The REME issuer does not match the configured server.")
  if (
    m.authorization_endpoint !== `${base}/oauth/authorize` ||
    m.token_endpoint !== `${base}/oauth/token` ||
    m.registration_endpoint !== `${base}/oauth/register`
  ) throw new Error("The REME sign-in addresses do not match the configured server.")
  if (!m.code_challenge_methods_supported?.includes("S256")) throw new Error("REME does not offer PKCE S256.")
  return m
}

async function savedClient(dir, issuer) {
  try {
    const saved = JSON.parse(await readFile(join(dir, CLIENT_FILE), "utf8"))
    const c = saved?.[issuer]
    return typeof c?.clientId === "string" && CALLBACK.test(c.redirectUri ?? "") ? c : undefined
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return undefined
    throw error
  }
}

async function saveClient(dir, issuer, client) {
  let saved = {}
  try {
    saved = JSON.parse(await readFile(join(dir, CLIENT_FILE), "utf8"))
  } catch (error) {
    if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error
  }
  if (client) saved[issuer] = client
  else delete saved[issuer]
  if (Object.keys(saved).length) await writeFile(join(dir, CLIENT_FILE), JSON.stringify(saved), { mode: 0o600 })
  else await rm(join(dir, CLIENT_FILE), { force: true })
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject)
      resolve(server.address().port)
    })
  })
}

// REME matches a loopback redirect down to its port, so a registered client keeps its
// port. When that port is taken, the sign-in registers a new client on a free one.
export async function authorize(base, dir, { signal, timeout = SIGN_IN_TIMEOUT } = {}) {
  const m = await metadata(base)
  let client = await savedClient(dir, m.issuer)
  const state = randomBytes(32).toString("base64url")
  const verifier = randomBytes(48).toString("base64url")
  const challenge = createHash("sha256").update(verifier).digest("base64url")
  let settle
  const answer = new Promise((resolve) => (settle = resolve))
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1")
    res.setHeader("content-type", "text/plain; charset=utf-8")
    res.setHeader("cache-control", "no-store")
    if (req.method !== "GET" || url.pathname !== "/callback") return res.writeHead(404).end("Not found.")
    if (url.searchParams.get("state") !== state) return res.writeHead(400).end("This sign-in link is not the one magpie started.")
    const code = url.searchParams.get("code")
    const error = url.searchParams.get("error")
    if (!code && !error) return res.writeHead(400).end("The sign-in answer has no code.")
    settle(code ? { code } : { error: "REME sign-in was declined." })
    res.end(code ? "Return to magpie or your terminal to check the sign-in result." : "REME sign-in was declined.")
  })
  let port
  try {
    port = await listen(server, client ? Number(CALLBACK.exec(client.redirectUri)[1]) : 0)
  } catch (error) {
    if (!client || error.code !== "EADDRINUSE") throw error
    client = undefined
    port = await listen(server, 0)
  }
  server.unref()
  const close = () => {
    server.close()
    server.closeAllConnections()
  }
  try {
    const redirectUri = `http://127.0.0.1:${port}/callback`
    if (!client) {
      const r = await json(m.registration_endpoint, {
        method: "POST",
        signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: CLIENT_NAME,
          application_type: "native",
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
          scope: SCOPE,
        }),
      }, "Registering magpie with REME")
      client = { clientId: r.client_id, redirectUri }
      await saveClient(dir, m.issuer, client)
    }
    const resource = `${base}/api/mcp`
    const url = new URL(m.authorization_endpoint)
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: client.clientId,
      redirect_uri: client.redirectUri,
      scope: SCOPE,
      state,
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource,
    })
    const timer = setTimeout(() => settle({ error: "REME sign-in timed out. Start it again in magpie." }), timeout)
    timer.unref()
    return {
      url: url.href,
      instructions: "Sign in to REME in your browser and choose what magpie's agents may do. The browser must run on this computer.",
      method: "auto",
      async callback(_code, opts) {
        server.ref()
        const aborted = opts?.signal ?? signal
        aborted?.addEventListener("abort", () => settle({ error: "REME sign-in was cancelled." }), { once: true })
        try {
          const a = await answer
          // A client REME no longer knows shows its error in the browser and never calls
          // back, so a sign-in that does not finish registers afresh next time.
          if (a.error) {
            await saveClient(dir, m.issuer, undefined)
            return { type: "failed", error: a.error }
          }
          const t = await json(m.token_endpoint, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              grant_type: "authorization_code",
              code: a.code,
              redirect_uri: client.redirectUri,
              client_id: client.clientId,
              code_verifier: verifier,
              resource,
            }),
          }, "Finishing the REME sign-in")
          return { type: "success", ...tokens(t), clientId: client.clientId, tokenEndpoint: m.token_endpoint, resource }
        } finally {
          clearTimeout(timer)
          close()
        }
      },
    }
  } catch (error) {
    close()
    throw error
  }
}

function tokens(t, priorRefresh) {
  if (typeof t?.access_token !== "string" || !t.access_token || !(t.expires_in > 0))
    throw new Error("REME answered the sign-in without a usable token.")
  return { access: t.access_token, refresh: t.refresh_token ?? priorRefresh, expires: Date.now() + t.expires_in * 1000 }
}

// REME replaces the refresh token on every renewal, so a renewal must run under magpie's
// renewal lock and its result must be saved before the lock is let go.
export async function refresh(auth, signal) {
  try {
    const t = await json(auth.tokenEndpoint, {
      method: "POST",
      signal,
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: auth.refresh,
        client_id: auth.clientId,
        resource: auth.resource,
      }),
    }, "Renewing the REME sign-in")
    return tokens(t, auth.refresh)
  } catch (error) {
    if (error.status === 400 || error.status === 401)
      throw Object.assign(new Error(`REME ended this sign-in. ${SIGN_IN_AGAIN}`), { signIn: "expired" })
    throw error
  }
}
