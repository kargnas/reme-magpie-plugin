import pkg from "../package.json" with { type: "json" }

// REME's /api/mcp speaks MCP 2026-07-28: every request is stateless and carries the
// protocol version in its _meta, mirrored in headers the server checks against the body.
export const PROTOCOL = "2026-07-28"

const CLIENT = { name: pkg.name, version: pkg.version }

export class Unauthorized extends Error {}

export async function rpc(base, access, method, params, signal) {
  const response = await fetch(new URL("/api/mcp", base), {
    method: "POST",
    redirect: "error",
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
  if (response.status === 401) throw new Unauthorized("REME refused the access token. Sign in to REME again.")
  const text = await response.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(`REME answered ${response.status} with a body that is not JSON.`)
  }
  if (body?.error) {
    const { code, message } = body.error
    const missing = method === "tools/call" && code === -32602 && message === `Tool [${params.name}] not found.`
    const reason = missing
      ? `${message} Check whether your REME connection offers this tool. If the tool changed, update the REME plugin.`
      : `REME answered ${response.status}: ${message ?? "unknown error"}`
    throw Object.assign(new Error(reason), { code })
  }
  if (!response.ok || !body?.result) throw new Error(`REME answered ${response.status} without a result.`)
  return body.result
}

export async function callTool(base, access, name, args, signal) {
  const result = await rpc(base, access, "tools/call", { name, arguments: args ?? {} }, signal)
  const content = Array.isArray(result.content) ? result.content : []
  if (result.isError) {
    const message = content.filter((p) => p?.type === "text").map((p) => p.text).join("\n")
    throw new Error(message || `REME's ${name} failed.`)
  }
  return { content }
}
