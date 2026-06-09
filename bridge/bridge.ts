/**
 * picode bridge — pi brain behind opencode's real UI.
 *
 * A small HTTP server that the opencode TUI connects to. Static/metadata
 * endpoints (config, providers, agents, commands, path, ...) are proxied to a
 * real opencode server so their shapes are always correct. The conversation
 * surface (sessions, messages, events, prompt) is intercepted and driven by
 * pi's AgentSession, so pi is the actual agent brain while opencode renders it.
 *
 * Milestone-gated: with `pi` absent, every route proxies (proves the real TUI
 * runs through the bridge). With `pi` wired, conversation routes use pi.
 */

import type { Server } from "bun"
import { createPiConversation, type PiConversation } from "./pi-conversation"

export interface BridgeOptions {
  port: number
  /** Base URL of the real opencode server used for metadata endpoints. */
  target: string
  /** Working directory for the agent. */
  cwd: string
  /** When false, run as a pure proxy (no pi) — used to validate the TUI seam. */
  usePi?: boolean
}

// Routes owned by pi (the conversation). Everything else proxies to opencode.
function isConversationRoute(method: string, pathname: string): boolean {
  if (pathname === "/global/event" || pathname === "/event") return true
  if (pathname === "/session" && (method === "GET" || method === "POST")) return true
  if (pathname === "/session/status") return true
  if (/^\/session\/[^/]+$/.test(pathname)) return true
  if (/^\/session\/[^/]+\/(message|prompt_async|prompt|abort|children|todo|diff)/.test(pathname)) return true
  return false
}

async function proxy(target: string, req: Request): Promise<Response> {
  const url = new URL(req.url)
  const dest = target + url.pathname + url.search
  const headers = new Headers(req.headers)
  headers.delete("host")
  const init: RequestInit & { duplex?: "half" } = {
    method: req.method,
    headers,
    redirect: "manual",
    signal: req.signal,
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    init.body = req.body
    init.duplex = "half"
  }
  const resp = await fetch(dest, init)
  // fetch() already decoded the body, so drop encoding/length headers that no
  // longer match — otherwise the client tries to gunzip plain bytes (ZlibError).
  const outHeaders = new Headers(resp.headers)
  outHeaders.delete("content-encoding")
  outHeaders.delete("content-length")
  outHeaders.delete("transfer-encoding")
  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers: outHeaders,
  })
}

export function startBridge(opts: BridgeOptions): Server {
  const pi: PiConversation | undefined = opts.usePi ? createPiConversation({ cwd: opts.cwd }) : undefined

  return Bun.serve({
    port: opts.port,
    idleTimeout: 0,
    async fetch(req) {
      const url = new URL(req.url)
      if (pi && isConversationRoute(req.method, url.pathname)) {
        const handled = await pi.handle(req, url)
        if (handled) return handled
      }
      // Expose pi's models in opencode's model picker.
      if (pi && req.method === "GET" && url.pathname === "/config/providers") {
        return pi.augmentProviders(await proxy(opts.target, req))
      }
      return proxy(opts.target, req)
    },
    error(err) {
      console.error("[picode-bridge] error", err)
      return new Response("bridge error", { status: 502 })
    },
  })
}
