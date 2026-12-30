import { chmod, cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

const DAEMON_ROOT = path.resolve(import.meta.dir, "../..");
const SWIFT_SOURCE = path.join(DAEMON_ROOT, "apple-data", "main.swift");
const INFO_PLIST = path.join(DAEMON_ROOT, "apple-data", "Info.plist");
const PERSONAL_DATA_DIR = path.join(DAEMON_ROOT, "personal-data");

const PYTHON_BIN =
  process.platform === "darwin" ? "/usr/bin/python3" : "python3";
const HAS_PYTHON =
  Bun.spawnSync([PYTHON_BIN, "-c", "import sys"], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  }).exitCode === 0;

const FAKE_HELPER_SCRIPT = `#!/usr/bin/env python3
import os, sqlite3, sys, tempfile

mode = os.environ.get("IRIS_APPLE_DATA_TEST_MODE", "ok")
log_file = os.environ["IRIS_APPLE_DATA_TEST_LOG"]
with open(log_file, "a", encoding="utf-8") as fh:
    fh.write(" ".join(sys.argv[1:]) + "\\n")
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
fd, snap = tempfile.mkstemp(prefix="iris-apple-data-test-")
os.close(fd)
conn = sqlite3.connect(snap)
conn.execute("create table probe (n integer)")
conn.execute("insert into probe values (42)")
conn.commit()
conn.close()
os.chmod(snap, 0o600)
with open(log_file, "a", encoding="utf-8") as fh:
    fh.write("SNAP %s\\n" % snap)
print(snap)
`;

const CLIENT_PROBE_SCRIPT = `import os, sys
personal_dir, helper_bin, log_file = sys.argv[1:4]
sys.path.insert(0, personal_dir)
os.environ["IRIS_APPLE_DATA"] = helper_bin
os.environ["IRIS_APPLE_DATA_TEST_LOG"] = log_file
import _mac as mac

db_path = "/tmp/iris-apple-data-virtual.db"
assert not os.path.exists(db_path)
os.environ["IRIS_APPLE_DATA_TEST_MODE"] = "ok"
con = mac.ro(db_path)
assert con.execute("select n from probe").fetchone()["n"] == 42
con.close()
lines = open(log_file, encoding="utf-8").read().splitlines()
assert any(line == "snapshot " + db_path for line in lines)
snaps = [line.split(" ", 1)[1] for line in lines if line.startswith("SNAP ")]
assert snaps and not os.path.exists(snaps[-1])
assert mac._SNAPSHOTS == []

os.environ["IRIS_APPLE_DATA_TEST_MODE"] = "not-found"
assert mac.list_dir("/tmp/iris-missing-dir") == []

os.environ["IRIS_APPLE_DATA_TEST_MODE"] = "denied"
try:
    mac.list_dir("/tmp/iris-denied-dir")
except SystemExit as exc:
    assert exc.code == 2
else:
    raise SystemExit("expected SystemExit on denied list")

os.environ["IRIS_APPLE_DATA_TEST_MODE"] = "read"
assert mac.read_bytes("/tmp/sample.emlx") == b"12\\nhello world\\n"
`;

async function compileTestAppleData(dir: string): Promise<string> {
  const contentsDir = path.join(dir, "AppleData.app", "Contents");
  const macOsDir = path.join(contentsDir, "MacOS");
  await mkdir(macOsDir, { recursive: true });
  await cp(INFO_PLIST, path.join(contentsDir, "Info.plist"));
  const binaryPath = path.join(macOsDir, "apple-data");
  const compile = Bun.spawnSync(
    ["swiftc", "-O", "-o", binaryPath, SWIFT_SOURCE],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  expect(
    compile.exitCode,
    compile.stderr.toString() || compile.stdout.toString(),
  ).toBe(0);
  await chmod(binaryPath, 0o755);
  return binaryPath;
}

describe("iris apple-data helper", () => {
  test.skipIf(!HAS_PYTHON)(
    "python reads route through IRIS_APPLE_DATA and clean up snapshots",
    async () => {
      const workDir = await mkdtemp(path.join(tmpdir(), "iris-ad-client-"));
      try {
        const helperBin = path.join(workDir, "fake-apple-data");
        const logFile = path.join(workDir, "calls.log");
        const probePy = path.join(workDir, "probe.py");
        await Bun.write(helperBin, FAKE_HELPER_SCRIPT);
        await chmod(helperBin, 0o755);
        await Bun.write(probePy, CLIENT_PROBE_SCRIPT);
        const proc = Bun.spawnSync(
          [PYTHON_BIN, probePy, PERSONAL_DATA_DIR, helperBin, logFile],
          { stdout: "pipe", stderr: "pipe", windowsHide: true },
        );
        expect(
          proc.exitCode,
          proc.stderr.toString() || proc.stdout.toString(),
        ).toBe(0);
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    },
  );

  test.skipIf(process.platform !== "darwin")(
    "compiled AppleData.app rejects paths outside the allowlist",
    async () => {
      const workDir = await mkdtemp(path.join(tmpdir(), "iris-ad-deny-"));
      try {
        const outsideDb = path.join(workDir, "outside.sqlite");
        await Bun.write(outsideDb, "");
        const binaryPath = await compileTestAppleData(workDir);
        const checks: readonly (readonly [string, string])[] = [
          ["snapshot", outsideDb],
          ["read", outsideDb],
          ["list", workDir],
        ];
        for (const [subcmd, targetPath] of checks) {
          const proc = Bun.spawnSync([binaryPath, subcmd, targetPath], {
            stdout: "pipe",
            stderr: "pipe",
            windowsHide: true,
          });
          expect(proc.exitCode).not.toBe(0);
          expect(proc.stderr.toString()).toContain("not allowed");
        }
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
