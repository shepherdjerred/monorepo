import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import { parseAllDocuments, stringify } from "yaml";
import { z } from "zod";

const SENTINEL = `docker.io/shepherdjerred/ci-base@sha256:${"f".repeat(64)}`;
const Resource = z.looseObject({
  kind: z.string(),
  metadata: z.looseObject({
    name: z.string(),
    namespace: z.string().optional(),
  }),
});
type Resource = z.infer<typeof Resource>;
const key = (r: Resource) =>
  `${r.kind}/${r.metadata.namespace ?? ""}/${r.metadata.name}`;
const TARGETS = ["delivery", "delivery-control-plane", "buildkitd"] as const;
type Target = (typeof TARGETS)[number];

const cache = new Map<Target, { before: Resource[]; after: Resource[] }>();
function prototypes(target: Target) {
  const cached = cache.get(target);
  if (cached !== undefined) return cached;
  const child = Bun.spawnSync(
    [
      "bun",
      fileURLToPath(new URL("image-refresh-prototype.ts", import.meta.url)),
      target,
    ],
    { stdout: "pipe", stderr: "pipe", windowsHide: true },
  );
  if (child.exitCode !== 0)
    throw new Error(
      `Image refresh prototype failed: ${child.stderr.toString()}`,
    );
  const result = z
    .object({ before: z.array(Resource), after: z.array(Resource) })
    .parse(JSON.parse(child.stdout.toString()));
  cache.set(target, result);
  return result;
}

/** Package both source-owned variants, selecting only a frozen Delivery image at Helm render. */
export function imageRefreshTemplate(manifest: string, chart: string): string {
  const parsed = z.enum(TARGETS).safeParse(chart);
  if (!parsed.success) return manifest;
  const docs = parseAllDocuments(manifest).map((d) => {
    if (d.errors.length > 0)
      throw new Error("Invalid generated chart manifest");
    return Resource.parse(d.toJSON());
  });
  const variants = prototypes(parsed.data);
  const before = new Map(variants.before.map((r) => [key(r), r]));
  const after = new Map(variants.after.map((r) => [key(r), r]));
  const changed = new Set(
    [...after]
      .filter(([id, r]) => !isDeepStrictEqual(before.get(id), r))
      .map(([id]) => id),
  );
  const present = new Set(docs.map((resource) => key(resource)));
  // Inactive bootstrap charts and unit fixtures do not contain these workloads.
  if (![...before.keys()].some((id) => present.has(id))) return manifest;
  for (const id of changed) {
    const old = before.get(id);
    if (
      old !== undefined &&
      !isDeepStrictEqual(
        docs.find((r) => key(r) === id),
        old,
      )
    )
      throw new Error(
        `Image refresh prototype diverged from chart resource ${id}`,
      );
  }
  const header =
    '# {{ $refresh := get (.Values.delivery | default dict) "imageRefreshRunner" | default "" }}\n# {{ if and $refresh (not (regexMatch "^docker[.]io/shepherdjerred/ci-base@sha256:[a-f0-9]{64}$" $refresh)) }}{{ fail "Invalid qualified image refresh runner" }}{{ end }}\n';
  const ordinary = docs
    .filter((r) => !changed.has(key(r)))
    .map((r) => stringify(r, { lineWidth: 0, version: "1.1" }))
    .join("---\n");
  const inactive = docs
    .filter((r) => changed.has(key(r)))
    .map((r) => stringify(r, { lineWidth: 0, version: "1.1" }))
    .join("---\n");
  const active = [...after]
    .filter(([id]) => changed.has(id))
    .map(([, r]) => stringify(r, { lineWidth: 0, version: "1.1" }))
    .join("---\n")
    .replaceAll(SENTINEL, "{{ $refresh }}");
  if (active.includes(SENTINEL))
    throw new Error("Image refresh placeholder escaped packaging");
  return `${header}${ordinary}---\n# {{ if $refresh }}\n${active}---\n# {{ else }}\n${inactive}---\n# {{ end }}\n`;
}
