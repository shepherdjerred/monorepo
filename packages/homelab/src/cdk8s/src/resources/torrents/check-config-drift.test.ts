import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// The fail-on-drift guard mounted into the qBittorrent init container. It lives
// in the config seed dir (so addDirectory mounts it at /seed alongside the
// committed conf); the test references it there directly.
const scriptPath = path.join(
  import.meta.dir,
  "..",
  "configs",
  "qbittorrent",
  "check-config-drift.sh",
);

// A representative committed seed: the keys WE declare/manage.
const SEED = String.raw`[Application]
FileLogger\Enabled=true

[BitTorrent]
Session\Interface=wg0
Session\GlobalMaxRatio=1
Session\ExcludedFileNames=

[WebUI]
Username=jerred
`;

// The live conf qBittorrent persists: the same managed keys PLUS keys the app
// writes on its own (the password hash, cookies) that we deliberately do not
// declare and must NOT be flagged as drift.
const LIVE_IN_SYNC = String.raw`[Application]
FileLogger\Enabled=true

[BitTorrent]
Session\Interface=wg0
Session\GlobalMaxRatio=1
Session\ExcludedFileNames=

[Network]
Cookies=@Invalid()

[WebUI]
Username=jerred
Password_PBKDF2="@ByteArray(abc==:def==)"
`;

let dir: string;

async function write(name: string, content: string): Promise<string> {
  const p = path.join(dir, name);
  await Bun.write(p, content);
  return p;
}

async function runGuard(
  seedPath: string,
  livePath: string,
): Promise<{ code: number; stderr: string }> {
  const proc = Bun.spawn(["sh", scriptPath, seedPath, livePath], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const code = await proc.exited;
  const stderr = await new Response(proc.stderr).text();
  return { code, stderr };
}

describe("check-config-drift.sh", () => {
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "qbt-drift-"));
  });
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("passes when the live conf matches the committed managed keys", async () => {
    const seed = await write("seed.conf", SEED);
    const live = await write("live-sync.conf", LIVE_IN_SYNC);
    const { code } = await runGuard(seed, live);
    expect(code).toBe(0);
  });

  it("ignores runtime-only keys the app adds (password hash, cookies)", async () => {
    // LIVE_IN_SYNC contains Password_PBKDF2 + Cookies that the seed lacks; the
    // guard must still pass because those keys are not declared/managed.
    const seed = await write("seed2.conf", SEED);
    const live = await write("live-extra.conf", LIVE_IN_SYNC);
    const { code, stderr } = await runGuard(seed, live);
    expect(code).toBe(0);
    expect(stderr).not.toContain("Password_PBKDF2");
    expect(stderr).not.toContain("Cookies");
  });

  it("fails (exit 3) and names the key when a managed value drifts", async () => {
    const seed = await write("seed3.conf", SEED);
    const live = await write(
      "live-drift.conf",
      LIVE_IN_SYNC.replace(
        String.raw`Session\GlobalMaxRatio=1`,
        String.raw`Session\GlobalMaxRatio=5`,
      ),
    );
    const { code, stderr } = await runGuard(seed, live);
    expect(code).toBe(3);
    expect(stderr).toContain(String.raw`Session\GlobalMaxRatio`);
    expect(stderr).toContain("declared=<1>");
    expect(stderr).toContain("live=<5>");
  });

  it("fails (exit 3) when the live conf drops a managed key", async () => {
    const seed = await write("seed4.conf", SEED);
    const live = await write(
      "live-missing.conf",
      LIVE_IN_SYNC.replace("Username=jerred\n", ""),
    );
    const { code, stderr } = await runGuard(seed, live);
    expect(code).toBe(3);
    expect(stderr).toContain("[WebUI] Username");
    expect(stderr).toContain("missing from live config");
  });

  it("accepts the pre-5.3 WebUI settings on an older config volume", async () => {
    const seedConfig = await Bun.file(
      path.join(path.dirname(scriptPath), "qBittorrent.conf"),
    ).text();
    const legacyWebUi = String.raw`[Preferences]
WebUI\Address=*
WebUI\ServerDomains=*
WebUI\Username=jerred
`;
    const legacyConfig = seedConfig
      .replace("[Preferences]\n", legacyWebUi)
      .replace(/\n\[WebUI\][\s\S]*$/u, "\n");
    const seed = await write("seed-modern.conf", seedConfig);
    const live = await write("live-legacy.conf", legacyConfig);
    const { code } = await runGuard(seed, live);
    expect(code).toBe(0);
  });

  it.each([
    { version: 10, code: 3 },
    { version: 12, code: 0 },
  ])(
    "uses the effective WebUI username at migration version $version",
    async ({ version, code }) => {
      const seed = await write("seed-effective.conf", SEED);
      const live = await write(
        "live-effective.conf",
        String.raw`${LIVE_IN_SYNC}
[Meta]
MigrationVersion=${version}

[Preferences]
WebUI\Username=changed
`,
      );
      const result = await runGuard(seed, live);
      expect(result.code).toBe(code);
    },
  );

  it("fails when a migrated config has only an obsolete copy of a managed key", async () => {
    const seed = await write("seed-modern-missing.conf", SEED);
    const live = await write(
      "live-modern-missing.conf",
      String.raw`${LIVE_IN_SYNC.replace("Username=jerred\n", "")}
[Meta]
MigrationVersion=12

[Preferences]
WebUI\Username=jerred
`,
    );
    const { code, stderr } = await runGuard(seed, live);
    expect(code).toBe(3);
    expect(stderr).toContain("[WebUI] Username");
  });

  it(
    String.raw`ignores engine-owned keys (Meta\MigrationVersion) even when they drift`,
    async () => {
      // Meta\MigrationVersion is in the committed seed but is bumped by the
      // linuxserver image on a qBittorrent version upgrade. It must NOT fail the
      // guard, otherwise a routine upgrade would crash-loop the pod.
      const seed = await write(
        "seed-meta.conf",
        `${SEED}\n[Meta]\nMigrationVersion=8\n`,
      );
      const live = await write(
        "live-meta.conf",
        `${LIVE_IN_SYNC}\n[Meta]\nMigrationVersion=9\n`,
      );
      const { code, stderr } = await runGuard(seed, live);
      expect(code).toBe(0);
      expect(stderr).not.toContain("MigrationVersion");
    },
  );

  it("passes when the live conf does not exist yet (fresh PVC)", async () => {
    const seed = await write("seed5.conf", SEED);
    const { code } = await runGuard(seed, path.join(dir, "no-such-file.conf"));
    expect(code).toBe(0);
  });

  it("does not misclassify live keys when the seed is empty", async () => {
    // Guards the FNR==NR empty-first-file pitfall: an empty seed declares zero
    // managed keys, so nothing can drift.
    const seed = await write("seed-empty.conf", "");
    const live = await write("live-empty-seed.conf", LIVE_IN_SYNC);
    const { code } = await runGuard(seed, live);
    expect(code).toBe(0);
  });
});
