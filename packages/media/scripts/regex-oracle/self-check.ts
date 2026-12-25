/**
 * Proves a packaged RegexOracle speaks the canonical protocol with .NET regex
 * semantics. Runs inside the worker image build before workspace dependencies
 * exist, so it imports nothing.
 */
const requests = [
  { pattern: "(?<=Movie[ .])2160p", value: "Movie.2160P.WEB" },
  { pattern: "(?<!HD)TV", value: "HDTV" },
  { pattern: "(", value: "invalid" },
];
const results = ["match", "no_match", "unknown"];
const expected = {
  protocolVersion: 1,
  engine: "dotnet-ignorecase",
  runtimeVersion: "any",
  culture: "en-US",
  observations: requests.map((request, index) => ({
    ...request,
    result: results[index],
  })),
};

export function assertRegexOracleOutput(stdout: string): void {
  let actual: unknown;
  try {
    actual = JSON.parse(stdout, (key, value: unknown) =>
      key === "runtimeVersion" && typeof value === "string" && value !== ""
        ? "any"
        : value,
    );
  } catch (error) {
    throw new Error(`RegexOracle output is not JSON: ${stdout}`, {
      cause: error,
    });
  }
  if (!Bun.deepEquals(actual, expected, true)) {
    throw new Error(`RegexOracle protocol mismatch: ${stdout}`);
  }
}

/** `--self-check` lifts the production match deadline so a busy host cannot fail this. */
export function verifyRegexOracle(
  executable: string,
  platformEnv: Record<string, string | undefined> = {},
): void {
  const result = Bun.spawnSync([executable, "--self-check"], {
    stdin: new TextEncoder().encode(
      JSON.stringify({ protocolVersion: 1, requests }),
    ),
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PATH: Bun.env["PATH"],
      ...platformEnv,
      DOTNET_NOLOGO: "1",
      LANG: "en_US.UTF-8",
    },
    windowsHide: true,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `RegexOracle self-check failed (${String(result.signalCode ?? result.exitCode)}): ${result.stderr.toString().trim()}`,
    );
  }
  assertRegexOracleOutput(result.stdout.toString());
}

if (import.meta.main) {
  verifyRegexOracle("RegexOracle");
}
