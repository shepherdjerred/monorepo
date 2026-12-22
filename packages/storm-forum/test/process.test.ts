import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { InvalidForumAnnouncementError, runPhp } from "#src/process.ts";

it("classifies only the native announcement rejection code and sanitizes failures", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "storm-forum-php-"));
  const spawn = Bun.spawn;
  const invoke = vi.spyOn(Bun, "spawn");
  try {
    const script = path.join(directory, "php.mjs");
    await writeFile(
      script,
      'process.stderr.write("private diagnostic");\nprocess.exit(65);\n',
    );
    invoke.mockReturnValueOnce(
      spawn([process.execPath, script], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      }),
    );
    invoke.mockReturnValueOnce(
      spawn([process.execPath, script], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      }),
    );
    await expect(
      runPhp(["cmd.php", "storm:announce", "--publish"], directory),
    ).rejects.toBeInstanceOf(InvalidForumAnnouncementError);
    await expect(
      runPhp(["cmd.php", "storm:policy"], directory),
    ).rejects.toThrow(
      /^PHP operation cmd.php failed \(65\); captured 18 diagnostic bytes$/,
    );
    await writeFile(
      script,
      'process.stderr.write("private diagnostic");\nprocess.exit(1);\n',
    );
    invoke.mockReturnValueOnce(
      spawn([process.execPath, script], {
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      }),
    );
    await expect(
      runPhp(["cmd.php", "storm:announce", "--publish"], directory),
    ).rejects.toThrow(
      /^PHP operation cmd.php failed \(1\); captured 18 diagnostic bytes$/,
    );
  } finally {
    invoke.mockRestore();
    await rm(directory, { recursive: true, force: true });
  }
});
