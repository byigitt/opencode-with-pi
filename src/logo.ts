/**
 * picode wordmark renderer — opencode's half-block style, two-tone.
 *
 * "pi" is painted dim and "code" bright, mirroring opencode's gray "open" +
 * white "code" home wordmark. Mark glyphs from the source art are expanded:
 *   _ , ~  -> blank (letter interior / drop shadow)
 *   ^      -> ▀ in the letter's own colour
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import { LOGO_LEFT, LOGO_RIGHT } from "./logo-data.ts";

const LEFT_W = Math.max(...LOGO_LEFT.map((line) => line.length));
const RIGHT_W = Math.max(...LOGO_RIGHT.map((line) => line.length));
const FULL_W = LEFT_W + 1 + RIGHT_W;

// Expand the art's shadow/letter marks, then paint the whole half in one ink.
function paint(raw: string, theme: Theme, ink: "muted" | "text"): string {
	return theme.fg(ink, raw.replace(/[_~,]/g, " ").replace(/\^/g, "\u2580"));
}

/**
 * Render the picode wordmark, centred within `width`. Falls back to a plain
 * two-tone text mark when the full art does not fit.
 */
export function renderLogo(theme: Theme, width: number): string[] {
	if (width < FULL_W) {
		return [theme.bold(theme.fg("muted", "pi") + theme.fg("text", "code"))];
	}
	const pad = " ".repeat(Math.floor((width - FULL_W) / 2));
	const rows: string[] = [];
	for (let r = 0; r < LOGO_LEFT.length; r++) {
		rows.push(`${pad}${paint(LOGO_LEFT[r], theme, "muted")} ${paint(LOGO_RIGHT[r], theme, "text")}`);
	}
	return rows;
}
