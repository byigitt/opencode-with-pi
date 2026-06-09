// picode wordmark in opencode's half-block style.
//
// Ported from opencode's TUI logo (packages/tui/src/logo.ts). The "code" half
// is opencode's verbatim glyph art; the "pi" half is built in the same 4-row
// half-block grid. Rendered two-tone: "pi" dim, "code" bright — mirroring
// opencode's gray "open" + white "code" home wordmark.
//
// Shadow/interior marks (rendered by logo.ts):
//   _ , ~  -> blank cell (letter interior / drop shadow)
//   ^      -> ▀ painted in the letter's own colour (e's crossbar, etc.)

export const LOGO_LEFT: readonly string[] = [
	"     █",
	"█▀▀█  ",
	"█__█ █",
	"█▀▀▀ ▀",
];

export const LOGO_RIGHT: readonly string[] = [
	"             ▄     ",
	"█▀▀▀ █▀▀█ █▀▀█ █▀▀█",
	"█___ █__█ █__█ █^^^",
	"▀▀▀▀ ▀▀▀▀ ▀▀▀▀ ▀▀▀▀",
];
