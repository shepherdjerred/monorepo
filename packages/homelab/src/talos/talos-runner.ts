import { lookupExecutable } from "@shepherdjerred/toolkit/lib/passthrough.ts";

export function resolveNativeTalosExecutable(
  pathValue = Bun.env["PATH"],
): string {
  const executable = lookupExecutable("talosctl", pathValue);
  if (executable === null) {
    throw new Error("Native talosctl is missing from trusted executable paths");
  }
  return executable;
}

/** Captures all credential-bearing child output; never forwards it to logs. */
export function nativeTalosRunner(
  executable?: string,
): (args: readonly string[], input?: string) => Promise<string> {
  const resolvedExecutable = executable ?? resolveNativeTalosExecutable();
  return async (args, input) => {
    const child = Bun.spawn([resolvedExecutable, ...args], {
      stdin: input === undefined ? "ignore" : new Blob([input]),
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [stdout, , exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exitCode !== 0) {
      throw new Error(
        `Talos ${args[0] ?? "command"} failed (exit ${String(exitCode)}); output withheld`,
      );
    }
    return stdout;
  };
}
