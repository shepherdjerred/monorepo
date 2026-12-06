import { expect, test } from "vitest";
import { selectedTargets, type CommandExecutor } from "./bake-images.ts";
import { pruneUnaffectedTargets } from "./prune-unaffected-targets.ts";
import type { BuildxCommandResult } from "./bake-retry.ts";
import { knownImageTargets } from "../migration-core.ts";
import { imageIdentity } from "../../../scripts/lib/image-pin-catalog.ts";
import { ArtifactVersionSchema } from "../../../packages/delivery/src/shared/artifact-contract.ts";

function commandResult(
  exitCode = 0,
  stdout = "",
  stderr = "",
): BuildxCommandResult {
  return { exitCode, stdout, stderr };
}

function retainableInventory(
  entries: readonly {
    readonly target: string;
    readonly sourceRevision: string;
  }[],
) {
  const pinned = `sha256:${"a".repeat(64)}`;
  return new Map(
    entries.map((entry) => [
      entry.target,
      ArtifactVersionSchema.parse({
        ...imageIdentity(entry.target),
        id: `original/${entry.target}`,
        buildId: "original-build",
        sourceRevision: entry.sourceRevision,
        createdAt: "2026-10-17T12:00:00.000Z",
        version: "2.0.0-10",
        digest: pinned,
      }),
    ]),
  );
}

test("prunes overlapping main targets whose retainable artifact is newer than base and unaffected", async () => {
  const baseRev = "1".repeat(40);
  const artifactRev = "2".repeat(40);
  const headRev = "3".repeat(40);
  const originals = retainableInventory([
    { target: "temporal-worker", sourceRevision: artifactRev },
    { target: "arcade", sourceRevision: baseRev },
  ]);
  const commands: string[][] = [];
  const executor: CommandExecutor = async (command) => {
    commands.push([...command]);
    if (command.includes("--base") && command.includes(baseRev)) {
      return commandResult(0, '["arcade","temporal-worker"]\n');
    }
    if (command.includes("--base") && command.includes(artifactRev)) {
      return commandResult(0, '["arcade"]\n');
    }
    return commandResult();
  };

  const result = await selectedTargets(
    { affected: false, push: true, originals },
    headRev,
    executor,
    async () => baseRev,
  );

  expect(result).toEqual({ targets: ["arcade"], fallbackReason: "" });
  expect(commands).toEqual([
    [
      "bun",
      "--no-install",
      "ci/scripts/selectors/select-image-targets.ts",
      "--base",
      baseRev,
      "--reasons-out",
      "image-selection-report.json",
    ],
    ["git", "cat-file", "-e", `${artifactRev}^{commit}`],
    ["git", "merge-base", "--is-ancestor", artifactRev, headRev],
    ["git", "merge-base", "--is-ancestor", baseRev, artifactRev],
    [
      "bun",
      "--no-install",
      "ci/scripts/selectors/select-image-targets.ts",
      "--base",
      artifactRev,
    ],
  ]);
});

test("keeps overlapping main targets when artifactRev..HEAD still affects them", async () => {
  const baseRev = "1".repeat(40);
  const artifactRev = "2".repeat(40);
  const headRev = "3".repeat(40);
  const originals = retainableInventory([
    { target: "temporal-worker", sourceRevision: artifactRev },
  ]);
  const executor: CommandExecutor = async (command) => {
    if (command.includes("--base") && command.includes(baseRev)) {
      return commandResult(0, '["temporal-worker"]\n');
    }
    if (command.includes("--base") && command.includes(artifactRev)) {
      return commandResult(0, '["temporal-worker"]\n');
    }
    return commandResult();
  };

  expect(
    await selectedTargets(
      { affected: false, push: true, originals },
      headRev,
      executor,
      async () => baseRev,
    ),
  ).toEqual({ targets: ["temporal-worker"], fallbackReason: "" });
});

test("groups targets sharing the same newer artifactRev into one selector invocation", async () => {
  const baseRev = "1".repeat(40);
  const sharedRev = "2".repeat(40);
  const headRev = "3".repeat(40);
  const originals = retainableInventory([
    { target: "scout-for-lol", sourceRevision: sharedRev },
    { target: "temporal-worker", sourceRevision: sharedRev },
    { target: "arcade", sourceRevision: sharedRev },
  ]);
  const selectorBases: string[] = [];
  const executor: CommandExecutor = async (command) => {
    const baseIndex = command.indexOf("--base");
    if (baseIndex !== -1) {
      selectorBases.push(command[baseIndex + 1] ?? "");
      return commandResult(0, '["arcade"]\n');
    }
    return commandResult();
  };

  const kept = await pruneUnaffectedTargets(
    {
      targets: ["arcade", "infra", "scout-for-lol", "temporal-worker"],
      base: baseRev,
      commit: headRev,
      originals,
    },
    executor,
  );

  expect(kept).toEqual(["arcade", "infra"]);
  expect(selectorBases).toEqual([sharedRev]);
});

test("fails closed when per-target artifact revision checks or selector fail", async () => {
  const baseRev = "1".repeat(40);
  const missingRev = "2".repeat(40);
  const notAncestorRev = "3".repeat(40);
  const olderThanBaseRev = "4".repeat(40);
  const selectorFailRev = "5".repeat(40);
  const malformedRev = "6".repeat(40);
  const throwingRev = "7".repeat(40);
  const headRev = "8".repeat(40);
  const pinned = `sha256:${"a".repeat(64)}`;
  const mismatched = ArtifactVersionSchema.parse({
    ...imageIdentity("delivery"),
    id: "original/mismatched",
    buildId: "original-build",
    sourceRevision: "9".repeat(40),
    createdAt: "2026-10-17T12:00:00.000Z",
    version: "2.0.0-1",
    digest: pinned,
  });
  const originals = new Map([
    ...retainableInventory([
      { target: "temporal-worker", sourceRevision: missingRev },
      { target: "scout-for-lol", sourceRevision: notAncestorRev },
      { target: "streambot", sourceRevision: olderThanBaseRev },
      { target: "arcade", sourceRevision: selectorFailRev },
      { target: "flags", sourceRevision: malformedRev },
      { target: "tracker", sourceRevision: throwingRev },
      { target: "golink", sourceRevision: headRev },
    ]),
    ["mail", mismatched],
  ]);

  const targets = [
    "temporal-worker",
    "scout-for-lol",
    "streambot",
    "arcade",
    "flags",
    "tracker",
    "golink",
    "mail",
    "feeds",
  ];
  const executor: CommandExecutor = async (command) => {
    if (command[1] === "cat-file" && command[3] === `${missingRev}^{commit}`) {
      return commandResult(1);
    }
    if (
      command[1] === "merge-base" &&
      command[3] === notAncestorRev &&
      command[4] === headRev
    ) {
      return commandResult(1);
    }
    if (
      command[1] === "merge-base" &&
      command[3] === baseRev &&
      command[4] === olderThanBaseRev
    ) {
      return commandResult(1);
    }
    if (command.includes(throwingRev)) {
      throw new Error("git subprocess failed");
    }
    if (command.includes("--base") && command.includes(selectorFailRev)) {
      return commandResult(1);
    }
    if (command.includes("--base") && command.includes(malformedRev)) {
      return commandResult(0, "not-json");
    }
    return commandResult();
  };

  expect(
    await pruneUnaffectedTargets(
      { targets, base: baseRev, commit: headRev, originals },
      executor,
    ),
  ).toEqual(targets);
});

test("leaves PR --affected mode and fixedCorpusMode unaffected by retainable originals", async () => {
  const baseRev = "1".repeat(40);
  const artifactRev = "2".repeat(40);
  const headRev = "3".repeat(40);
  const originals = retainableInventory([
    { target: "temporal-worker", sourceRevision: artifactRev },
  ]);
  const prCommands: string[][] = [];
  const prExecutor: CommandExecutor = async (command) => {
    prCommands.push([...command]);
    return command.includes("merge-base")
      ? commandResult(0, `${baseRev}\n`)
      : commandResult(0, '["temporal-worker"]\n');
  };

  expect(
    await selectedTargets(
      { affected: true, push: false, originals },
      headRev,
      prExecutor,
    ),
  ).toEqual({ targets: ["temporal-worker"], fallbackReason: "" });
  expect(prCommands).toHaveLength(2);

  const fixedCommands: string[][] = [];
  expect(
    await selectedTargets(
      {
        affected: false,
        push: true,
        originals,
        environment: {
          CI_IO_FIXED_CORPUS: "true",
          CI_COMMIT_BRANCH: "main",
        },
      },
      headRev,
      async (command) => {
        fixedCommands.push([...command]);
        return commandResult(0, "[]");
      },
      async () => baseRev,
    ),
  ).toEqual({
    targets: knownImageTargets,
    fallbackReason: "fixed CI I/O corpus requested",
  });
  expect(fixedCommands).toEqual([]);
});
