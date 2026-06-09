/**
 * Deterministic render tests for picode's view code (logo, header, footer) and
 * the opencode-style tool renderers. Uses a fake Theme that emits real ANSI so
 * pi-tui's visibleWidth/truncateToWidth behave as in production, plus fake
 * ctx/result test doubles. No pi runtime UI or model calls involved.
 */

import { describe, expect, test } from "bun:test";
import type { ExtensionAPI, ExtensionContext, Theme, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { visibleWidth } from "@earendil-works/pi-tui";
import { renderLogo } from "../src/logo.ts";
import { picodeHeader } from "../src/header.ts";
import { createFooter } from "../src/footer.ts";
import { registerToolRenderers } from "../src/tools.ts";

// token -> SGR code, so assertions can check which colour painted what while
// visibleWidth still strips them.
const CODE: Record<string, string> = {
	accent: "38;5;215",
	dim: "38;5;240",
	muted: "38;5;244",
	text: "38;5;255",
	error: "38;5;196",
	success: "38;5;46",
	warning: "38;5;226",
};
const sgr = (code: string, text: string) => `\u001b[${code}m${text}\u001b[0m`;
const fakeTheme = {
	fg: (color: string, text: string) => sgr(CODE[color] ?? "39", text),
	bg: (_color: string, text: string) => sgr("49", text),
	bold: (text: string) => sgr("1", text),
	italic: (text: string) => text,
	underline: (text: string) => text,
	inverse: (text: string) => sgr("7", text),
	strikethrough: (text: string) => text,
} as unknown as Theme;

const fakeTui = { requestRender: () => {} } as unknown as TUI;

describe("renderLogo", () => {
	test("renders the 4-row opencode-style wordmark, two-tone (pi muted, code bright)", () => {
		const lines = renderLogo(fakeTheme, 100);
		expect(lines).toHaveLength(4);
		for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(100);
		const joined = lines.join("\n");
		expect(joined).toContain(CODE.muted); // "pi" half
		expect(joined).toContain(CODE.text); // "code" half
	});

	test("keeps the full wordmark down to its natural width, then falls back to text", () => {
		expect(renderLogo(fakeTheme, 30)).toHaveLength(4);
		const tiny = renderLogo(fakeTheme, 10);
		expect(tiny).toHaveLength(1);
		expect(visibleWidth(tiny[0])).toBe(6); // "picode"
	});
});

describe("picodeHeader", () => {
	test("stacks blank + 4 logo rows + blank + tagline + blank", () => {
		const lines = picodeHeader(fakeTui, fakeTheme).render(100);
		expect(lines).toHaveLength(8);
		expect(lines[0]).toBe("");
		expect(lines.at(-1)).toBe("");
		expect(lines[6]).toContain("opencode looks");
		expect(lines[6]).toContain("speed");
	});
});

describe("createFooter", () => {
	const assistantEntry = {
		type: "message",
		message: { role: "assistant", usage: { input: 1234, output: 5678, cost: { total: 0.0123 } } },
	};
	const fakeCtx = {
		mode: "tui",
		model: { id: "claude-sonnet-4-5" },
		sessionManager: { getBranch: () => [assistantEntry] },
	} as unknown as ExtensionContext;
	const footerData = { getGitBranch: () => "main", onBranchChange: () => () => {} };

	test("renders one status line within width, with badge/tokens/branch/model", () => {
		const component = createFooter(fakeCtx)(fakeTui, fakeTheme, footerData);
		const lines = component.render(120);
		expect(lines).toHaveLength(1);
		expect(visibleWidth(lines[0])).toBeLessThanOrEqual(120);
		expect(lines[0]).toContain("opencode-with-pi"); // cwd on the left
		expect(lines[0]).toContain("claude-sonnet-4-5");
		expect(lines[0]).toContain("1.2k");
		expect(lines[0]).toContain("5.7k");
		expect(lines[0]).toContain("$0.01");
		expect(lines[0]).toContain("(main)");
	});
});

describe("opencode-style tool renderers", () => {
	const tools: Record<string, ToolDefinition> = {};
	const fakePi = {
		registerTool: (def: ToolDefinition) => {
			tools[def.name] = def;
		},
	} as unknown as ExtensionAPI;
	registerToolRenderers(fakePi);

	const ctx = { cwd: "/work", isError: false, isPartial: false, expanded: false } as unknown as Parameters<
		NonNullable<ToolDefinition["renderCall"]>
	>[2];
	const call = (name: string, args: unknown) =>
		tools[name].renderCall!(args, fakeTheme, ctx).render(200).join("\n");
	const result = (name: string, content: string, details?: unknown) =>
		tools[name]
			.renderResult!({ content: [{ type: "text", text: content }], details } as never, { expanded: false, isPartial: false } as never, fakeTheme, ctx)
			.render(200)
			.join("\n");

	test("registers all built-in tools", () => {
		expect(Object.keys(tools).sort()).toEqual(["bash", "edit", "find", "grep", "ls", "read", "write"]);
	});

	test("read: '→ Read <relpath>' + line count", () => {
		const line = call("read", { path: "/work/src/app.ts" });
		expect(line).toContain("\u2192"); // →
		expect(line).toContain("Read");
		expect(line).toContain("src/app.ts");
		expect(line).not.toContain("/work/"); // relativised
		expect(result("read", "a\nb\nc")).toContain("3 lines");
	});

	test("bash: '$ <cmd>' + dim output, exit code detected", () => {
		expect(call("bash", { command: "ls -la" })).toContain("ls -la");
		expect(call("bash", { command: "ls" })).toContain("$");
		expect(result("bash", "file1\nfile2")).toContain("file1");
		expect(result("bash", "boom\nexit code: 2")).toContain(CODE.dim); // output shown
	});

	test("edit: '← Edit <path>' + +adds/-removes", () => {
		expect(call("edit", { path: "/work/x.ts" })).toContain("Edit");
		const r = result("edit", "ok", { diff: "+added line\n-removed line\n unchanged" });
		expect(r).toContain("+1");
		expect(r).toContain("-1");
	});

	test("write: '← Write <path> (N lines)'", () => {
		const line = call("write", { path: "/work/n.ts", content: "a\nb\nc" });
		expect(line).toContain("Write");
		expect(line).toContain("n.ts");
		expect(line).toContain("3 lines");
	});

	test("grep: '✱ Grep \"pattern\" in <path>' + match count", () => {
		const line = call("grep", { pattern: "TODO", path: "/work/src" });
		expect(line).toContain("\u2731"); // ✱
		expect(line).toContain("Grep");
		expect(line).toContain('"TODO"');
		expect(line).toContain("in src");
		expect(result("grep", "m1\nm2")).toContain("2 matches");
	});

	test("ls/find report entries/files", () => {
		expect(call("ls", { path: "/work/src" })).toContain("List");
		expect(result("ls", "a\nb\nc\nd")).toContain("4 entries");
		expect(call("find", { pattern: "*.ts" })).toContain("Find");
		expect(result("find", "one.ts")).toContain("1 file");
	});
});
