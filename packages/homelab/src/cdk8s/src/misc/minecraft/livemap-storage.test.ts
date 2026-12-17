import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

test("LiveMap migration verifies stopped renders and resumes interruptions", async () => {
  const result = Bun.spawn(
    [
      "python3",
      "-m",
      "unittest",
      "discover",
      "-s",
      fileURLToPath(new URL("livemap-storage/", import.meta.url)),
      "-p",
      "test_livemap.py",
    ],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  const [code, stdout, stderr] = await Promise.all([
    result.exited,
    new Response(result.stdout).text(),
    new Response(result.stderr).text(),
  ]);
  expect(code, stdout + stderr).toBe(0);
});
