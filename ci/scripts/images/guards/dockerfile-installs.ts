import { type DockerfileStage, stageCommands } from "./dockerfile-commands.ts";

// A shell command may prefix bun with environment assignments. Only scan
// arguments after the command, never a filter in an assignment or another RUN.
const BUN_INSTALL =
  /^(?:[a-z_]\w*=(?:'[^']*'|"[^"]*"|[^\s'"]*)\s+)*bun\s+install(?:\s|$)/iu;

export type BuildStart = {
  owner: DockerfileStage;
  index: number;
  command: string;
};

export function parseStageInstallFilters(
  stage: DockerfileStage,
  before?: BuildStart,
): string[] {
  const filters: string[] = [];
  for (const { command, index } of stageCommands([stage])) {
    if (
      before?.owner === stage &&
      before.index === index &&
      before.command === command
    )
      break;
    const install = BUN_INSTALL.exec(command);
    if (install === null) continue;
    for (const match of command
      .slice(install[0].length)
      .matchAll(/(?:^|\s)--filter(?:\s+|=)(?:'([^']+)'|"([^"]+)"|(\S+))/gu)) {
      const value = match[1] ?? match[2] ?? match[3];
      if (value !== undefined) filters.push(value);
    }
  }
  return filters;
}

// Runtime setup scripts can use the production install copied into /app.
// Copying a single artifact from another stage does not inherit its install.
const PRODUCTION_INSTALL_COPY =
  /^COPY\s+--from=prod-deps\s+(?:--exclude=(?:package\.json|bun\.lock|bunfig\.toml|patches)\s+)*\/app\/?\s+\/app\/?$/iu;

export function buildInstall(
  lineage: readonly DockerfileStage[],
  stagesByName: ReadonlyMap<string, DockerfileStage>,
  first: BuildStart,
) {
  for (const stage of lineage.toReversed()) {
    const filters = parseStageInstallFilters(stage, first);
    if (filters.length > 0) return { filters, mode: "build" } as const;
    const lines =
      stage === first.owner ? stage.lines.slice(0, first.index) : stage.lines;
    if (lines.some((line) => PRODUCTION_INSTALL_COPY.test(line))) {
      const prod = stagesByName.get("prod-deps");
      if (prod !== undefined)
        return {
          filters: parseStageInstallFilters(prod),
          mode: "prod",
        } as const;
    }
  }
  return { filters: [], mode: "build" } as const;
}
