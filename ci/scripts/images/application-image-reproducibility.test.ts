import { describe, expect, test } from "vitest";
import { fileURLToPath } from "node:url";
import { DEFAULT_BAKE_PATH, renderBakeConfig } from "./bake/config.ts";
import imageTargetsJson from "../../../packages/ops-model/src/image-targets.json" with { type: "json" };

// Rebuilding an application image from byte-identical inputs must reproduce
// its layer diff_ids, so bake-images.ts classifies it content-unchanged and
// Delivery retains the qualified artifact (packages/delivery/docs/model.md B2).
// These invariants keep the inputs that reach each layer stable.

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));

type Stage = {
  readonly name: string;
  readonly parent: string;
  readonly instructions: string[];
};

function dockerStages(dockerfile: string): Stage[] {
  const instructions = dockerfile
    .replaceAll("\\\n", " ")
    .split("\n")
    .map((line) => line.trim().replaceAll(/\s+/g, " "))
    .filter((line) => line !== "" && !line.startsWith("#"));
  const stages: Stage[] = [];
  for (const instruction of instructions) {
    const from = /^FROM (\S+)(?: AS (\S+))?$/.exec(instruction);
    if (from === null) {
      stages.at(-1)?.instructions.push(instruction);
    } else {
      stages.push({
        parent: from[1] ?? "",
        name: from[2] ?? "",
        instructions: [],
      });
    }
  }
  return stages;
}

const PROJECTION_COMMAND =
  "RUN bun /tools/ci/scripts/images/workspace-manifests.ts /workspace /closure ";

const BUN_INSTALL =
  /^RUN (?:[A-Za-z_]\w*=(?:'[^']*'|"[^"]*"|[^\s'"]+) )*bun install(?: (.*))?$/u;

const installs = (stage: Stage): string[] =>
  stage.instructions.flatMap((instruction) => {
    const match = BUN_INSTALL.exec(instruction);
    return match === null ? [] : [match[1] ?? ""];
  });

const quotedArguments = (instruction: string): string[] =>
  [...instruction.matchAll(/'([^']+)'/g)].map((match) => match[1] ?? "");

async function read(path: string): Promise<string> {
  return Bun.file(`${repoRoot}/${path}`).text();
}

function applicationDockerfiles(): string[] {
  const bake = renderBakeConfig();
  const app = bake.group["app"];
  if (app === undefined) throw new Error("missing Bake app group");
  const files = new Set<string>();
  for (const name of app.targets) {
    const file = bake.target[name]?.dockerfile;
    if (file === undefined) {
      throw new Error("application target lacks a Dockerfile");
    }
    files.add(file);
  }
  return [...files];
}

describe("application image reproducibility", () => {
  test("the committed local config matches the TypeScript defaults", async () => {
    expect(JSON.parse(await read(DEFAULT_BAKE_PATH))).toEqual(
      renderBakeConfig(),
    );
  });

  test("pushes clamp layer timestamps to a fixed epoch", () => {
    const app = renderBakeConfig({ PUSH_IMAGES: "true" }).target["_app"];
    expect(app?.args?.["SOURCE_DATE_EPOCH"]).toBe("1767225600");
    expect(app?.output).toEqual(["type=image,rewrite-timestamp=true"]);
    expect(renderBakeConfig().target["_app"]?.output).toEqual([]);
  });

  test("Storm Account copies the lockfile helper used by the workspace selector", async () => {
    const stages = dockerStages(
      await read("packages/storm-account/Dockerfile"),
    );
    const toolsCopy = stages
      .find((stage) => stage.name === "manifests")
      ?.instructions.find((instruction) => instruction.endsWith(" /tools/"));
    expect(toolsCopy?.split(" ")).toContain(
      "packages/ops-model/src/images/image-selection-lockfile.ts",
    );
  });

  test("every application install sees only its projected closure", async () => {
    const bake = renderBakeConfig();
    const appTargets = bake.group["app"]?.targets ?? [];
    expect(appTargets.length).toBeGreaterThan(0);
    expect([...appTargets].toSorted()).toEqual(
      Object.keys(imageTargetsJson.applications).toSorted(),
    );
    const dockerfiles = applicationDockerfiles();
    expect(dockerfiles.length).toBeGreaterThan(0);
    expect(dockerfiles).toHaveLength(
      new Set(appTargets.map((name) => bake.target[name]?.dockerfile)).size,
    );
    expect(dockerfiles).toContain("packages/analytics/Dockerfile");
    expect(dockerfiles).toContain("packages/feeds/Dockerfile");
    expect(dockerfiles).toContain("packages/charts/Dockerfile");
    expect(dockerfiles).toContain("packages/ci-cache/Dockerfile");
    expect(dockerfiles).toContain("packages/flags/Dockerfile");
    expect(dockerfiles).toContain("packages/mail/Dockerfile");
    expect(dockerfiles).toContain("packages/errors/Dockerfile");
    expect(dockerfiles).toContain("packages/artifacts/Dockerfile");
    expect(dockerfiles).toContain("packages/media/Dockerfile");
    for (const file of dockerfiles) {
      const stages = dockerStages(await read(file));
      const byName = new Map(stages.map((stage) => [stage.name, stage]));
      const copiesClosure = (stage: Stage | undefined): boolean =>
        stage !== undefined &&
        (stage.instructions.includes(
          "COPY --from=manifests /closure/install/ ./",
        ) ||
          copiesClosure(byName.get(stage.parent)));
      const installing = stages.filter((stage) => installs(stage).length > 0);
      const leaks = stages
        .filter((stage) => stage.name !== "manifests")
        .flatMap((stage) => stage.instructions)
        .filter((instruction) =>
          instruction.includes("packages/*/package.json"),
        );
      expect(leaks, file).toEqual([]);
      const contextRootInputs = stages
        .filter((stage) => stage.name !== "manifests")
        .flatMap((stage) => stage.instructions)
        .filter(
          (instruction) =>
            instruction.startsWith("COPY ") &&
            !instruction.includes("--from=") &&
            / (?:bun\.lock|patches\/?)(?: |$)/.test(instruction),
        );
      expect(contextRootInputs, file).toEqual([]);
      // Non-Bun application images (e.g. pure Rust services) have no Bun install
      // stages and therefore do not project a Bun workspace manifest closure.
      if (installing.length === 0) {
        expect(byName.get("manifests"), file).toBeUndefined();
        continue;
      }
      const projection = byName
        .get("manifests")
        ?.instructions.find((instruction) =>
          instruction.startsWith(PROJECTION_COMMAND),
        );
      expect(projection, file).toBeDefined();
      // The root install inputs reach installs only as the closure's
      // projection: the manifests stage reads the full files, nothing else
      // copies them from the build context.
      const manifestsCopy = byName
        .get("manifests")
        ?.instructions.find((instruction) =>
          instruction.endsWith(" /workspace/"),
        );
      expect(manifestsCopy, file).toContain(" bun.lock patches/ ");
      const unprojected = installing.filter((stage) => !copiesClosure(stage));
      expect(
        unprojected.map((stage) => stage.name),
        file,
      ).toEqual([]);
      for (const { instructions, name } of installing) {
        const restore = "COPY --from=manifests /closure/workspaces/ ./";
        const install = instructions.findIndex((line) =>
          BUN_INSTALL.test(line),
        );
        const links = instructions.indexOf(
          "RUN bun /tools/complete-bin-links.ts node_modules/.bun",
        );
        expect(instructions.indexOf(restore), `${file} ${name}`).toBe(
          Math.max(install, links) + 1,
        );
      }
      const installed = installing.flatMap((stage) =>
        installs(stage).flatMap((install) => quotedArguments(install)),
      );
      expect(new Set(quotedArguments(projection ?? "")), file).toEqual(
        new Set(installed),
      );
    }
  });

  test("runtime images leave the root install inputs behind", async () => {
    for (const file of applicationDockerfiles()) {
      const dockerfile = await read(file);
      const copies = dockerfile.match(/^COPY --from=prod-deps .*$/gm);
      for (const copy of copies ?? []) {
        for (const input of [
          "package.json",
          "bun.lock",
          "bunfig.toml",
          "patches",
        ]) {
          expect(copy, file).toContain(`--exclude=${input} `);
        }
      }
    }
  });

  test("production trees complete Bun's cycle bin links", async () => {
    for (const file of applicationDockerfiles()) {
      for (const stage of dockerStages(await read(file))) {
        const { instructions } = stage;
        for (const [index, instruction] of instructions.entries()) {
          if (
            !instruction.startsWith(
              "RUN bun install --frozen-lockfile --production",
            )
          ) {
            continue;
          }
          expect(instructions.slice(index + 1, index + 3), file).toEqual([
            "COPY ci/scripts/images/complete-bin-links.ts /tools/",
            "RUN bun /tools/complete-bin-links.ts node_modules/.bun",
          ]);
        }
      }
    }
  });

  test("runtime Prisma generation leaves no per-run CLI state", async () => {
    for (const file of applicationDockerfiles()) {
      const runtime = dockerStages(await read(file)).filter(
        (stage) => stage.name === "runtime",
      );
      for (const instruction of runtime.flatMap(
        (stage) => stage.instructions,
      )) {
        if (!instruction.includes("prisma generate")) continue;
        expect(instruction, file).toContain(
          'rm -rf "$HOME/.cache/checkpoint-nodejs" "$HOME/.config/prisma-nodejs"',
        );
      }
    }
  });

  test("build identity stays in the fingerprint-excluded environment", async () => {
    for (const file of applicationDockerfiles()) {
      for (const stage of dockerStages(await read(file))) {
        for (const label of stage.instructions.filter((instruction) =>
          instruction.startsWith("LABEL "),
        )) {
          expect(label, file).not.toMatch(/\$\{?(VERSION|GIT_SHA)\b/);
        }
      }
    }
  });
});

test("release changes rebuild the browser client independently of server compilation", async () => {
  const split: string[] = [];
  for (const file of applicationDockerfiles()) {
    const stages = dockerStages(await read(file));
    const byName = new Map(stages.map((stage) => [stage.name, stage]));
    const client = stages.find((stage) =>
      stage.instructions.includes("ENV VITE_RELEASE=${VERSION}"),
    );
    if (client === undefined) continue;
    const release = client.instructions.indexOf("ARG VERSION=dev");
    expect(release, file).toBeGreaterThanOrEqual(0);
    expect(
      client.instructions
        .slice(release)
        .filter((line) => line.startsWith("RUN ")),
      file,
    ).toEqual([expect.stringMatching(/bun run build(?::client)?$/u)]);
    const server = stages.find((stage) =>
      stage.instructions.some((line) =>
        line.includes("bun build --compile --aot"),
      ),
    );
    if (server === undefined) continue;
    split.push(file);
    expect(client.parent, file).toBe(server.parent);
    expect(
      stages.flatMap((stage) => installs(stage)),
      file,
    ).toHaveLength(1);
    for (
      let stage: Stage | undefined = server;
      stage !== undefined;
      stage = byName.get(stage.parent)
    ) {
      expect(stage.instructions, file).not.toContain("ARG VERSION=dev");
      expect(stage.instructions, file).not.toContain(
        "ENV VITE_RELEASE=${VERSION}",
      );
    }
    const runtime = byName.get("runtime")?.instructions;
    expect(runtime, file).toContain("ARG VERSION=dev");
    expect(runtime, file).toContainEqual(
      expect.stringContaining("ENV VERSION=${VERSION}"),
    );
    expect(
      runtime?.some(
        (line) =>
          line.startsWith(`COPY --from=${client.name} `) &&
          line.includes("/dist/"),
      ),
      file,
    ).toBe(true);
  }
  expect(split).toContain("packages/tracker/Dockerfile");
  expect(split).toContain("packages/delivery/Dockerfile");
});

const APT_PIN = "bash /tmp/apt-snapshot.sh";

/** Whether the instruction runs apt before anything pinned its archive. */
function runsUnpinnedApt(instruction: string): boolean {
  const apt = /apt(?:-get)? (?:-\S+ )*(?:update|install)/u.exec(instruction);
  if (apt === null) return false;
  const pin = instruction.indexOf(APT_PIN);
  return pin === -1 || pin > apt.index;
}

function aptStages(dockerfile: string): {
  pinned: string[];
  unpinned: string[];
} {
  const pinned: string[] = [];
  const unpinned: string[] = [];
  for (const [index, stage] of dockerStages(dockerfile).entries()) {
    const name = stage.name === "" ? `#${String(index)}` : stage.name;
    const pin = stage.instructions.findIndex((line) => line.includes(APT_PIN));
    // A stage inherits its parent stage's apt sources.
    const inherits = pinned.includes(stage.parent);
    const beforePin = stage.instructions.slice(
      0,
      pin === -1 ? undefined : pin + 1,
    );
    if (!inherits && beforePin.some((line) => runsUnpinnedApt(line)))
      unpinned.push(name);
    if (inherits || pin !== -1) pinned.push(name);
  }
  return { pinned, unpinned };
}

test("every stage that runs apt installs from the dated archive", async () => {
  expect(
    aptStages(
      `FROM a AS base\nRUN ${APT_PIN} && apt-get update\nFROM base AS child\nRUN apt-get install x\nFROM a AS late\nRUN apt-get update && ${APT_PIN}\nFROM a\nRUN apt-get -qq update`,
    ),
  ).toEqual({ pinned: ["base", "child", "late"], unpinned: ["late", "#3"] });

  const listed = Bun.spawnSync(["git", "ls-files", "-z"], {
    cwd: repoRoot,
    windowsHide: true,
  });
  const dockerfiles = listed.stdout
    .toString()
    .split("\0")
    .filter(
      (file) =>
        /(?:^|[/.])Dockerfile$/u.test(file) && !file.startsWith("sandbox/"),
    );
  const unpinned: string[] = [];
  let pinnedStages = 0;
  for (const file of dockerfiles) {
    const stages = aptStages(await Bun.file(`${repoRoot}/${file}`).text());
    unpinned.push(...stages.unpinned.map((stage) => `${file} ${stage}`));
    pinnedStages += stages.pinned.length;
  }
  expect(unpinned).toEqual([]);
  expect(pinnedStages).toBeGreaterThanOrEqual(25);
});
