/**
 * picode — opencode looks, pi speed.
 *
 * This extension is the "skin": on startup (TUI mode) it switches to the
 * picode theme (opencode's palette) and installs the picode splash header and
 * opencode-style status footer. The pi engine underneath is untouched, so you
 * keep pi's speed, tools, and auth (including Claude Code OAuth).
 *
 * The launcher loads this together with the bundled themes. You can also wire
 * it up manually:  pi -e ./src/index.ts --theme ./themes
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createFooter } from "./footer.ts";
import { picodeHeader } from "./header.ts";
import { registerToolRenderers } from "./tools.ts";

const THEME_DARK = "picode";
const THEME_LIGHT = "picode-light";

export default function (pi: ExtensionAPI) {
	// Compact opencode-style tool rendering. Registered at load (not per session)
	// so it applies to every tool call. Behaviour of the tools is unchanged.
	registerToolRenderers(pi);

	// Theme + header + footer are set as a unit so the look stays coherent
	// whether applied at startup or re-applied via the /picode command.
	const applySkin = (ctx: ExtensionContext, themeName: string) => {
		const result = ctx.ui.setTheme(themeName);
		ctx.ui.setHeader(picodeHeader);
		ctx.ui.setFooter(createFooter(ctx));
		ctx.ui.setTitle("picode");
		return result;
	};

	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		applySkin(ctx, THEME_DARK);
	});

	pi.registerCommand("picode", {
		description: "Apply the picode skin. Usage: /picode [dark|light|off]",
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("picode skin is only available in the TUI", "warning");
				return;
			}

			const arg = args.trim().toLowerCase();
			if (arg === "off") {
				ctx.ui.setHeader(undefined);
				ctx.ui.setFooter(undefined);
				ctx.ui.notify("picode skin disabled — built-in header/footer restored", "info");
				return;
			}

			const themeName = arg === "light" ? THEME_LIGHT : THEME_DARK;
			const result = applySkin(ctx, themeName);
			if (!result.success) {
				ctx.ui.notify(
					`picode: could not load theme "${themeName}" (${result.error ?? "not found"}). ` +
						"Pass --theme ./themes when launching pi.",
					"warning",
				);
				return;
			}
			ctx.ui.notify(`picode skin applied (${themeName})`, "info");
		},
	});
}
