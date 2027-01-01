import { cli } from "./cli.js";
import { runNightlyScheduler } from "./nightly-runner.js";

try {
	const args = process.argv.slice(2);
	if (args[0] === "scheduler") {
		process.exitCode = await runNightlyScheduler(args.slice(1), {
			async runNightly({ env, replay, stdout, stderr }) {
				const result = await cli(["nightly", ...(replay ? [] : ["--no-replay"])], { env });
				(result.status === 0 ? stdout : stderr)(result.stdout + "\n");
				return result.status;
			},
		});
	} else {
		const result = await cli(args, { env: process.env, stdin: async () => {
			if (process.stdin.isTTY) return "";
			const chunks: Buffer[] = [];
			for await (const chunk of process.stdin) chunks.push(chunk);
			return Buffer.concat(chunks).toString();
		} });
		if (result.stdout) (result.status === 0 ? process.stdout : process.stderr).write(result.stdout + "\n");
		process.exitCode = result.status;
	}
} catch (error) {
	process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
	process.exitCode = 3;
}
