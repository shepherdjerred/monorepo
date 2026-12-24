import { expect, test } from "vitest";
import type { RankedRenovateUpdate } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { createScratchWorkspace } from "#activities/remediation/codex-pr-remediation-git.ts";
import {
  runCommand,
  type GitCommandRunner,
} from "#activities/scout/scout-season-refresh-git.ts";
import { choicePrompt } from "#activities/renovate/bundle-choice.ts";
import { inspectProposedRenovateBundle } from "#activities/renovate/bundle-verify.ts";
import { LOCK_COMMAND, prepareProposedRenovateBundle } from "./ranked-lock.ts";

const MANIFEST = "packages/media/package.json";
const DAY = 24 * 60 * 60 * 1000;
const OLD = new Date(Date.now() - 400 * DAY).toISOString();
const integrity = (letter: string) => `sha512-${letter.repeat(86)}==`;
const INTEGRITY: Record<string, string> = {
  "3.23.2": integrity("A"),
  "4.10.3": integrity("Q"),
  "4.11.0": integrity("g"),
};

function manifestWith(value: string): string {
  return `{\n  "name": "media",\n  "devDependencies": {\n    "fast-check": "${value}"\n  }\n}\n`;
}

function update(targetVersion = "4.10.3"): RankedRenovateUpdate {
  return {
    id: "fast-check",
    name: "fast-check",
    ecosystem: "npm",
    urgency: "medium",
    effort: "s",
    needed: true,
    rationale: "Supported major.",
    evidenceUrls: [],
    blockers: [],
    bake: { state: "ready", eligibleAt: OLD, reason: "Aged" },
    targets: [
      {
        manager: "npm",
        datasource: "npm",
        packageName: "fast-check",
        filePath: MANIFEST,
        currentValue: "^3.23.2",
        targetValue: "^4.0.0",
        currentVersion: "3.23.2",
        targetVersion,
        currentDigest: null,
        digest: INTEGRITY[targetVersion] ?? integrity("w"),
      },
    ],
  };
}

/** A packument-only registry. `--lockfile-only` never downloads a tarball. */
function registry(ages: Readonly<Record<string, string>> = {}) {
  return Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const { origin } = new URL(request.url);
      return Response.json({
        name: "fast-check",
        "dist-tags": { latest: "4.11.0" },
        time: Object.fromEntries(
          Object.keys(INTEGRITY).map((version) => [
            version,
            ages[version] ?? OLD,
          ]),
        ),
        versions: Object.fromEntries(
          Object.entries(INTEGRITY).map(([version, value]) => [
            version,
            {
              name: "fast-check",
              version,
              dist: {
                integrity: value,
                tarball: `${origin}/fast-check/-/fast-check-${version}.tgz`,
              },
            },
          ]),
        ),
      });
    },
  });
}

async function proposalFixture(
  onTestFinished: (cleanup: () => Promise<void>) => void,
  ages?: Readonly<Record<string, string>>,
) {
  const server = registry(ages);
  const { cleanup, repoDir, tempDir } =
    await createScratchWorkspace("ranked-lock-test");
  onTestFinished(async () => {
    await server.stop(true);
    await cleanup();
  });
  const env = { BUN_INSTALL_CACHE_DIR: `${tempDir}/agent-cache` };
  const lock = () => runCommand([...LOCK_COMMAND], { cwd: repoDir, env });
  const writeManifest = (value: string) =>
    Bun.write(`${repoDir}/${MANIFEST}`, manifestWith(value), {
      createPath: true,
    });
  await writeManifest("^3.23.2");
  await Bun.write(
    `${repoDir}/package.json`,
    '{"name":"root","private":true,"workspaces":["packages/media"]}\n',
  );
  await Bun.write(
    `${repoDir}/bunfig.toml`,
    `[install]\nminimumReleaseAge = 2592000\nlinker = "isolated"\nregistry = "http://127.0.0.1:${String(server.port)}/"\n`,
  );
  await lock();
  const inRepo = { cwd: repoDir };
  await runCommand(["git", "init", "--initial-branch=main"], inRepo);
  await runCommand(["git", "add", "--", "."], inRepo);
  await runCommand(
    [
      "git",
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "--no-verify",
      "-m",
      "fixture",
    ],
    inRepo,
  );
  const commands: string[] = [];
  return {
    lock,
    writeManifest,
    commands,
    readLock: () => Bun.file(`${repoDir}/bun.lock`).text(),
    readManifest: () => Bun.file(`${repoDir}/${MANIFEST}`).text(),
    input: {
      repoDir,
      tempDir,
      baseSha: await runCommand(["git", "rev-parse", "HEAD"], inRepo),
      trackedPaths: new Set([
        "bun.lock",
        "bunfig.toml",
        "package.json",
        MANIFEST,
      ]),
      candidates: [update()],
      reservedPaths: new Set<string>(),
      commandRunner: ((args, options) => {
        if (args[0] !== "git") commands.push(args.join(" "));
        return runCommand(args, options);
      }) satisfies GitCommandRunner,
    },
  };
}

test("relocks a drifted range at the exact ranked version", async ({
  onTestFinished,
}) => {
  const fixture = await proposalFixture(onTestFinished);
  await fixture.writeManifest("^4.0.0");
  await fixture.lock();
  expect(await fixture.readLock()).toContain("fast-check@4.11.0");
  await expect(inspectProposedRenovateBundle(fixture.input)).rejects.toThrow(
    "Expected fast-check@4.10.3, found fast-check@4.11.0",
  );
  expect(fixture.commands).toEqual([]);

  const evidence = await prepareProposedRenovateBundle(fixture.input);

  const locked = await fixture.readLock();
  expect(locked).toContain('"fast-check@4.10.3"');
  expect(locked).toContain('"fast-check": "^4.0.0"');
  expect(locked).not.toContain("4.11.0");
  expect(await fixture.readManifest()).toBe(manifestWith("^4.0.0"));
  expect(evidence.changedFiles).toEqual(["bun.lock", MANIFEST]);
  expect(evidence.patch).toContain("fast-check@4.10.3");
  const command = LOCK_COMMAND.join(" ");
  expect(fixture.commands).toEqual([command, command]);
  await runCommand([...LOCK_COMMAND, "--frozen-lockfile"], {
    cwd: fixture.input.repoDir,
  });
});

test("leaves a proposal that followed the prompt's recipe untouched", async ({
  onTestFinished,
}) => {
  const fixture = await proposalFixture(onTestFinished);
  await fixture.writeManifest("4.10.3");
  await fixture.lock();
  await fixture.writeManifest("^4.0.0");
  await fixture.lock();
  await prepareProposedRenovateBundle(fixture.input);
  expect(fixture.commands).toEqual([]);
  const prompt = choicePrompt(fixture.input.candidates, undefined);
  expect(prompt).toContain("exact `targetVersion`");
  expect(prompt.split(LOCK_COMMAND.join(" ")).length - 1).toBe(3);
});

test("does not lock a ranked version below the release age", async ({
  onTestFinished,
}) => {
  const fixture = await proposalFixture(onTestFinished, {
    "4.10.3": new Date(Date.now() - DAY).toISOString(),
  });
  await fixture.writeManifest("^4.0.0");
  await fixture.lock();
  await expect(prepareProposedRenovateBundle(fixture.input)).rejects.toThrow(
    "minimum-release-age",
  );
  expect(await fixture.readManifest()).toBe(manifestWith("^4.0.0"));
});

test("rejects a ranked version whose registry integrity differs", async ({
  onTestFinished,
}) => {
  const fixture = await proposalFixture(onTestFinished);
  const ranked = update();
  const candidates = [
    {
      ...ranked,
      targets: ranked.targets.map((target) => ({
        ...target,
        digest: integrity("w"),
      })),
    },
  ];
  await fixture.writeManifest("^4.0.0");
  await fixture.lock();
  await expect(
    prepareProposedRenovateBundle({ ...fixture.input, candidates }),
  ).rejects.toThrow("did not match the exact ranked version");
});
