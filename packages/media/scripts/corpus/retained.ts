import { parseArgs } from "node:util";
import { replayRetained } from "#testing/corpus/retained.ts";

try {
  const { values } = parseArgs({
    options: { "regex-executable": { type: "string" } },
    strict: true,
    allowPositionals: false,
  });
  const input: unknown = JSON.parse(await Bun.stdin.text());
  const report = await replayRetained(
    input,
    values["regex-executable"] ?? "RegexOracle",
  );
  process.stdout.write(`${JSON.stringify(report)}\n`);
} catch {
  console.error(
    "Retained listing replay failed. Check the private projection and packaged regex matcher.",
  );
  process.exitCode = 1;
}
