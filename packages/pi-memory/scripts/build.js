import { buildExtension, buildPackage } from "../../../scripts/build-package.mjs";

await buildExtension("src/index.ts", "dist/index.ts");
await buildPackage({
	entryPoints: { "recall-mcp": "src/sleep/recall-main.ts", sleepctl: "src/sleep/sleepctl-main.ts", "claude-hooks": "src/sleep/claude-hooks-main.ts", "claude-install": "src/sleep/claude-install-main.ts" },
	outdir: "dist",
	outExtension: { ".js": ".mjs" },
});
