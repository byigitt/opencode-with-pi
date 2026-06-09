/**
 * picode status bar — opencode's minimal bottom bar.
 *
 * Left: the working directory (~-shortened), muted. Right: live token usage,
 * cost, git branch, and the active model. Token + model data come from ctx;
 * the git branch comes from the FooterDataProvider, which is not otherwise
 * reachable from an extension.
 */

import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { TUI } from "@earendil-works/pi-tui";

// Minimal view of the FooterDataProvider members this footer reads.
interface FooterData {
	getGitBranch(): string | null;
	onBranchChange(callback: () => void): () => void;
}

export function createFooter(ctx: ExtensionContext) {
	const home = process.env.HOME ?? "";
	const cwd = process.cwd();
	const dir = home && cwd.startsWith(home) ? `~${cwd.slice(home.length)}` : cwd;

	return (tui: TUI, theme: Theme, footerData: FooterData) => {
		const unsubscribe = footerData.onBranchChange(() => tui.requestRender());

		return {
			dispose: unsubscribe,
			invalidate() {},
			render(width: number): string[] {
				let input = 0;
				let output = 0;
				let cost = 0;
				for (const entry of ctx.sessionManager.getBranch()) {
					if (entry.type === "message" && entry.message.role === "assistant") {
						const usage = (entry.message as AssistantMessage).usage;
						input += usage.input;
						output += usage.output;
						cost += usage.cost.total;
					}
				}

				const fmt = (n: number) => (n < 1000 ? `${n}` : `${(n / 1000).toFixed(1)}k`);
				const branch = footerData.getGitBranch();
				const model = ctx.model?.id ?? "no model";

				const left = theme.fg("muted", dir);

				const segments: string[] = [];
				if (input || output) segments.push(theme.fg("dim", `\u2191${fmt(input)} \u2193${fmt(output)}`));
				if (cost > 0) segments.push(theme.fg("dim", `$${cost.toFixed(2)}`));
				if (branch) segments.push(theme.fg("muted", `(${branch})`));
				segments.push(theme.fg("text", model));
				const right = segments.join("  ");

				const gap = Math.max(1, width - visibleWidth(left) - visibleWidth(right));
				return [truncateToWidth(left + " ".repeat(gap) + right, width)];
			},
		};
	};
}
