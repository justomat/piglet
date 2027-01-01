import { claudeHook } from "./claude-hooks.js";
process.env.SLEEP_HOST_TRANSPORT = "claude";
try {
 if (!process.stdin.isTTY) {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  await claudeHook(process.argv[2] || "capture", Buffer.concat(chunks).toString("utf8"));
 }
} catch { /* Hooks must never block Claude. */ }
