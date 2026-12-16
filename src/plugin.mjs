import tools from "../tools.json" with { type: "json" }
import { callTool, Unauthorized } from "./mcp.mjs"
import { authorize, baseUrl, refresh as renewSignIn, SIGN_IN_AGAIN } from "./oauth.mjs"

export const PROVIDER = "reme"
const DEFAULT_URL = "https://reme.day"
// REME's access tokens last 15 minutes.
const REFRESH_LEAD = 60_000

export async function RemePlugin(input, options = {}) {
  const base = baseUrl(options.url ?? DEFAULT_URL)
  const { client } = input

  function checkSignIn(stored) {
    if (stored?.type !== "oauth" || !stored.refresh) throw new Error(`Not signed in to REME. ${SIGN_IN_AGAIN}`)
    if (stored.resource !== `${base}/api/mcp` || stored.tokenEndpoint !== `${base}/oauth/token`)
      throw new Error(`This sign-in does not match the configured REME server. ${SIGN_IN_AGAIN}`)
  }

  // magpie renews sign-ins before model requests, not before tool calls, so a tool
  // renews the token itself, inside the renewal lock magpie's own renewal takes.
  async function token(signal, refused) {
    const access = await client.auth.lock({ path: { id: PROVIDER } }, async (stored) => {
      checkSignIn(stored)
      const due = refused ? stored.access === refused : stored.expires - REFRESH_LEAD <= Date.now()
      if (!due) return stored.access
      const next = await renewSignIn(stored, signal)
      await client.auth.set({ path: { id: PROVIDER }, body: { ...stored, ...next } })
      return next.access
    })
    if (typeof access !== "string") throw new Error("This magpie cannot renew a plugin's sign-in. Update magpie.")
    return access
  }

  async function run(name, args, signal) {
    const access = await token(signal)
    try {
      return await callTool(base, access, name, args, signal)
    } catch (error) {
      if (!(error instanceof Unauthorized)) throw error
      return callTool(base, await token(signal, access), name, args, signal)
    }
  }

  return {
    config: async (config) => {
      config.provider ??= {}
      config.provider[PROVIDER] ??= { name: "REME", models: {} }
    },
    auth: {
      provider: PROVIDER,
      single: true,
      methods: [
        {
          type: "oauth",
          label: "Sign in to REME",
          authorize: (_inputs, opts) => authorize(base, input.directory, { signal: opts?.signal }),
        },
      ],
      refreshLead: REFRESH_LEAD,
      async refresh(auth) {
        checkSignIn(auth)
        return renewSignIn(auth)
      },
    },
    tool: Object.fromEntries(
      tools.map((t) => [
        t.name,
        { description: t.description, args: t.inputSchema, execute: (args, ctx) => run(t.name, args, ctx.abort) },
      ]),
    ),
  }
}
