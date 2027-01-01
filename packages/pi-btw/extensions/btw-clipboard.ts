// BTW's clipboard contract: synchronous, 1500 ms per platform command, then OSC 52
// when stdout is a TTY. The shared implementation lives in the private
// @geraldi/pi-shared workspace, which the packaging build bundles into dist/btw.ts
// and dist/btw-pane-viewer.mjs.
export { copyTextToClipboardSync as copyToClipboard } from "@geraldi/pi-shared/clipboard";
