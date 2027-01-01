import { homedir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { recall, serveRecall } from "./recall.js";

const env = { ...process.env, PATH: [process.env.PATH, path.join(homedir(), ".local", "share", "mise", "shims")].filter(Boolean).join(path.delimiter) };
const args = process.argv.slice(2);
try {
	if (args.length) console.log(JSON.stringify(await recall(args.join(" "), { env }), null, 2));
	else await serveRecall(createInterface({ input: process.stdin, crlfDelay: Infinity }), line => process.stdout.write(line + "\n"), { env });
} catch {
	console.error("Recall unavailable. Check local memory and query.");
	process.exitCode = 1;
}
