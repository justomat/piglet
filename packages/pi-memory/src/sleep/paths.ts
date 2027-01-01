import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(realpathSync(fileURLToPath(import.meta.url)));
const packageRoot = [path.resolve(here, ".."), path.resolve(here, "../..")].find(dir => existsSync(path.join(dir, "sleep", "prompts")));

export const sleepRoot = process.env.SLEEP_REPO || path.join(packageRoot ?? process.cwd(), "sleep");
export const runtimePath = (name: string) => path.join(packageRoot ?? process.cwd(), "dist", `${name}.mjs`);
