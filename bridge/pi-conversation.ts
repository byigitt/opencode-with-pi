/**
 * pi conversation layer for the picode bridge — RPC brain.
 *
 * Each opencode session drives a `pi --mode rpc` subprocess (pi's full CLI
 * runtime). This is the path that works with Claude Code OAuth: the bare
 * in-process AgentSession SDK returns "out of extra usage" for Claude, while
 * the CLI/RPC runtime (what OMP/pi use) bills correctly and works.
 *
 * We send JSONL commands on stdin (prompt / set_model / set_thinking_level /
 * abort) and read JSONL events on stdout. The events are pi AgentEvents
 * (message_start/update/end, tool_execution_*, agent_end), translated into
 * opencode message/part/GlobalEvents — the same mapping as before.
 */

import { spawn, type ChildProcess } from "node:child_process"
import { AuthStorage, ModelRegistry } from "@earendil-works/pi-coding-agent"
import type { AssistantMessage as PiAssistantMessage, TextContent, ThinkingContent } from "@earendil-works/pi-ai"

type Json = Record<string, unknown>
type ThinkingLevel = "off" | "low" | "medium" | "high"
const PI_BIN = process.env.PICODE_PI_BIN || "pi"

/**
 * Env for the spawned pi. When PI_BIN is resolved via PATH (bare "pi"), strip
 * `node_modules/.bin` entries that `bun run --cwd packages/opencode` prepends —
 * otherwise `pi` resolves to the engine-local copy instead of the user's global
 * install, and that copy bills Claude Code OAuth as metered API usage
 * ("you're out of extra usage") instead of the subscription. picode.sh already
 * pins PICODE_PI_BIN to the global path; this keeps the bridge correct when run
 * standalone too.
 */
function piEnv(): NodeJS.ProcessEnv {
  if (PI_BIN.includes("/") || !process.env.PATH) return process.env
  const cleaned = process.env.PATH.split(":")
    .filter((p) => !p.includes("/node_modules/.bin"))
    .join(":")
  return { ...process.env, PATH: cleaned }
}

interface ToolTrack {
  messageID: string
  partID: string
  tool: string
  input: Json
  start: number
  done?: boolean
}

interface PiToolCall {
  type: "toolCall"
  id: string
  name: string
  arguments?: Json
}

/**
 * pi's tool input -> the field names opencode's TUI tool renderers key off.
 * opencode's read/write/edit renderers read `input.filePath`; pi emits `path`.
 * Tool names already align (read/write/edit/bash); unknown tools fall through to
 * opencode's generic renderer (tool name + input + output).
 */
function mapToolInput(name: string, args: Json): Json {
  if ((name === "read" || name === "write" || name === "edit") && args.filePath === undefined) {
    const path = args.path ?? args.file_path
    if (typeof path === "string") return { ...args, filePath: path }
  }
  return args
}

interface SessionEntry {
  info: Json
  messages: Map<string, { info: Json; parts: Json[] }>
  order: string[]
  currentAssistant?: string
  lastUser?: string
  proc?: ChildProcess
  buf: string
  spawnedModel?: string
  streaming: boolean
  /** pi toolCallId -> the opencode tool part we created for it. */
  tools: Map<string, ToolTrack>
  /** RPC command name -> queue of resolvers awaiting that command's ack. */
  waiters: Map<string, Array<() => void>>
}

const now = () => Date.now()
const rid = (prefix: string) => `${prefix}_${now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

const DEFAULT_THINKING = (process.env.PICODE_THINKING as ThinkingLevel) || "medium"
const variantToThinking = (variant: string | undefined): ThinkingLevel | undefined => {
  switch (variant) {
    case "none":
      return "off"
    case "minimal":
    case "low":
      return "low"
    case "medium":
      return "medium"
    case "high":
    case "xhigh":
      return "high"
    default:
      return undefined
  }
}

export interface PiConversation {
  handle(req: Request, url: URL): Promise<Response | undefined>
  augmentProviders(proxied: Response): Promise<Response>
}

export function createPiConversation(opts: { cwd: string }): PiConversation {
  const sessions = new Map<string, SessionEntry>()
  const sseClients = new Set<(event: Json) => void>()
  // Registry is only used to populate opencode's model picker (augmentProviders).
  const agentDir = process.env.PI_CODING_AGENT_DIR || `${process.env.HOME}/.pi/agent`
  const modelRegistry = ModelRegistry.create(AuthStorage.create(`${agentDir}/auth.json`), `${agentDir}/models.json`)

  const emit = (type: string, properties: Json) => {
    const event = { workspace: opts.cwd, payload: { id: rid("evt"), type, properties } }
    for (const send of sseClients) send(event)
  }

  const sessionInfo = (sessionID: string): Json => ({
    id: sessionID,
    slug: sessionID,
    projectID: "global",
    directory: opts.cwd,
    title: "picode session",
    version: "local",
    time: { created: now(), updated: now() },
  })

  function ensureSession(sessionID: string): SessionEntry {
    const existing = sessions.get(sessionID)
    if (existing) return existing
    const entry: SessionEntry = { info: sessionInfo(sessionID), messages: new Map(), order: [], buf: "", streaming: false, tools: new Map(), waiters: new Map() }
    sessions.set(sessionID, entry)
    return entry
  }

  // ---- pi --mode rpc subprocess ----

  function send(entry: SessionEntry, command: Json) {
    entry.proc?.stdin?.write(`${JSON.stringify(command)}\n`)
  }

  // Send a command and resolve once pi acks it (its `{type:"response",command}`)
  // or a timeout elapses. Used to serialize set_model before the next prompt.
  function sendAndWait(entry: SessionEntry, command: Json, ack: string, timeoutMs = 4000): Promise<void> {
    return new Promise((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        resolve()
      }
      const q = entry.waiters.get(ack) ?? []
      q.push(done)
      entry.waiters.set(ack, q)
      send(entry, command)
      setTimeout(done, timeoutMs)
    })
  }

  function spawnRpc(sessionID: string, entry: SessionEntry, model: { providerID: string; modelID: string } | undefined) {
    // NOTE: extensions MUST stay enabled. With --no-extensions pi drops the
    // extension tool descriptions from its system prompt; that shorter prompt
    // makes Anthropic bill Claude Code OAuth as metered API usage ("you're out
    // of extra usage") instead of subscription. Enabling extensions makes the
    // system prompt byte-identical to `pi`'s own (verified), which bills
    // correctly. Blocking extension UI dialogs are auto-dismissed below so the
    // turn never hangs waiting for UI we don't surface.
    const args = ["--mode", "rpc", "--no-session"]
    if (model) args.push("--provider", model.providerID, "--model", model.modelID)
    const proc = spawn(PI_BIN, args, { cwd: opts.cwd, env: piEnv(), stdio: ["pipe", "pipe", "pipe"] })
    proc.stderr?.setEncoding("utf8")
    proc.stderr?.on("data", (d: string) => console.error(`[pi-rpc-stderr] ${d.slice(0, 300)}`))
    proc.stdout?.setEncoding("utf8")
    proc.stdout?.on("data", (chunk: string) => {
      entry.buf += chunk
      let idx: number
      // Strict JSONL: split on LF only, tolerate trailing CR.
      while ((idx = entry.buf.indexOf("\n")) >= 0) {
        const line = entry.buf.slice(0, idx).replace(/\r$/, "")
        entry.buf = entry.buf.slice(idx + 1)
        if (line.trim()) handleRpcLine(sessionID, entry, line)
      }
    })
    proc.on("exit", () => {
      if (entry.proc === proc) entry.proc = undefined
    })
    proc.on("error", (err) => {
      emit("session.error", { sessionID, error: { name: "UnknownError", data: { message: `pi rpc spawn failed: ${err.message}` } } })
    })
    entry.proc = proc
    entry.spawnedModel = model ? `${model.providerID}/${model.modelID}` : "default"
  }

  function handleRpcLine(sessionID: string, entry: SessionEntry, line: string) {
    let ev: { type?: string }
    try {
      ev = JSON.parse(line)
    } catch {
      return
    }
    const type = ev.type
    if (!type) return
    if (type === "response") {
      // Wake anything awaiting this command's ack (e.g. set_model before prompt).
      const cmd = (ev as { command?: string }).command
      if (cmd) entry.waiters.get(cmd)?.shift()?.()
      return
    }
    if (type === "extension_ui_request") {
      // Auto-dismiss blocking dialogs (select/confirm/input/editor) so a turn
      // never hangs waiting for UI the bridge can't surface. Fire-and-forget
      // requests (notify/setStatus/setWidget/setTitle/...) have no pending
      // promise on pi's side, so a stray response is harmless.
      const { id, method } = ev as { id?: string; method?: string }
      if (id && (method === "select" || method === "confirm" || method === "input" || method === "editor")) {
        send(entry, { type: "extension_ui_response", id, cancelled: true })
      }
      return
    }
    if (type === "agent_start" || type === "turn_start") entry.streaming = true
    if (type === "agent_end") entry.streaming = false
    try {
      mapEvent(sessionID, entry, ev as { type: string; [k: string]: unknown })
    } catch (err) {
      console.error("[picode-pi] map error", err)
    }
  }

  // ---- event mapping (pi AgentEvent -> opencode) ----

  function setPart(sessionID: string, entry: SessionEntry, messageID: string, part: Json) {
    const msg = entry.messages.get(messageID)
    if (!msg) return
    const idx = msg.parts.findIndex((p) => p.id === part.id)
    if (idx >= 0) msg.parts[idx] = part
    else msg.parts.push(part)
    emit("message.part.updated", { sessionID, part, time: now() })
  }

  const textOf = (m: PiAssistantMessage): string =>
    m.content.filter((c): c is TextContent => c.type === "text").map((c) => c.text).join("")
  const thinkingOf = (m: PiAssistantMessage): string =>
    m.content.filter((c): c is ThinkingContent => c.type === "thinking").map((c) => c.thinking).join("")
  // pi tool-call content block: { type:"toolCall", id, name, arguments }.
  const toolCallsOf = (m: PiAssistantMessage): PiToolCall[] =>
    (m.content as unknown[]).filter((c): c is PiToolCall => (c as { type?: string }).type === "toolCall")

  function ensureAssistant(sessionID: string, entry: SessionEntry, piMessage?: PiAssistantMessage): Json {
    if (entry.currentAssistant) {
      const existing = entry.messages.get(entry.currentAssistant)
      if (existing) return existing.info
    }
    const id = rid("msg")
    entry.currentAssistant = id
    const info: Json = {
      id,
      sessionID,
      role: "assistant",
      time: { created: now() },
      parentID: entry.lastUser ?? "",
      modelID: piMessage?.model ?? "pi",
      providerID: piMessage?.provider ?? "pi",
      mode: "build",
      agent: "pi",
      path: { cwd: opts.cwd, root: opts.cwd },
      cost: 0,
      tokens: { total: 0, input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    }
    entry.messages.set(id, { info, parts: entry.messages.get(id)?.parts ?? [] })
    entry.order.push(id)
    emit("message.updated", { sessionID, info })
    setPart(sessionID, entry, id, { id: `${id}_0_step`, sessionID, messageID: id, type: "step-start" })
    return info
  }

  function updateAssistant(sessionID: string, entry: SessionEntry, m: PiAssistantMessage, done: boolean) {
    const info = ensureAssistant(sessionID, entry, m)
    const messageID = info.id as string
    const u = m.usage
    if (u) {
      info.tokens = {
        total: u.totalTokens ?? u.input + u.output,
        input: u.input,
        output: u.output,
        reasoning: 0,
        cache: { read: u.cacheRead ?? 0, write: u.cacheWrite ?? 0 },
      }
      info.cost = u.cost?.total ?? 0
    }
    info.modelID = m.model ?? info.modelID
    info.providerID = m.provider ?? info.providerID
    const errText = (m as { errorMessage?: string }).errorMessage
    const stopReason = (m as { stopReason?: string }).stopReason
    const failed = done && (stopReason === "error" || Boolean(errText))
    if (done) {
      ;(info.time as Json).completed = now()
      info.finish = failed ? "error" : "stop"
    }
    if (failed) {
      const friendly = friendlyError(errText)
      info.error = { name: "UnknownError", data: { message: friendly } }
      emit("message.updated", { sessionID, info })
      emit("session.error", { sessionID, error: { name: "UnknownError", data: { message: friendly } } })
    } else {
      emit("message.updated", { sessionID, info })
    }

    const reasoning = thinkingOf(m)
    if (reasoning) {
      setPart(sessionID, entry, messageID, {
        id: `${messageID}_1_rsn`,
        sessionID,
        messageID,
        type: "reasoning",
        text: reasoning,
        time: { start: (info.time as { created: number }).created, ...(done ? { end: now() } : {}) },
      })
    }

    const text = textOf(m)
    if (text) {
      setPart(sessionID, entry, messageID, {
        id: `${messageID}_2_txt`,
        sessionID,
        messageID,
        type: "text",
        text,
        time: { start: (info.time as { created: number }).created, ...(done ? { end: now() } : {}) },
      })
    }

    // Tool calls live as `toolCall` content blocks on the assistant message;
    // create a running part now. The result arrives later as a separate
    // `toolResult` message (pi has no tool_execution_end), completed in mapEvent.
    for (const tc of toolCallsOf(m)) {
      const tracked = entry.tools.get(tc.id)
      if (tracked?.done) continue
      const input = mapToolInput(tc.name, (tc.arguments as Json) ?? {})
      const partID = tracked?.partID ?? `${messageID}_tool_${tc.id}`
      const start = tracked?.start ?? now()
      entry.tools.set(tc.id, { messageID, partID, tool: tc.name, input, start })
      setPart(sessionID, entry, messageID, {
        id: partID,
        sessionID,
        messageID,
        type: "tool",
        callID: tc.id,
        tool: tc.name,
        state: { status: "running", input, title: tc.name, time: { start } },
      })
    }
  }

  // pi delivers tool results as a separate `toolResult` message (no
  // tool_execution_end). Complete the running part we created from the toolCall
  // block, so the spinner stops and the output renders.
  function completeTool(sessionID: string, entry: SessionEntry, m: { toolCallId?: string; content?: Array<{ type?: string; text?: string }>; isError?: boolean }) {
    const callID = m.toolCallId
    if (!callID) return
    const tracked = entry.tools.get(callID)
    if (!tracked) return
    tracked.done = true
    const isError = Boolean(m.isError)
    const output = (m.content ?? [])
      .filter((c) => c.type === "text")
      .map((c) => c.text ?? "")
      .join("\n")
    setPart(sessionID, entry, tracked.messageID, {
      id: tracked.partID,
      sessionID,
      messageID: tracked.messageID,
      type: "tool",
      callID,
      tool: tracked.tool,
      state: {
        status: isError ? "error" : "completed",
        input: tracked.input,
        output,
        // bash/Shell renderer reads metadata.output; others read state.output.
        metadata: { output },
        title: tracked.tool,
        time: { start: tracked.start, end: now() },
        ...(isError ? { error: output } : {}),
      },
    })
  }

  function mapEvent(sessionID: string, entry: SessionEntry, ev: { type: string; [k: string]: unknown }) {
    const role = (ev.message as { role?: string } | undefined)?.role
    switch (ev.type) {
      case "message_start":
        if (role !== "assistant") break
        ensureAssistant(sessionID, entry, ev.message as PiAssistantMessage)
        break
      case "message_update":
        if (role !== "assistant") break
        updateAssistant(sessionID, entry, ev.message as PiAssistantMessage, false)
        break
      case "message_end":
        if (role === "toolResult") {
          completeTool(sessionID, entry, ev.message as { toolCallId?: string; content?: Array<{ type?: string; text?: string }>; isError?: boolean })
          break
        }
        if (role !== "assistant") break
        updateAssistant(sessionID, entry, ev.message as PiAssistantMessage, true)
        entry.currentAssistant = undefined
        break
      case "agent_end":
      case "done":
        emit("session.idle", { sessionID })
        break
      case "error":
        emit("session.error", { sessionID, error: { name: "UnknownError", data: { message: String(ev.error ?? "error") } } })
        emit("session.idle", { sessionID })
        break
    }
  }

  // ---- model picker: expose pi's models through opencode's /config/providers ----

  function piModelToOpencode(m: {
    id: string
    name?: string
    provider: string
    reasoning?: boolean
    input?: { image?: boolean; pdf?: boolean }
    cost?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }
    contextWindow?: number
    maxTokens?: number
  }): Json {
    return {
      id: m.id,
      providerID: m.provider,
      api: { id: m.id, url: "", npm: "@ai-sdk/anthropic" },
      name: m.name ?? m.id,
      family: m.provider,
      capabilities: {
        temperature: true,
        reasoning: Boolean(m.reasoning),
        attachment: Boolean(m.input?.image),
        toolcall: true,
        input: { text: true, audio: false, image: Boolean(m.input?.image), video: false, pdf: Boolean(m.input?.pdf) },
        output: { text: true, audio: false, image: false, video: false, pdf: false },
        interleaved: false,
      },
      cost: {
        input: m.cost?.input ?? 0,
        output: m.cost?.output ?? 0,
        cache: { read: m.cost?.cacheRead ?? 0, write: m.cost?.cacheWrite ?? 0 },
      },
      limit: { context: m.contextWindow ?? 200000, input: m.contextWindow ?? 200000, output: m.maxTokens ?? 8192 },
      status: "active",
      options: {},
      headers: {},
      release_date: "",
      variants: {},
    }
  }

  function piProviders(): { entries: Json[]; defaults: Record<string, string> } {
    const byProvider = new Map<string, Json>()
    const defaults: Record<string, string> = {}
    for (const model of modelRegistry.getAvailable()) {
      const provider = model.provider
      let entry = byProvider.get(provider)
      if (!entry) {
        entry = {
          id: provider,
          name: provider === "anthropic" ? "Anthropic (pi)" : `${provider} (pi)`,
          source: "custom",
          env: [],
          options: {},
          models: {} as Json,
        }
        byProvider.set(provider, entry)
      }
      ;(entry.models as Json)[model.id] = piModelToOpencode(model)
      if (!defaults[provider] || /opus-4-5$/.test(model.id)) defaults[provider] = model.id
    }
    return { entries: [...byProvider.values()], defaults }
  }

  async function augmentProviders(proxied: Response): Promise<Response> {
    let data: { providers?: Json[]; default?: Record<string, string> }
    try {
      data = (await proxied.json()) as typeof data
    } catch {
      return proxied
    }
    const { entries, defaults } = piProviders()
    const existing = new Set((data.providers ?? []).map((p) => (p as { id?: string }).id))
    const merged = [...(data.providers ?? []), ...entries.filter((e) => !existing.has((e as { id: string }).id))]
    return new Response(JSON.stringify({ providers: merged, default: { ...defaults, ...(data.default ?? {}) } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    })
  }

  // ---- opencode server API surface ----

  async function handle(req: Request, url: URL): Promise<Response | undefined> {
    const p = url.pathname
    const json = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } })

    if (p === "/global/event" || p === "/event") {
      const stream = new ReadableStream({
        start(controller) {
          const enc = new TextEncoder()
          const send = (event: Json) => {
            try {
              controller.enqueue(enc.encode(`data: ${JSON.stringify(event)}\n\n`))
            } catch {
              sseClients.delete(send)
            }
          }
          sseClients.add(send)
          req.signal.addEventListener("abort", () => {
            sseClients.delete(send)
            try {
              controller.close()
            } catch {}
          })
        },
      })
      return new Response(stream, {
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" },
      })
    }

    if (p === "/session/status") return json({})
    if (p === "/session" && req.method === "GET") return json([...sessions.values()].map((s) => s.info))
    if (p === "/session" && req.method === "POST") {
      const sessionID = rid("ses")
      const entry = ensureSession(sessionID)
      emit("session.updated", { sessionID, info: entry.info })
      return json(entry.info)
    }

    const m = p.match(/^\/session\/([^/]+)(?:\/(message|prompt_async|prompt|abort|todo|diff|children))?$/)
    if (m) {
      const sessionID = m[1]
      const sub = m[2]
      const entry = ensureSession(sessionID)
      if (!sub && req.method === "GET") return json(entry.info)
      if (sub === "todo") return json([])
      if (sub === "diff") return json([])
      if (sub === "children") return json([])
      if (sub === "message" && req.method === "GET") {
        return json(entry.order.map((id) => entry.messages.get(id)).filter(Boolean))
      }
      if ((sub === "message" || sub === "prompt_async" || sub === "prompt") && req.method === "POST") {
        const body = (await req.json().catch(() => ({}))) as Json
        const text = extractText(body)
        const picked = body.model as { providerID?: string; modelID?: string } | undefined
        // Only honour the picked model if pi actually has it; otherwise fall
        // back to pi's configured default (opencode's own default provider/model
        // — e.g. plain "openai" — is not a pi provider and would fail).
        const model =
          picked?.providerID && picked?.modelID && modelRegistry.find(picked.providerID, picked.modelID)
            ? { providerID: picked.providerID, modelID: picked.modelID }
            : undefined

        if (!entry.proc) {
          spawnRpc(sessionID, entry, model)
        } else if (model && entry.spawnedModel !== `${model.providerID}/${model.modelID}`) {
          entry.spawnedModel = `${model.providerID}/${model.modelID}`
          // Wait for pi to ack the switch before prompting — otherwise the prompt
          // races ahead and runs on the previous model (wrong context window).
          await sendAndWait(entry, { type: "set_model", provider: model.providerID, modelId: model.modelID }, "set_model")
        }

        const level = variantToThinking(body.variant as string | undefined) ?? DEFAULT_THINKING
        send(entry, { type: "set_thinking_level", level })

        const userID = rid("msg")
        entry.lastUser = userID
        const info: Json = {
          id: userID,
          sessionID,
          role: "user",
          time: { created: now() },
          agent: "pi",
          model: { providerID: picked?.providerID ?? "pi", modelID: picked?.modelID ?? "pi" },
        }
        const parts: Json[] = [{ id: `${userID}_0_txt`, sessionID, messageID: userID, type: "text", text }]
        entry.messages.set(userID, { info, parts })
        entry.order.push(userID)
        emit("message.updated", { sessionID, info })
        emit("message.part.updated", { sessionID, part: parts[0], time: now() })

        send(entry, { type: "prompt", message: text, ...(entry.streaming ? { streamingBehavior: "followUp" } : {}) })
        return json({ info, parts })
      }
      if (sub === "abort" && req.method === "POST") {
        send(entry, { type: "abort" })
        return json(true)
      }
    }

    return undefined
  }

  return { handle, augmentProviders }
}

function friendlyError(raw: string | undefined): string {
  if (!raw) return "model error"
  const start = raw.indexOf("{")
  if (start >= 0) {
    try {
      const obj = JSON.parse(raw.slice(start)) as { error?: { message?: string }; message?: string }
      const msg = obj.error?.message ?? obj.message
      if (typeof msg === "string" && msg) return msg
    } catch {}
  }
  return raw.slice(0, 300)
}

function extractText(body: Record<string, unknown>): string {
  if (typeof body.text === "string") return body.text
  const parts = body.parts as Array<{ type?: string; text?: string }> | undefined
  if (Array.isArray(parts)) return parts.filter((x) => x?.type === "text").map((x) => x.text ?? "").join("\n")
  return ""
}
