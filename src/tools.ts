/**
 * opencode-style tool rendering for picode.
 *
 * opencode renders tool calls as flat, left-aligned lines — "<icon> <Verb>
 * <detail>" in muted gray with the verb a touch brighter, and a small "↳"
 * result note below. pi normally wraps tools in a coloured box; `renderShell:
 * "self"` opts out so we can reproduce opencode's flat look.
 *
 * Each built-in tool is re-registered with the same name (which replaces it),
 * delegating execution to the original implementation and only swapping the
 * call/result rendering. Behaviour is unchanged.
 */

import type { EditToolDetails, ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import {
	createBashTool,
	createEditTool,
	createFindTool,
	createGrepTool,
	createLsTool,
	createReadTool,
	createWriteTool,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { isAbsolute, relative } from "node:path";

// opencode tool glyphs (packages/tui/.../session-v2.tsx).
const ICON_READ = "\u2192"; // →
const ICON_BASH = "$";
const ICON_WRITE = "\u2190"; // ←
const ICON_SEARCH = "\u2731"; // ✱  (glob / grep / find)
const ICON_LIST = "\u2261"; // ≡
const ARROW = "\u21b3"; // ↳

function shorten(cwd: string, p: string | undefined): string {
	if (!p) return "";
	if (!isAbsolute(p)) return p;
	const rel = relative(cwd, p);
	return rel && !rel.startsWith("..") ? rel : p;
}

// Flat opencode-style title: "<icon> <Verb> <detail>" — dim icon, bright verb,
// muted detail; the whole line turns red on error.
function callLine(theme: Theme, icon: string, verb: string, detail: string, isError: boolean): Text {
	if (isError) return new Text(theme.fg("error", `${icon} ${verb}${detail ? ` ${detail}` : ""}`), 0, 0);
	const head = `${theme.fg("dim", icon)} ${theme.fg("text", verb)}`;
	return new Text(detail ? `${head} ${theme.fg("muted", detail)}` : head, 0, 0);
}

// Small muted "↳ <label>" result note.
function note(theme: Theme, label: string, tone: "muted" | "success" | "error" = "muted"): Text {
	return new Text(`  ${theme.fg("dim", ARROW)} ${theme.fg(tone, label)}`, 0, 0);
}

function textContent(result: { content: ReadonlyArray<{ type: string; text?: string }> }): string {
	const first = result.content[0];
	return first && first.type === "text" ? (first.text ?? "") : "";
}

function countLines(text: string): number {
	const trimmed = text.replace(/\s+$/, "");
	return trimmed ? trimmed.split("\n").length : 0;
}

export function registerToolRenderers(pi: ExtensionAPI): void {
	const cwd = process.cwd();

	// read → "→ Read path"
	const read = createReadTool(cwd);
	pi.registerTool({
		name: "read",
		label: "read",
		description: read.description,
		parameters: read.parameters,
		renderShell: "self",
		execute: (id, params, signal, onUpdate) => read.execute(id, params, signal, onUpdate),
		renderCall: (args, theme, ctx) => {
			let detail = shorten(ctx.cwd, args.path);
			if (args.offset || args.limit) {
				const span = [args.offset ? `from ${args.offset}` : "", args.limit ? `${args.limit} lines` : ""]
					.filter(Boolean)
					.join(", ");
				detail += ` (${span})`;
			}
			return callLine(theme, ICON_READ, "Read", detail, ctx.isError);
		},
		renderResult: (result, { isPartial }, theme) => {
			if (isPartial) return note(theme, "reading\u2026");
			const content = result.content[0];
			if (content?.type === "image") return note(theme, "image", "success");
			const n = countLines(textContent(result));
			return note(theme, `${n} ${n === 1 ? "line" : "lines"}`);
		},
	});

	// bash → "$ command" + dim output
	const bash = createBashTool(cwd);
	pi.registerTool({
		name: "bash",
		label: "bash",
		description: bash.description,
		parameters: bash.parameters,
		renderShell: "self",
		execute: (id, params, signal, onUpdate) => bash.execute(id, params, signal, onUpdate),
		renderCall: (args, theme, ctx) => {
			const cmd = args.command.length > 90 ? `${args.command.slice(0, 87)}\u2026` : args.command;
			return callLine(theme, ICON_BASH, cmd, "", ctx.isError);
		},
		renderResult: (result, { expanded, isPartial }, theme) => {
			if (isPartial) return note(theme, "running\u2026");
			const out = textContent(result).replace(/\s+$/, "");
			const exitMatch = out.match(/exit code: (\d+)/);
			const exit = exitMatch ? Number(exitMatch[1]) : 0;
			if (!out) return note(theme, exit ? `exit ${exit}` : "done", exit ? "error" : "muted");
			const lines = out.split("\n");
			const cap = expanded ? 200 : 10;
			const shown = lines.slice(0, cap).map((l) => `  ${theme.fg("dim", l)}`);
			if (lines.length > cap) shown.push(`  ${theme.fg("muted", `\u2026 ${lines.length - cap} more lines`)}`);
			return new Text(shown.join("\n"), 0, 0);
		},
	});

	// edit → "← Edit path" + "+A -R"
	const edit = createEditTool(cwd);
	pi.registerTool({
		name: "edit",
		label: "edit",
		description: edit.description,
		parameters: edit.parameters,
		renderShell: "self",
		execute: (id, params, signal, onUpdate) => edit.execute(id, params, signal, onUpdate),
		renderCall: (args, theme, ctx) => callLine(theme, ICON_WRITE, "Edit", shorten(ctx.cwd, args.path), ctx.isError),
		renderResult: (result, { isPartial }, theme) => {
			if (isPartial) return note(theme, "editing\u2026");
			const details = result.details as EditToolDetails | undefined;
			const text = textContent(result);
			if (text.startsWith("Error")) return note(theme, text.split("\n")[0], "error");
			if (!details?.diff) return note(theme, "applied", "success");
			let added = 0;
			let removed = 0;
			for (const line of details.diff.split("\n")) {
				if (line.startsWith("+") && !line.startsWith("+++")) added++;
				else if (line.startsWith("-") && !line.startsWith("---")) removed++;
			}
			return new Text(
				`  ${theme.fg("dim", ARROW)} ${theme.fg("success", `+${added}`)} ${theme.fg("error", `-${removed}`)}`,
				0,
				0,
			);
		},
	});

	// write → "← Write path"
	const write = createWriteTool(cwd);
	pi.registerTool({
		name: "write",
		label: "write",
		description: write.description,
		parameters: write.parameters,
		renderShell: "self",
		execute: (id, params, signal, onUpdate) => write.execute(id, params, signal, onUpdate),
		renderCall: (args, theme, ctx) => {
			const n = countLines(args.content ?? "");
			const detail = `${shorten(ctx.cwd, args.path)}${n ? ` (${n} ${n === 1 ? "line" : "lines"})` : ""}`;
			return callLine(theme, ICON_WRITE, "Write", detail, ctx.isError);
		},
		renderResult: (result, { isPartial }, theme) => {
			if (isPartial) return note(theme, "writing\u2026");
			const text = textContent(result);
			if (text.startsWith("Error")) return note(theme, text.split("\n")[0], "error");
			return note(theme, "written", "success");
		},
	});

	// grep → '✱ Grep "pattern" in path' + "N matches"
	const grep = createGrepTool(cwd);
	pi.registerTool({
		name: "grep",
		label: "grep",
		description: grep.description,
		parameters: grep.parameters,
		renderShell: "self",
		execute: (id, params, signal, onUpdate) => grep.execute(id, params, signal, onUpdate),
		renderCall: (args, theme, ctx) => {
			const detail = `"${args.pattern}"${args.path ? ` in ${shorten(ctx.cwd, args.path)}` : ""}`;
			return callLine(theme, ICON_SEARCH, "Grep", detail, ctx.isError);
		},
		renderResult: (result, { isPartial }, theme) => {
			if (isPartial) return note(theme, "searching\u2026");
			const n = countLines(textContent(result));
			return note(theme, `${n} ${n === 1 ? "match" : "matches"}`);
		},
	});

	// find → '✱ Find "pattern" in path' + "N files"
	const find = createFindTool(cwd);
	pi.registerTool({
		name: "find",
		label: "find",
		description: find.description,
		parameters: find.parameters,
		renderShell: "self",
		execute: (id, params, signal, onUpdate) => find.execute(id, params, signal, onUpdate),
		renderCall: (args, theme, ctx) => {
			const detail = `"${args.pattern}"${args.path ? ` in ${shorten(ctx.cwd, args.path)}` : ""}`;
			return callLine(theme, ICON_SEARCH, "Find", detail, ctx.isError);
		},
		renderResult: (result, { isPartial }, theme) => {
			if (isPartial) return note(theme, "finding\u2026");
			const n = countLines(textContent(result));
			return note(theme, `${n} ${n === 1 ? "file" : "files"}`);
		},
	});

	// ls → "≡ List path" + "N entries"
	const ls = createLsTool(cwd);
	pi.registerTool({
		name: "ls",
		label: "ls",
		description: ls.description,
		parameters: ls.parameters,
		renderShell: "self",
		execute: (id, params, signal, onUpdate) => ls.execute(id, params, signal, onUpdate),
		renderCall: (args, theme, ctx) => callLine(theme, ICON_LIST, "List", shorten(ctx.cwd, args.path) || ".", ctx.isError),
		renderResult: (result, { isPartial }, theme) => {
			if (isPartial) return note(theme, "listing\u2026");
			const n = countLines(textContent(result));
			return note(theme, `${n} ${n === 1 ? "entry" : "entries"}`);
		},
	});
}
