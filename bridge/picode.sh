#!/bin/sh
# picode — opencode's real UI, pi as the brain.
#
# Orchestrates three pieces:
#   1. a real opencode server (metadata backend: config/providers/agents/...)
#   2. the picode bridge (proxies metadata; pi's AgentSession drives the
#      conversation: sessions/messages/parts/events)
#   3. opencode's real TUI, pointed at the bridge via PICODE_BRIDGE_URL
#
# Usage:  ./picode.sh [project-dir]
set -eu

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
OCP="${PICODE_OC_PORT:-4319}"
BP="${PICODE_BRIDGE_PORT:-4320}"
PROJ="${1:-$PWD}"
export PICODE_CWD="$PROJ"

# Pin the *real* pi the user runs. `bun run --cwd packages/opencode` prepends
# packages/opencode/node_modules/.bin to PATH, which shadows `pi` with an
# engine-local copy. That copy bills Claude Code OAuth as metered API usage
# ("you're out of extra usage") instead of the subscription. Resolve `pi` here,
# in the user's own shell PATH (before bun mangles it), and pass it explicitly.
if [ -z "${PICODE_PI_BIN:-}" ]; then
	PICODE_PI_BIN="$(command -v pi 2>/dev/null || true)"
	[ -n "$PICODE_PI_BIN" ] && export PICODE_PI_BIN
fi
RUN="bun run --cwd packages/opencode --conditions=browser"

# 1. real opencode server (metadata)
$RUN src/index.ts serve --port "$OCP" --hostname 127.0.0.1 >/tmp/picode-serve.log 2>&1 &
SERVE=$!
for _ in $(seq 1 60); do
	curl -sf "http://127.0.0.1:$OCP/global/health" >/dev/null 2>&1 && break
	sleep 0.5
done

# 2. picode bridge (pi brain)
PICODE_BRIDGE_PORT="$BP" PICODE_OC_PORT="$OCP" $RUN src/picode/bridge-main.ts >/tmp/picode-bridge.log 2>&1 &
BRIDGE=$!
sleep 1.5

cleanup() { kill "$BRIDGE" "$SERVE" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

# 3. real opencode TUI -> bridge
PICODE_BRIDGE_URL="http://127.0.0.1:$BP" $RUN src/index.ts "$PROJ"
