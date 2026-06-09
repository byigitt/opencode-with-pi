# picode bridge — opencode's real UI, pi (RPC) as the brain ✅

opencode's *real codebase* as the UI, with **pi driving the agent over its RPC
runtime** behind it. No skinning, no design limits — it *is* opencode.

## Run it

The engine (an opencode checkout + the bridge) lives at `~/.picode/opencode`.

```sh
./picode ~/path/to/your/project
```

Starts a real opencode server (metadata), the picode bridge, and opencode's
real TUI pointed at the bridge. Type a prompt — pi runs the turn and the
response (text, reasoning, tool calls) renders and persists in the real
opencode UI.

## How it works

```
opencode TUI ──HTTP/SSE──▶ picode bridge ──▶ real opencode server   (metadata only)
                                 │
                                 └──spawn──▶ pi --mode rpc           (the brain)
```

- **Metadata** (`/config`, `/provider`, `/agent`, `/command`, `/path`) is
  proxied to a real opencode server, so shapes are always correct.
  is owned by `pi-conversation.ts`. Each opencode session spawns a
  `pi --mode rpc --no-session [--provider X --model Y]` subprocess **(the same
  global `pi` you run by hand — see "out of extra usage" below)**. We write JSONL
  commands to its stdin (`prompt`, `set_model`, `set_thinking_level`, `abort`)
  and read JSONL events from stdout. pi's AgentEvents
  (`message_start/update/end`, `tool_execution_*`, `agent_end`) are translated
  into opencode message/part/GlobalEvents (text, reasoning, tool parts), wrapped
  as `{ workspace, payload }` on the SSE stream. Extensions stay enabled;
  blocking extension UI dialogs are auto-dismissed so a turn never hangs.
- opencode's TUI is unchanged except one spot (`tui-transport.patch`): when
  `PICODE_BRIDGE_URL` is set it points at the bridge.

## Why RPC (not the in-process SDK)

The bare in-process `createAgentSession` SDK was used first, but it returned
empty/`out of extra usage` for Claude. Driving pi's **full CLI runtime via RPC**
is the path that works (proper auth/token handling, model resolution, the same
runtime pi/OMP use).

## Verified

- ✅ **Anthropic Claude Opus 4.8 works in the live TUI** — a real answer renders
  and **persists**, footer shows `Claude Opus 4.8 Anthropic (pi)`, no "out of
  extra usage". This was the bug; it's fixed.
- ✅ **Claude via the bridge API**: anthropic `claude-opus-4-8` returns text;
  `github-copilot/claude-haiku-4.5` and `openai-codex/gpt-5.5` work too.
- ✅ **Tool calls render with details and complete**: `→ Read README.md`, `⚙ ls`,
  bash output, etc. — no more tools stuck spinning on "Reading file…".
- ✅ **Model picker** shows pi's models (anthropic Opus/Sonnet, github-copilot,
  openai-codex) — injected into `/config/providers`.
- ✅ **Errors surface**: a failing model shows its real reason in the UI instead
  of an empty turn.
- ✅ **Reasoning is visible**: `thinking` content maps to opencode `reasoning`
  parts and shows expanded by default (picode sets thinking mode to `show`).
- ✅ Robust default: if opencode sends a model pi doesn't have (e.g. its own
  `openai/...`), the bridge falls back to pi's configured default.

## The "out of extra usage" bug (root cause + fix)

Picking **anthropic** Claude used to fail instantly with *"You're out of extra
usage. Add more at claude.ai/settings/usage…"* even though running `pi` by hand
worked fine. Two independent causes, both fixed:

1. **The bridge spawned the wrong `pi`.** `bun run --cwd packages/opencode`
   prepends `packages/opencode/node_modules/.bin` to `PATH`, so a bare `pi`
   resolved to an **engine-local** copy (installed by `bun add` for the model
   picker) instead of your **global** `pi`. The engine-local copy bills Claude
   Code OAuth as metered API usage → "out of extra usage". Fix: `picode.sh` pins
   `PICODE_PI_BIN` to the global `pi` (resolved in your shell before bun mangles
   `PATH`), and `piEnv()` strips `node_modules/.bin` from the spawned pi's `PATH`
   as a standalone safety net.
2. **`--no-extensions` mangled the system prompt.** It dropped the extension tool
   descriptions, shrinking pi's system prompt from 39 697 → 31 721 bytes. Claude
   Code OAuth subscription billing depends on the prompt matching what `pi` sends;
   the shorter prompt got billed as metered usage. Fix: extensions stay enabled
   so the prompt is **byte-identical** to `pi`'s own (verified), and blocking
   extension UI dialogs are auto-dismissed (`extension_ui_response`/`cancelled`)
   so a turn never hangs.

If you still see it after this, it's a genuine account-quota issue — top up at
`claude.ai/settings/usage`, or use `github-copilot/claude-haiku-4.5` / another
provider.

## Thoughts & tool rendering (what shows in the TUI)

pi's event model differs from what the bridge first assumed, which made thoughts
and tool calls look broken. Fixed in `pi-conversation.ts` + one TUI default:

- **Tools never completed → stuck "Reading file…" spinner.** pi has no
  `tool_execution_end`; it emits the call as a `toolCall` content block on the
  assistant message and the result as a separate `role:"toolResult"` message.
  The bridge now builds a running tool part from the `toolCall` block and
  completes it (with output) when the matching `toolResult` arrives.
- **Tool labels were generic / missing the file.** opencode's `read`/`write`/
  `edit` renderers key off `input.filePath`; pi emits `path`. The bridge remaps
  `path → filePath` so you get `→ Read README.md`. Output is written to both
  `state.output` and `state.metadata.output` (bash/Shell reads the latter).
- **Thoughts were collapsed to a bare "+ Thought: 1.7s".** opencode's default
  thinking mode is `hide`; `thinking-default.patch` flips picode's default to
  `show` so reasoning renders expanded (it's only persisted if you toggle it,
  so the default reaches you). The thinking text was always present — the SDK
  delivers it on the final `message_end`, not the first streaming delta.

## Files

| File | Role |
|---|---|
| `pi-conversation.ts` | spawns `pi --mode rpc`, JSONL I/O, event→opencode mapping, model picker, error surfacing |
| `bridge.ts` | HTTP server: proxy metadata, route conversation + `/config/providers` to pi |
| `bridge-main.ts` | standalone bridge entry |
| `picode.sh` | orchestrates opencode server + bridge + real TUI; pins `PICODE_PI_BIN` to the global `pi` |
| `tui-transport.patch` | the 1-spot opencode TUI change to honor `PICODE_BRIDGE_URL` |
| `thinking-default.patch` | flips opencode's default thinking mode to `show` so reasoning is visible |

## Env knobs

| Var | Purpose |
|---|---|
| `PICODE_THINKING` | default thinking level (default `medium`) |
| `PICODE_PI_BIN` | path to the `pi` binary. `picode.sh` auto-pins it to your global `pi`; the bridge also strips `node_modules/.bin` from the spawned pi's PATH so a bare `pi` never resolves to the engine-local copy |
| `PI_CODING_AGENT_DIR` | pi agent dir for models/auth (default `~/.pi/agent`) |

## Reproduce the engine from scratch

```sh
git clone https://github.com/sst/opencode ~/.picode/opencode && cd ~/.picode/opencode
bun install
bun add --cwd packages/opencode @earendil-works/pi-coding-agent
mkdir -p packages/opencode/src/picode
cp <project>/bridge/{bridge,bridge-main,pi-conversation}.ts packages/opencode/src/picode/
cp <project>/bridge/picode.sh .
git apply <project>/bridge/tui-transport.patch
git apply <project>/bridge/thinking-default.patch
rm -f .opencode/tui.json   # corrupt in the clone; avoids a startup ZlibError
```
