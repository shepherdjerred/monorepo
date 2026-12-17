import { expect, test } from "vitest";
import { root } from "./checks/deps/renovate-config.ts";
import { renderBakeConfig } from "../ci/scripts/images/bake/config.ts";

function taggedDigest(image: string): boolean {
  const marker = image.lastIndexOf("@sha256:");
  if (marker === -1 || !/^[a-f0-9]{64}$/u.test(image.slice(marker + 8)))
    return false;
  const tag = image.lastIndexOf(":", marker - 1);
  return (
    tag > image.lastIndexOf("/", marker - 1) &&
    tag < marker - 1 &&
    !/\s/u.test(image)
  );
}

function resolveBase(
  file: string,
  reference: string,
  args: Map<string, string>,
): string | undefined {
  const variable = /^\$\{(\w+)\}$/u.exec(reference);
  if (variable?.[1] === undefined) return reference;
  if (
    file === "ci/application-image-smoke.Dockerfile" &&
    variable[1] === "CANDIDATE_IMAGE"
  )
    return undefined;
  return args.get(variable[1]) ?? "";
}

function unpinnedBases(
  file: string,
  source: string,
  namedContexts: Set<string>,
): string[] {
  const errors: string[] = [];
  const args = new Map<string, string>();
  const stages = new Set<string>();
  for (const line of source.split("\n")) {
    const arg = /^ARG\s+(\w+)=(\S+)/iu.exec(line);
    if (arg?.[1] !== undefined && arg[2] !== undefined)
      args.set(arg[1], arg[2]);
    const from = /^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/iu.exec(
      line,
    );
    if (from?.[1] === undefined) continue;
    const image = resolveBase(file, from[1], args);
    if (image === undefined) continue;
    const isArcadeContext =
      file === "packages/arcade/Dockerfile" && namedContexts.has(image);
    if (
      image !== "scratch" &&
      !isArcadeContext &&
      !stages.has(image) &&
      !taggedDigest(image)
    )
      errors.push(`${file}: unresolved or unpinned FROM ${from[1]}`);
    if (from[2] !== undefined) stages.add(from[2]);
  }
  return errors;
}

test("external Dockerfile bases use immutable tagged images", async () => {
  const files = Bun.spawnSync({
    cmd: [
      "git",
      "ls-files",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      "ci",
      "packages",
    ],
    cwd: root,
    windowsHide: true,
  });
  expect(files.exitCode).toBe(0);
  const dockerfiles = files.stdout
    .toString()
    .trim()
    .split("\n")
    .filter((file) => /(?:^|\/)(?:Dockerfile|[^/]+\.Dockerfile)$/u.test(file));
  expect(dockerfiles.length).toBeGreaterThan(0);

  const namedContexts = new Set(
    Object.entries(renderBakeConfig().target["arcade"]?.contexts ?? {})
      .filter(([, value]) => value.startsWith("target:"))
      .map(([name]) => name),
  );
  const errors: string[] = [];
  for (const file of dockerfiles) {
    const source = await Bun.file(`${root}/${file}`).text();
    errors.push(...unpinnedBases(file, source, namedContexts));
  }
  expect(errors).toEqual([]);
});
