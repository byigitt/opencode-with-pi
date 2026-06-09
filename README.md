# picode

> **Two implementations live here.**
> 1. **`bridge/` — the real deal (✅ working):** opencode's *actual codebase* as
>    the UI, with **pi as the agent brain** behind it (no design limits — it *is*
>    opencode). Run: `./picode ~/your/project`. See [`bridge/README.md`](bridge/README.md).
> 2. **The skin (below):** pi's engine wearing an opencode-style theme/logo/tool
>    rendering. Fully self-contained, no opencode checkout needed: `bin/picode`.

---

**opencode looks, pi speed.** _(the skin)_

A coding agent that wears [opencode](https://opencode.ai)'s look but runs on the
[pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) engine
underneath. You get pi's speed, tools, sessions, and auth — including **Claude
Code OAuth** — with opencode's wordmark splash, warm palette, minimal status
bar, and flat `→ Read path` tool lines.

```
     █              ▄
█▀▀█   █▀▀▀ █▀▀█ █▀▀█ █▀▀█
█  █ █ █    █  █ █  █ █▀▀▀
█▀▀▀ ▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀
       opencode looks · pi speed
```

## How it works

picode is **not a fork**. It is a skin + a launcher on top of pi:

- **`bin/picode`** runs real `pi` inside its own clean config dir
  (`~/.picode/agent`) so it looks like opencode instead of inheriting your
  personal pi setup (startup banner, status islands, companions, custom themes).
  It seeds a minimal `settings.json` (`quietStartup`, `theme: picode`, Claude
  default) and **shares your pi auth** by symlinking `~/.pi/agent/auth.json`, so
  your Claude Code login just works. It defaults to Claude unless you pass a
  model.
- **`themes/picode.json`** (+ a light variant) is opencode's exact default
  palette mapped onto pi's colour tokens — signature primary `#fab283` on
  `#0a0a0a`.
- **`src/index.ts`** is the skin extension. On startup it applies the theme,
  installs the picode splash header (opencode's half-block wordmark, two-tone),
  an opencode-style minimal footer, and replaces the built-in tool rendering with
  opencode's flat compact style:

  ```
  → Read package.json
    ↳ 35 lines
  $ bun test
    …
  ← Edit src/app.ts
    ↳ +12 -3
  ✱ Grep "TODO" in src
    ↳ 4 matches
  ```

Because pi is the engine, everything pi can do still works: its tools, sessions,
model switching (`ctrl+p`), MCP, and providers. Tool **behaviour** is untouched —
only the rendering changes.

## Requirements

- [`pi`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) on your
  `PATH` (`npm i -g @earendil-works/pi-coding-agent`).
- For the default model: a logged-in `anthropic` provider in pi (Claude Code /
  Claude Pro/Max OAuth, or `ANTHROPIC_API_KEY`). Run `pi` once and authenticate;
  picode reuses that login.

## Usage

```bash
./bin/picode                       # interactive, Claude by default
./bin/picode "refactor this file"  # with an initial prompt
picode -c                          # continue last session
picode --model claude-sonnet-4-6   # pick a model (skips the Claude default)
picode --print "list the TODOs"    # non-interactive
```

Put it on your `PATH` (pick one):

```bash
ln -s "$PWD/bin/picode" ~/.local/bin/picode   # any dir on your PATH, e.g. next to `pi`
npm link                                       # from this directory
```

### Defaults & overrides

When you don't pass `--model` / `--provider` / `--models`, picode uses
`anthropic` + `claude-sonnet-4-5`. Override via env:

| Variable | Default | Purpose |
|---|---|---|
| `PICODE_PROVIDER` | `anthropic` | provider for the default model |
| `PICODE_MODEL` | `claude-sonnet-4-5` | default model id |
| `PICODE_NO_DEFAULT_MODEL` | _(unset)_ | set to `1` to never inject a default |
| `PICODE_CODING_AGENT_DIR` | `~/.picode/agent` | picode's isolated config dir |
| `PICODE_SHARE_PI` | _(unset)_ | set to `1` to use your full `~/.pi` setup instead (keeps your skills/extensions — but then it looks like pi, and `--no-extensions` is forced to avoid a broken extension crashing startup) |

## In-session command

| Command | Effect |
|---|---|
| `/picode` or `/picode dark` | (re)apply the dark picode skin |
| `/picode light` | switch to the light picode skin |
| `/picode off` | restore pi's built-in header/footer |

## Faithful to opencode, by design

The look is ported directly from opencode's source (`@opencode-ai/tui`):

- **Wordmark** — opencode's half-block logo art. "code" is opencode's verbatim
  glyphs; "pi" is built in the same grid. Rendered two-tone (dim "pi", bright
  "code") like opencode's gray "open" / white "code".
- **Palette** — opencode's default `opencode.json` theme, token-for-token.
- **Tool lines** — opencode's `<icon> <Verb> <detail>` flat layout with a `↳`
  result note (icons: `→` read, `$` bash, `←` edit/write, `✱` grep/find,
  `≡` ls), achieved with pi's `renderShell: "self"`.
- **Footer** — opencode's minimal bottom bar: cwd on the left; tokens, cost, git
  branch, and model on the right.

### Not replicated

pi has no right-hand sidebar or input-box accent rail, so opencode's Context /
MCP / LSP sidebar is folded into the footer instead.

## Development

```bash
bun test     # deterministic render tests for logo / header / footer / tool renderers
```

The wordmark art lives in `src/logo-data.ts`; tool rendering in `src/tools.ts`.

## Troubleshooting

- **`command not found: picode`** — it isn't on your `PATH` yet. Run
  `./bin/picode`, or symlink it (see Usage).
- **Startup aborts with "Failed to load extension …"** — that's one of *your*
  pi extensions, and it only happens under `PICODE_SHARE_PI=1`. Default picode
  is isolated and unaffected.
- **Colours look washed out** — picode uses 24-bit colour; ensure your terminal
  reports truecolor (`echo $COLORTERM` → `truecolor`).

## Credits

- Look, palette & wordmark: [opencode](https://opencode.ai) by Anomaly (formerly SST).
- Engine: [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) by Earendil Works.

picode bundles neither; it themes and extends pi to resemble opencode.
