import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

test("formats snapshot JSON despite the generated directory ignore rule", () => {
  const modulePath = fileURLToPath(
    new URL("./format-champion-meta.ts", import.meta.url),
  );
  const script = `
    import { formatChampionMeta } from ${JSON.stringify(modulePath)};
    const formatted = await formatChampionMeta('{"a":1,"b":[1,2]}');
    if (await formatChampionMeta(formatted) !== formatted) throw new Error('Non-idempotent format');
    process.stdout.write(formatted);
  `;
  const formatted = execFileSync("bun", ["-e", script], {
    encoding: "utf8",
    windowsHide: true,
  });
  expect(formatted).toBe('{ "a": 1, "b": [1, 2] }\n');
});
