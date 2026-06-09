/**
 * picode splash header: the wordmark plus a one-line tagline, shown above the
 * chat at startup. Replaces pi's built-in logo/keybinding header.
 */

import type { Theme } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { renderLogo } from "./logo.ts";

const TAGLINE_RAW = "opencode looks \u00b7 pi speed";

export function picodeHeader(_tui: TUI, theme: Theme) {
	return {
		render(width: number): string[] {
			const logo = renderLogo(theme, width);
			const tagline =
				theme.fg("dim", "opencode looks \u00b7 ") +
				theme.bold(theme.fg("accent", "pi")) +
				theme.fg("dim", " speed");
			const pad = " ".repeat(Math.max(0, Math.floor((width - TAGLINE_RAW.length) / 2)));
			return ["", ...logo, "", pad + tagline, ""];
		},
		invalidate() {},
	};
}
