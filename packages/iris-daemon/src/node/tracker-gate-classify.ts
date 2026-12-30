const AI_ISSUE_RE = /^AI-\d+$/iu;
const ISSUE_TEAM_RE = /^([A-Z][A-Z0-9]*)-\d+$/iu;
const READ_ISSUE_ACTIONS = new Set(["", "list", "search", "view", "events"]);
const CATALOG_COMMANDS = new Set(["team", "state", "label", "project"]);

export type ParsedTrackerCli = {
  readonly positionals: readonly string[];
  readonly flags: ReadonlyMap<string, readonly string[]>;
  readonly bools: ReadonlySet<string>;
  readonly blockedReason: string | null;
};

export type TrackerMutationPlan = {
  readonly operation: string;
  readonly team: string;
  readonly targets: readonly string[];
  readonly destructive: boolean;
  readonly summary: string;
};

export function firstFlag(
  parsed: ParsedTrackerCli,
  flag: string,
): string | undefined {
  return parsed.flags.get(flag)?.[0];
}

export function allFlags(
  parsed: ParsedTrackerCli,
  ...names: readonly string[]
): readonly string[] {
  const out: string[] = [];
  for (const name of names) {
    const vals = parsed.flags.get(name);
    if (vals !== undefined) out.push(...vals);
  }
  return out;
}

function isAiTeam(team: string | undefined): boolean {
  return team?.trim().toUpperCase() === "AI";
}

function areAllAiIssues(targets: readonly string[]): boolean {
  return targets.length > 0 && targets.every((id) => AI_ISSUE_RE.test(id));
}

function inferTeamLabel(
  explicitTeam: string | undefined,
  targets: readonly string[],
): string {
  const trimmed = explicitTeam?.trim() ?? "";
  if (trimmed !== "") return trimmed.toUpperCase();
  for (const target of targets) {
    const team = ISSUE_TEAM_RE.exec(target.trim())?.[1]?.toUpperCase();
    if (team !== undefined && team !== "AI") return team;
  }
  return "SJ";
}

function classifyCommentCommand(
  rest: readonly string[],
): TrackerMutationPlan | "read" {
  const commentAction = (rest[1] ?? "").toLowerCase();
  const ref = rest[2] ?? "";
  if (commentAction === "list" || commentAction === "") return "read";
  if (commentAction === "add") {
    if (AI_ISSUE_RE.test(ref)) return "read";
    const team = inferTeamLabel(undefined, [ref]);
    return {
      operation: "issue comment add",
      team,
      targets: ref === "" ? [] : [ref.toUpperCase()],
      destructive: false,
      summary: `Add Tracker comment on ${ref === "" ? team : ref.toUpperCase()}`,
    };
  }
  const destructive = commentAction === "delete";
  return {
    operation: `issue comment ${commentAction}`,
    team: "SJ",
    targets: ref === "" ? [] : [ref],
    destructive,
    summary: destructive
      ? `Delete Tracker comment ${ref}`
      : `Update Tracker comment ${ref}`,
  };
}

function classifyIssueCreateOrBatch(
  parsed: ParsedTrackerCli,
  action: string,
  rest: readonly string[],
): TrackerMutationPlan | "read" | null {
  if (action === "create") {
    const teamRaw = firstFlag(parsed, "--team");
    if (isAiTeam(teamRaw)) return "read";
    const team = inferTeamLabel(teamRaw, []);
    const title = firstFlag(parsed, "--title") ?? "(untitled)";
    return {
      operation: "issue create",
      team,
      targets: [],
      destructive: false,
      summary: `Create ${team} issue: ${title.slice(0, 80)}`,
    };
  }
  if (action === "bulk-update") {
    const targets = rest.slice(1).map((id) => id.toUpperCase());
    if (areAllAiIssues(targets)) return "read";
    return {
      operation: "issue bulk-update",
      team: inferTeamLabel(undefined, targets),
      targets,
      destructive: false,
      summary: `Bulk-update ${String(targets.length)} Tracker issue(s): ${targets.slice(0, 4).join(", ")}`,
    };
  }
  if (action === "relate") {
    const targets = rest
      .slice(1, 3)
      .filter((t) => t !== "")
      .map((id) => id.toUpperCase());
    if (targets.length === 2 && areAllAiIssues(targets)) return "read";
    return {
      operation: "issue relate",
      team: inferTeamLabel(undefined, targets),
      targets,
      destructive: false,
      summary: `Relate Tracker issues ${targets.join(" -> ")}`,
    };
  }
  return null;
}

function classifyIssueCommand(
  parsed: ParsedTrackerCli,
  rest: readonly string[],
): TrackerMutationPlan | "read" {
  const action = (rest[0] ?? "").toLowerCase();
  if (READ_ISSUE_ACTIONS.has(action)) return "read";
  if (action === "comment") return classifyCommentCommand(rest);

  const batchOrCreate = classifyIssueCreateOrBatch(parsed, action, rest);
  if (batchOrCreate !== null) return batchOrCreate;

  const target = (rest[1] ?? "").toUpperCase();
  if (AI_ISSUE_RE.test(target)) return "read";
  const team = inferTeamLabel(undefined, target === "" ? [] : [target]);
  const destructive = action === "delete";
  return {
    operation: `issue ${action}`,
    team,
    targets: target === "" ? [] : [target],
    destructive,
    summary: destructive
      ? `Delete Tracker issue ${target || team}`
      : `Tracker issue ${action} ${target || team}`,
  };
}

function classifyViewCommand(
  parsed: ParsedTrackerCli,
  rest: readonly string[],
): TrackerMutationPlan | "read" {
  const sub = (rest[0] ?? "").toLowerCase();
  if (sub === "list") return "read";
  if (sub === "create") {
    const teamRaw = firstFlag(parsed, "--team");
    if (isAiTeam(teamRaw)) return "read";
    const team = inferTeamLabel(teamRaw, []);
    const name = firstFlag(parsed, "--name") ?? "(unnamed)";
    return {
      operation: "view create",
      team,
      targets: [],
      destructive: false,
      summary: `Create Tracker view "${name}" (${team})`,
    };
  }
  const target = rest[1] ?? "";
  return {
    operation: `view ${sub || "mutate"}`,
    team: "SJ",
    targets: target === "" ? [] : [target],
    destructive: sub === "delete",
    summary: `Delete Tracker view ${target}`,
  };
}

function classifyCatalogOrApiCommand(
  parsed: ParsedTrackerCli,
  cmd: string,
  rest: readonly string[],
): TrackerMutationPlan | "read" {
  const sub = (rest[0] ?? "").toLowerCase();
  if (
    CATALOG_COMMANDS.has(cmd) &&
    (sub === "list" || (cmd === "project" && sub === "view"))
  ) {
    return "read";
  }
  if (cmd === "label" && sub === "create") {
    const teamRaw = firstFlag(parsed, "--team");
    if (isAiTeam(teamRaw)) return "read";
    const team = inferTeamLabel(teamRaw, []);
    const name = firstFlag(parsed, "--name") ?? "(unnamed)";
    return {
      operation: "label create",
      team,
      targets: [],
      destructive: false,
      summary: `Create ${team} Tracker label "${name}"`,
    };
  }
  if (cmd === "api") {
    if (!parsed.bools.has("--mutation")) return "read";
    const proc = rest[0] ?? "mutation";
    return {
      operation: `api ${proc}`,
      team: "SJ",
      targets: [proc],
      destructive: proc.toLowerCase().includes("delete"),
      summary: `Run Tracker API mutation ${proc}`,
    };
  }
  return {
    operation: `${cmd} ${sub}`.trim(),
    team: "SJ",
    targets: rest,
    destructive: false,
    summary: `Run Tracker command: ${cmd} ${sub}`.trim(),
  };
}

export function classifyTopLevelTrackerCommand(
  parsed: ParsedTrackerCli,
): TrackerMutationPlan | "read" {
  const [cmdRaw = "", ...rest] = parsed.positionals;
  const cmd = cmdRaw.toLowerCase();
  if (
    cmd === "" ||
    cmd === "whoami" ||
    cmd === "help" ||
    parsed.bools.has("--help") ||
    parsed.bools.has("-h")
  ) {
    return "read";
  }
  if (cmd === "issue") return classifyIssueCommand(parsed, rest);
  if (cmd === "view") return classifyViewCommand(parsed, rest);
  return classifyCatalogOrApiCommand(parsed, cmd, rest);
}
