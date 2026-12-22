import path from "node:path";

/** Compiles a small C# console stub executable via the built-in .NET Framework compiler. */
export async function compileCsharpStub(
  sourcePath: string,
  outputExePath: string,
  sourceCode: string,
): Promise<void> {
  await Bun.write(sourcePath, sourceCode);
  const cscPath = path.join(
    Bun.env["WINDIR"] ?? String.raw`C:\Windows`,
    "Microsoft.NET",
    "Framework64",
    "v4.0.30319",
    "csc.exe",
  );
  const compiled = Bun.spawnSync(
    [cscPath, "/nologo", `/out:${outputExePath}`, sourcePath],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  if (compiled.exitCode !== 0) {
    throw new Error(
      `csc.exe failed (exit ${String(compiled.exitCode)}): ${new TextDecoder().decode(compiled.stderr)}`,
    );
  }
}
