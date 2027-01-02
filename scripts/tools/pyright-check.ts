import {
  checkPythonLockSync,
  pythonLockPath,
} from "../checks/deps/check-python-lock-sync.ts";
import { run } from "../lib/run.ts";
import { trackedPythonScripts } from "./python-scripts.ts";

export async function checkPythonTypes(deps?: {
  readonly run?: typeof run;
}): Promise<void> {
  const exec = deps?.run ?? run;
  await checkPythonLockSync();
  const venvPython =
    process.platform === "win32"
      ? ".venv/Scripts/python.exe"
      : ".venv/bin/python";
  if (!(await Bun.file(venvPython).exists())) {
    console.log("Creating Python dev venv (.venv) for pyright...");
    await exec(["uv", "venv", "--python", "3.12", ".venv"]);
  }
  await exec([
    "uv",
    "pip",
    "install",
    "--quiet",
    "--require-hashes",
    "--no-deps",
    "-r",
    pythonLockPath,
    "--python",
    venvPython,
  ]);
  const pyright = ["bunx", "--no-install", "pyright"];
  await exec(pyright);
  // pyright finds files by extension, so Python with no extension is named.
  // With no names it would check the whole tree again.
  const scripts = await trackedPythonScripts(deps);
  if (scripts.length > 0) await exec([...pyright, ...scripts]);
}

if (import.meta.main) {
  await checkPythonTypes();
}
