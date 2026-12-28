import path from "node:path";

// Preserve the exact trusted hook command. Its three-second budget includes
// process startup, so load only the local writer for these two invocations.
const args = process.argv.slice(2);
const harness = args[2];
if (
  path.win32.basename(process.execPath).toLowerCase() !== "turbo.exe" &&
  args.length === 4 &&
  args[0] === "agent" &&
  args[1] === "identity-hook" &&
  (harness === "codex" || harness === "claude-code") &&
  args[3] === "--local-only"
) {
  try {
    const { runLocalUsageHook } =
      await import("#lib/agent/usage-identity-hook.ts");
    const text = await Bun.stdin.text();
    const raw = text.trim();
    const payload: unknown = raw === "" ? {} : JSON.parse(raw);
    await runLocalUsageHook(harness, payload, Bun.env);
    console.log("{}");
  } catch {
    console.error("toolkit: could not record the local agent session");
    process.exitCode = 1;
  }
} else {
  await import("../src/index.ts");
}
