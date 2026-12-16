// Rewrites tools.json from REME's own tools/list. magpie lists a plugin's tools once,
// when it loads the plugin, so the plugin ships this list instead of asking REME.
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { rpc } from "../src/mcp.mjs"
import { authorize, baseUrl } from "../src/oauth.mjs"

const base = baseUrl(process.argv[2] ?? "https://reme.day")
const signIn = await authorize(base, await mkdtemp(join(tmpdir(), "reme-sync-tools-")))
console.log(`Open this address, sign in, and allow read and write access:\n${signIn.url}`)
const auth = await signIn.callback()
if (auth.type !== "success") throw new Error(auth.error)

const tools = []
let cursor
do {
  const page = await rpc(base, auth.access, "tools/list", cursor ? { cursor } : {})
  tools.push(...page.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })))
  cursor = page.nextCursor
} while (cursor)

await writeFile(new URL("../tools.json", import.meta.url), `${JSON.stringify(tools, null, 2)}\n`)
console.log(`Wrote ${tools.length} tools to tools.json. Disconnect "REME for magpie" in REME's Settings → API & MCP if you no longer need it.`)
