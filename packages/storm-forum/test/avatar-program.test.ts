import path from "node:path";
import { expect, it } from "vitest";
import { avatarProgram } from "#scripts/avatar-program.ts";

it("keeps the strict_types declaration the first statement of the avatar program", async () => {
  const script = await Bun.file(
    path.resolve(import.meta.dirname, "../scripts/restore-avatars.php"),
  ).text();
  const program = avatarProgram(script, "e30=");
  expect(
    program.startsWith(
      "<?php\n\ndeclare(strict_types=1);\n$payload = json_decode(base64_decode('e30='), true, 512, JSON_THROW_ON_ERROR);\n",
    ),
  ).toBe(true);
  expect(program.match(/<\?php|declare\(/gu)).toEqual(["<?php", "declare("]);
  expect(
    program.endsWith(script.slice(script.indexOf("// The operator"))),
  ).toBe(true);
});

it("refuses a script without the declaration", () => {
  expect(() => avatarProgram("<?php\n\necho 1;\n", "e30=")).toThrow(
    "strict_types",
  );
});
