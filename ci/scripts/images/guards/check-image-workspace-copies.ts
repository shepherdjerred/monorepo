import nodePath from "node:path";
import { renderBakeConfig } from "../bake/config.ts";
import { APPLICATION_IMAGE_TARGETS } from "../image-targets.ts";
import {
  checkDockerfileWorkspaceCopies,
  type DockerfileClosureReport,
} from "./dockerfile-workspace-closure.ts";
import {
  loadWorkspaceGraph,
  type WorkspaceGraph,
} from "./workspace-import-graph.ts";

function collectApplicationAndUpstreamDockerfiles(): {
  readonly target: string;
  readonly dockerfile: string;
}[] {
  const bake = renderBakeConfig();
  const names = new Set<string>(APPLICATION_IMAGE_TARGETS);
  for (const target of APPLICATION_IMAGE_TARGETS) {
    for (const value of Object.values(bake.target[target]?.contexts ?? {})) {
      if (value.startsWith("target:")) {
        names.add(value.slice("target:".length));
      }
    }
  }
  const results: { target: string; dockerfile: string }[] = [];
  for (const name of [...names].sort()) {
    const body = bake.target[name];
    if (body === undefined) continue;
    const parent = body.inherits?.[0];
    const inherited = parent === undefined ? undefined : bake.target[parent];
    const context = body.context ?? inherited?.context ?? ".";
    const dockerfile = nodePath.join(context, body.dockerfile ?? "Dockerfile");
    results.push({ target: name, dockerfile });
  }
  return results;
}

/** Trace the Dockerfiles and build contexts used by the real image bake. */
export async function inspectApplicationCopies(graph: WorkspaceGraph): Promise<{
  reports: ReadonlyMap<string, DockerfileClosureReport>;
  violations: readonly string[];
}> {
  const targets = collectApplicationAndUpstreamDockerfiles();
  const reports = new Map<string, DockerfileClosureReport>();
  const violations: string[] = [];

  const evaluated = await Promise.all(
    targets.map(async ({ target, dockerfile }) => {
      const dockerfileText = await Bun.file(
        nodePath.join(graph.repoRoot, dockerfile),
      ).text();
      const report = await checkDockerfileWorkspaceCopies({
        dockerfilePath: dockerfile,
        dockerfileText,
        graph,
      });
      return { target, report };
    }),
  );
  for (const { target, report } of evaluated) {
    if (!report.usesWorkspaceManifests) continue;
    reports.set(target, report);
    violations.push(...report.violations);
  }
  return { reports, violations };
}

if (import.meta.main) {
  const graph = await loadWorkspaceGraph(process.cwd());
  const { reports, violations } = await inspectApplicationCopies(graph);
  if (reports.size === 0)
    throw new Error("No application Dockerfiles use workspace manifests");
  for (const violation of violations) console.error(`FAIL ${violation}`);
  if (violations.length > 0) process.exitCode = 1;
  else
    console.log(
      `Checked workspace copies in ${String(reports.size)} image targets`,
    );
}
