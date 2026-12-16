import pkg from "../package.json" with { type: "json" }

// REME's /api/mcp speaks MCP 2026-07-28: every request is stateless and carries the
// protocol version in its _meta, mirrored in headers the server checks against the body.
export const PROTOCOL = "2026-07-28"

const CLIENT = { name: pkg.name, version: pkg.version }

export class Unauthorized extends Error {}

export async function rpc(base, access, method, params, signal) {
  const response = await fetch(new URL("/api/mcp", base), {
    method: "POST",
    signal,
    headers: {
      authorization: `Bearer ${access}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL,
      "mcp-method": method,
      ...(params.name ? { "mcp-name": params.name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": PROTOCOL,
          "io.modelcontextprotocol/clientCapabilities": {},
          "io.modelcontextprotocol/clientInfo": CLIENT,
        },
      },
    }),
  })
  if (response.status === 401) throw new Unauthorized("REME refused the access token.")
  const text = await response.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(`REME answered ${response.status} with a body that is not JSON.`)
  }
  if (body?.error)
    throw Object.assign(new Error(`REME answered ${response.status}: ${body.error.message ?? "unknown error"}`), { code: body.error.code })
  if (!response.ok || !body?.result) throw new Error(`REME answered ${response.status} without a result.`)
  return body.result
}

export async function callTool(base, access, name, args, signal) {
  let result
  try {
    result = await rpc(base, access, "tools/call", { name, arguments: args ?? {} }, signal)
  } catch (error) {
    // REME registers its write tools only on a read-and-write connection and answers any
    // other tool name with -32602 "Tool [name] not found".
    if (error.code !== -32602 || !/not found/i.test(error.message)) throw error
    throw new Error(
      `REME has no ${name} for this sign-in. A read-only sign-in cannot use tools that change data: ` +
        "allow read and write access for magpie in REME under Settings → API & MCP. " +
        "If it already allows writing, update the REME plugin, as REME may have renamed or removed this tool.",
    )
  }
  const content = Array.isArray(result.content) ? result.content : []
  if (result.isError) {
    const message = content.filter((p) => p?.type === "text").map((p) => p.text).join("\n")
    throw new Error(message || `REME's ${name} failed.`)
  }
  return { content }
}
