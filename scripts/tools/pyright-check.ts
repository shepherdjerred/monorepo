import { run } from "../lib/run.ts";
import { PYRIGHT_VERSION } from "../misc/migration-core.ts";
import { trackedPythonScripts } from "./python-scripts.ts";

export async function checkPythonTypes(): Promise<void> {
  if (!(await Bun.file(".venv/bin/python").exists())) {
    console.log("Creating Python dev venv (.venv) for pyright...");
    await run(["uv", "venv", "--python", "3.12", ".venv"]);
  }
  await run([
    "uv",
    "pip",
    "install",
    "--quiet",
    "-r",
    "scripts/python-dev-requirements.txt",
    "--python",
    ".venv/bin/python",
  ]);
  const pyright = ["bunx", "--bun", `pyright@${PYRIGHT_VERSION}`];
  await run(pyright);
  // pyright finds files by extension, so Python with no extension is named.
  // With no names it would check the whole tree again.
  const scripts = await trackedPythonScripts();
  if (scripts.length > 0) await run([...pyright, ...scripts]);
}

if (import.meta.main) {
  await checkPythonTypes();
}
