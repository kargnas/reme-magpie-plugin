// Rewrites tools.json from REME's own tools/list. magpie lists a plugin's tools once,
// when it loads the plugin, so the plugin ships this list instead of asking REME.
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { rpc } from "../src/mcp.mjs"
import { authorize, baseUrl } from "../src/oauth.mjs"

const base = baseUrl(process.argv[2] ?? "https://reme.day")
const dir = await mkdtemp(join(tmpdir(), "reme-sync-tools-"))
let auth
try {
  const signIn = await authorize(base, dir)
  console.log(`Open this address, sign in, and allow read and write access:\n${signIn.url}`)
  auth = await signIn.callback()
} finally {
  await rm(dir, { recursive: true, force: true })
}
if (auth.type !== "success") throw new Error(auth.error)

const tools = []
let cursor
do {
  const page = await rpc(base, auth.access, "tools/list", cursor ? { cursor } : {})
  tools.push(...page.tools)
  cursor = page.nextCursor
} while (cursor)

const hints = tools.map((tool) => tool.annotations?.readOnlyHint)
if (hints.some((hint) => typeof hint !== "boolean"))
  throw new Error("REME returned a tool without a valid readOnlyHint. Check the REME server version.")
if (!hints.includes(true) || !hints.includes(false))
  throw new Error("REME must list both read and write tools. Run sync-tools again with read and write access.")

const snapshot = tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
const pending = new URL(`.tools-${process.pid}.json`, import.meta.url)
try {
  await writeFile(pending, `${JSON.stringify(snapshot, null, 2)}\n`)
  await rename(pending, new URL("../tools.json", import.meta.url))
} finally {
  await rm(pending, { force: true })
}
console.log(`Wrote ${tools.length} tools to tools.json. Disconnect "REME for magpie" in REME's Settings → API & MCP if you no longer need it.`)
