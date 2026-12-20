import { chmod, cp, mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

const dotfilesRoot = path.resolve(import.meta.dir, "../..");
const helper = path.join(
  dotfilesRoot,
  "private_dot_hermes",
  "AppleData.app",
  "Contents",
  "MacOS",
  "executable_apple-data",
);
const python = process.platform === "darwin" ? "/usr/bin/python3" : "python3";
const pythonAvailable =
  Bun.spawnSync([python, "-c", "import sys"], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  }).exitCode === 0;

const fakeHelper = `#!/usr/bin/env python3
import os, sqlite3, sys, tempfile

mode = os.environ.get("APPLE_DATA_FAKE_MODE", "ok")
record = os.environ["APPLE_DATA_FAKE_RECORD"]
with open(record, "a", encoding="utf-8") as handle:
    handle.write(" ".join(sys.argv[1:]) + "\\n")
if mode == "not-found":
    sys.stderr.write("not found: %s\\n" % sys.argv[-1])
    sys.exit(1)
if mode == "denied":
    sys.stderr.write("not allowed: %s\\n" % sys.argv[-1])
    sys.exit(1)
if mode == "read":
    sys.stdout.buffer.write(b"12\\nhello world\\n")
    sys.exit(0)
if sys.argv[1] != "snapshot":
    sys.exit(2)
fd, dest = tempfile.mkstemp(prefix="apple-data-test-")
os.close(fd)
connection = sqlite3.connect(dest)
connection.execute("create table probe (n integer)")
connection.execute("insert into probe values (7)")
connection.commit()
connection.close()
os.chmod(dest, 0o600)
with open(record, "a", encoding="utf-8") as handle:
    handle.write("SNAP %s\\n" % dest)
print(dest)
`;

const client = `import os, sys
bin_dir, helper, record = sys.argv[1:4]
sys.path.insert(0, bin_dir)
os.environ["HERMES_APPLE_DATA"] = helper
os.environ["APPLE_DATA_FAKE_RECORD"] = record
import _mac as m

target = "/tmp/apple-data-protected-looking.db"
assert not os.path.exists(target)
os.environ["APPLE_DATA_FAKE_MODE"] = "ok"
con = m.ro(target)
assert con.execute("select n from probe").fetchone()["n"] == 7
con.close()
recorded = open(record, encoding="utf-8").read().splitlines()
assert any(line.startswith("snapshot " + target) for line in recorded)
snaps = [line.split(" ", 1)[1] for line in recorded if line.startswith("SNAP ")]
assert snaps and not os.path.exists(snaps[-1])
assert m._SNAPSHOTS == []

os.environ["APPLE_DATA_FAKE_MODE"] = "not-found"
assert m.list_dir("/tmp/missing-apple-data") == []

os.environ["APPLE_DATA_FAKE_MODE"] = "denied"
try:
    m.list_dir("/tmp/denied-apple-data")
except SystemExit as exc:
    assert exc.code == 2
else:
    raise SystemExit("denied list should fail")

os.environ["APPLE_DATA_FAKE_MODE"] = "read"
assert m.read_bytes("/tmp/message.emlx") == b"12\\nhello world\\n"
`;

describe("hermes apple-data helper", () => {
  test.skipIf(!pythonAvailable)(
    "python reads go through the helper",
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "apple-data-client-"));
      const helperPath = path.join(dir, "fake-apple-data");
      const record = path.join(dir, "record");
      const program = path.join(dir, "client.py");
      await Bun.write(helperPath, fakeHelper);
      await chmod(helperPath, 0o755);
      await Bun.write(program, client);
      const result = Bun.spawnSync(
        [
          python,
          program,
          path.join(dotfilesRoot, "private_dot_hermes", "bin"),
          helperPath,
          record,
        ],
        { stdout: "pipe", stderr: "pipe", windowsHide: true },
      );
      const stdout = result.stdout.toString();
      const stderr = result.stderr.toString();
      expect(result.exitCode, stderr || stdout).toBe(0);
    },
  );

  test.skipIf(process.platform !== "darwin")(
    "rejects a path outside the allowlist",
    async () => {
      const dir = await mkdtemp(path.join(tmpdir(), "apple-data-deny-"));
      const file = path.join(dir, "notes.sqlite");
      await Bun.write(file, "");
      // Chezmoi stores the signed binary as executable_apple-data. macOS kills
      // it unless the bundle executable name is apple-data.
      const bundle = await mkdtemp(path.join(tmpdir(), "apple-data-bundle-"));
      const contents = path.join(bundle, "AppleData.app", "Contents");
      const macos = path.join(contents, "MacOS");
      await mkdir(macos, { recursive: true });
      await cp(
        path.join(
          dotfilesRoot,
          "private_dot_hermes",
          "AppleData.app",
          "Contents",
          "Info.plist",
        ),
        path.join(contents, "Info.plist"),
      );
      const runnable = path.join(macos, "apple-data");
      await cp(helper, runnable);
      await chmod(runnable, 0o755);
      for (const [command, target] of [
        ["snapshot", file],
        ["read", file],
        ["list", dir],
      ] as const) {
        const result = Bun.spawnSync([runnable, command, target], {
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        });
        const stdout = result.stdout.toString();
        const stderr = result.stderr.toString();
        expect(result.exitCode, stderr || stdout).not.toBe(0);
        expect(stderr).toContain("not allowed");
      }
    },
  );
});
