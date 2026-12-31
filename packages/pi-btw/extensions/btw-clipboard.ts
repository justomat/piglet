// BTW's clipboard contract: synchronous, 1500 ms per platform command, then OSC 52
// when stdout is a TTY. The shared implementation lives in lib/clipboard.ts, which
// the packaging build vendors into dist/btw.ts and dist/btw-pane-viewer.mjs.
export { copyTextToClipboardSync as copyToClipboard } from "../../../lib/clipboard.ts";
