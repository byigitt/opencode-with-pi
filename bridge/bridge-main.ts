/**
 * Standalone entry for the picode bridge (no opentui — safe to run as its own
 * process). Reads configuration from env and serves until killed.
 */

import { startBridge } from "./bridge"

const port = Number(process.env.PICODE_BRIDGE_PORT ?? 4320)
const target = process.env.PICODE_OC_SERVER ?? `http://127.0.0.1:${process.env.PICODE_OC_PORT ?? 4319}`
const cwd = process.env.PICODE_CWD ?? process.cwd()
const usePi = process.env.PICODE_NO_PI !== "1"

startBridge({ port, target, cwd, usePi })
console.log(`[picode-bridge] http://127.0.0.1:${port} -> ${target} (pi=${usePi}, cwd=${cwd})`)
