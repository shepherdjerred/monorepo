import nodePath from "node:path";
import type {
  RankedRenovateUpdate,
  RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import {
  bundleLanes,
  targetArtifactPaths,
  type BundleLane,
} from "./bundle-policy.ts";
import { PYTHON_BUNDLE_CHECKS } from "./bundle-sandbox.ts";

const { posix } = nodePath;

type VerificationRepository = {
  readonly repoDir: string;
  readonly trackedPaths: ReadonlySet<string>;
};

type VerificationCommand = { args: string[]; cwd: string };

function cmd(cwd: string, ...args: string[]): VerificationCommand {
  return { cwd, args };
}

function nativeVerificationCommands(
  repo: VerificationRepository,
  lane: BundleLane,
  targets: readonly RenovateTarget[],
): VerificationCommand[] {
  const root = repo.repoDir;
  const files = new Set(
    targets.flatMap((target) => targetArtifactPaths(target, repo.trackedPaths)),
  );
  const dirs = [...new Set([...files].map((file) => posix.dirname(file)))];
  switch (lane) {
    case "cargo":
      return dirs.flatMap((dir) => [
        cmd(`${root}/${dir}`, "cargo", "fetch", "--locked"),
        cmd(
          `${root}/${dir}`,
          "cargo",
          "test",
          "--frozen",
          "--workspace",
          "--all-targets",
        ),
        cmd(
          `${root}/${dir}`,
          "cargo",
          "clippy",
          "--frozen",
          "--workspace",
          "--all-targets",
          "--",
          "-D",
          "warnings",
        ),
      ]);
    case "go":
      return dirs.flatMap((dir) => [
        cmd(`${root}/${dir}`, "go", "mod", "download"),
        cmd(`${root}/${dir}`, "go", "test", "-mod=readonly", "./..."),
        cmd(`${root}/${dir}`, "go", "vet", "-mod=readonly", "./..."),
      ]);
    case "python":
      return dirs.flatMap((dir) =>
        PYTHON_BUNDLE_CHECKS.map((check) => cmd(`${root}/${dir}`, ...check)),
      );
    case "dotnet": {
      const solutions = [...repo.trackedPaths].filter(
        (file) =>
          /\.slnx?$/u.test(file) &&
          dirs.some((dir) => {
            const solutionDir = posix.dirname(file);
            return (
              solutionDir === "." ||
              dir === solutionDir ||
              dir.startsWith(`${solutionDir}/`)
            );
          }),
      );
      return solutions.flatMap((solution) => [
        cmd(root, "dotnet", "restore", "--locked-mode", solution),
        cmd(root, "dotnet", "test", "--no-restore", solution),
      ]);
    }
    case "report":
      return [
        cmd(
          `${root}/packages/scout-for-lol/packages/report`,
          "bun",
          "run",
          "verify:visual-contract",
        ),
      ];
    case "repo":
      return [cmd(root, "bun", "run", "renovate-hints")];
    case "bun":
      return [];
  }
}

function targetsInLane(
  targets: readonly RenovateTarget[],
  lane: BundleLane,
): RenovateTarget[] {
  return targets.filter((target) =>
    bundleLanes({ targets: [target] }).has(lane),
  );
}

/** Directories whose native projects the verification commands cover. */
export function nativeVerificationDirectories(
  trackedPaths: ReadonlySet<string>,
  candidates: readonly RankedRenovateUpdate[],
): string[] {
  const root = "/repository";
  const targets = candidates.flatMap((candidate) => candidate.targets);
  const lanes = new Set(candidates.flatMap((each) => [...bundleLanes(each)]));
  return [...lanes].flatMap((lane) =>
    nativeVerificationCommands(
      { repoDir: root, trackedPaths },
      lane,
      targetsInLane(targets, lane),
    ).flatMap(({ cwd, args }) => {
      // Root commands name their project, or scan the repository's own hints.
      if (cwd !== root) return [posix.relative(root, cwd)];
      const solution = args.find((argument) => /\.slnx?$/u.test(argument));
      return solution === undefined ? [] : [posix.dirname(solution)];
    }),
  );
}

export function missingVerification(
  repo: VerificationRepository,
  candidate: RankedRenovateUpdate,
  which: (command: string) => string | null,
): string | undefined {
  for (const lane of bundleLanes(candidate)) {
    const commands = nativeVerificationCommands(
      repo,
      lane,
      targetsInLane(candidate.targets, lane),
    );
    if (lane !== "bun" && commands.length === 0) {
      return `No locked ${lane} verification project was found for the ranked pins.`;
    }
    for (const check of commands) {
      const tool = check.args[0];
      if (tool !== undefined && which(tool) === null) {
        return `The repository worker does not have ${tool} for the required ${lane} verification.`;
      }
    }
  }
  return undefined;
}

export function bundleVerificationCommands(
  input: VerificationRepository & {
    baseSha: string;
    candidates: readonly RankedRenovateUpdate[];
  },
  isolatedEnvironment = false,
): VerificationCommand[] {
  const targets = input.candidates.flatMap((candidate) => candidate.targets);
  const lanes = new Set(
    input.candidates.flatMap((candidate) => [...bundleLanes(candidate)]),
  );
  return [
    cmd(
      input.repoDir,
      "bunx",
      "--no-install",
      "turbo",
      "run",
      "build",
      "typecheck",
      "test",
      "lint",
      "test:extended",
      "--filter=...[HEAD]",
      "--continue",
      ...(isolatedEnvironment ? ["--env-mode=loose", "--concurrency=1"] : []),
    ),
    ...[...lanes].flatMap((lane) =>
      nativeVerificationCommands(input, lane, targetsInLane(targets, lane)),
    ),
    cmd(input.repoDir, "git", "diff", "--check", input.baseSha),
  ];
}
