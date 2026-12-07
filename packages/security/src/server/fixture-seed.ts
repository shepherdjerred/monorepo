import type { ActorInput } from "#shared/contract.ts";
import {
  MONOREPO_FINDINGS,
  MONOREPO_LEARNINGS,
  MONOREPO_SCANS,
} from "#server/fixture-seed-findings.ts";
import { MONOREPO_SUBMODULES } from "#server/fixture-seed-submodules.ts";
import type { SecurityService } from "#server/service.ts";

const AUDITOR_ACTOR: ActorInput = {
  key: "claude-code:security-auditor",
  kind: "agent",
  name: "Security Auditor",
  metadata: { harness: "claude-code", model: "claude-sonnet-4" },
};

const HUMAN_ACTOR: ActorInput = {
  key: "human:jerred",
  kind: "human",
  name: "Jerred",
};

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export type SeedClockOptions = {
  readonly now: Date;
  readonly setClock: (value: Date) => void;
};

async function connectDefaultChain(
  service: SecurityService,
  pointIds: readonly string[],
): Promise<void> {
  const entryId = pointIds[0];
  const trustId = pointIds[3];
  const authId = pointIds[5];
  const sinkId = pointIds[7];
  if (entryId !== undefined && trustId !== undefined) {
    await service.connectPoints({
      actor: AUDITOR_ACTOR,
      projectSlug: "monorepo",
      fromPointId: entryId,
      toPointId: trustId,
      relation: "flows_to",
      note: "Incoming request headers and body enter trust boundary.",
    });
  }
  if (trustId !== undefined && authId !== undefined) {
    await service.connectPoints({
      actor: AUDITOR_ACTOR,
      projectSlug: "monorepo",
      fromPointId: trustId,
      toPointId: authId,
      relation: "enforces",
      note: "Parsed identity and payload checked by access control.",
    });
  }
  if (authId !== undefined && sinkId !== undefined) {
    await service.connectPoints({
      actor: AUDITOR_ACTOR,
      projectSlug: "monorepo",
      fromPointId: authId,
      toPointId: sinkId,
      relation: "guards",
      note: "Authorized requests reach persistence sink.",
    });
  }
}

async function seedMonorepoSubmodules(
  service: SecurityService,
  options: SeedClockOptions,
): Promise<Map<string, string[]>> {
  const { now, setClock } = options;
  const pointsBySubmodule = new Map<string, string[]>();

  for (const sub of MONOREPO_SUBMODULES) {
    setClock(new Date(now.getTime() - (110 - sub.sortOrder) * HOUR_MS));
    await service.upsertSubmodule({
      actor: AUDITOR_ACTOR,
      projectSlug: "monorepo",
      slug: sub.slug,
      name: sub.name,
      description: sub.description,
      exposure: sub.exposure,
      pathGlobs: [...sub.pathGlobs],
      sortOrder: sub.sortOrder,
    });

    const createdPoints = await service.upsertPoints({
      actor: AUDITOR_ACTOR,
      projectSlug: "monorepo",
      points: sub.pointSpecs.map((spec) => ({
        submoduleSlug: sub.slug,
        submoduleName: sub.name,
        lane: spec.lane,
        title: spec.title,
        description: spec.description,
        filePath: spec.file,
        symbol: spec.symbol,
        lineStart: spec.lineStart,
        lineEnd: spec.lineStart + 35,
        status: spec.status,
        verifiedCommit: spec.status === "verified" ? "d4e5f6a1b2c3" : null,
        notes:
          spec.status === "stale"
            ? "[stale] File changed in recent refactor; needs re-verification."
            : "",
      })),
    });

    const pointIds = createdPoints.map((point) => point.id);
    pointsBySubmodule.set(sub.slug, pointIds);
    await connectDefaultChain(service, pointIds);
  }
  return pointsBySubmodule;
}

async function seedMonorepoScans(
  service: SecurityService,
  options: SeedClockOptions,
): Promise<string[]> {
  const { now, setClock } = options;
  const scanIds: string[] = [];
  for (const scan of MONOREPO_SCANS) {
    const started = new Date(now.getTime() - scan.offsetHours * HOUR_MS);
    const finished = new Date(
      started.getTime() + scan.durationMinutes * MINUTE_MS,
    );
    setClock(finished);
    const logged = await service.logScan({
      actor: AUDITOR_ACTOR,
      projectSlug: "monorepo",
      kind: scan.kind,
      title: scan.title,
      commit: scan.commit,
      ...(scan.prNumber === undefined ? {} : { prNumber: scan.prNumber }),
      scope: scan.scope,
      summary: scan.summary,
      stats: scan.stats,
      startedAt: started.toISOString(),
      finishedAt: finished.toISOString(),
    });
    scanIds.push(logged.id);
  }
  return scanIds;
}

async function seedMonorepoFindingsAndLearnings(
  service: SecurityService,
  options: SeedClockOptions,
  pointsBySubmodule: ReadonlyMap<string, readonly string[]>,
  scanIds: readonly string[],
): Promise<void> {
  const { now, setClock } = options;
  for (const [index, finding] of MONOREPO_FINDINGS.entries()) {
    setClock(new Date(now.getTime() - (36 - index * 2) * HOUR_MS));
    const subPoints = pointsBySubmodule.get(finding.submoduleSlug) ?? [];
    const linkedId = subPoints[finding.pointIndexInSubmodule];
    const scanId =
      finding.scanIndex === undefined
        ? null
        : (scanIds[finding.scanIndex] ?? null);
    await service.upsertFinding({
      actor: AUDITOR_ACTOR,
      projectSlug: "monorepo",
      submoduleSlug: finding.submoduleSlug,
      scanId,
      fingerprint: finding.fingerprint,
      title: finding.title,
      severity: finding.severity,
      category: finding.category,
      cwe: finding.cwe,
      impact: finding.impact,
      description: finding.description,
      reproduction: finding.reproduction,
      reproductionStatus: finding.reproductionStatus,
      status: finding.status,
      commit: "d4e5f6a1b2c3",
      ...(finding.trackerIssueKey === undefined
        ? {}
        : { trackerIssueKey: finding.trackerIssueKey }),
      pointIds: linkedId === undefined ? [] : [linkedId],
    });
  }

  for (const [index, learning] of MONOREPO_LEARNINGS.entries()) {
    setClock(new Date(now.getTime() - (18 - index * 2) * HOUR_MS));
    await service.upsertLearning({
      actor: HUMAN_ACTOR,
      projectSlug: "monorepo",
      ...(learning.submoduleSlug === undefined
        ? {}
        : { submoduleSlug: learning.submoduleSlug }),
      title: learning.title,
      body: learning.body,
      tags: [...learning.tags],
    });
  }
}

async function seedMonorepoProject(
  service: SecurityService,
  options: SeedClockOptions,
): Promise<void> {
  options.setClock(new Date(options.now.getTime() - 120 * HOUR_MS));
  await service.upsertProject({
    actor: HUMAN_ACTOR,
    slug: "monorepo",
    name: "shepherdjerred/monorepo",
    repoUrl: "https://github.com/shepherdjerred/monorepo",
    defaultBranch: "main",
    description:
      "Production personal homelab monorepo — web apps, Hub modules, Temporal workers, CLI toolkit, and Kubernetes IaC.",
  });

  const pointsBySubmodule = await seedMonorepoSubmodules(service, options);
  const scanIds = await seedMonorepoScans(service, options);
  await seedMonorepoFindingsAndLearnings(
    service,
    options,
    pointsBySubmodule,
    scanIds,
  );
}

async function seedDotfilesProject(
  service: SecurityService,
  options: SeedClockOptions,
): Promise<void> {
  const { now, setClock } = options;
  setClock(new Date(now.getTime() - 72 * HOUR_MS));

  await service.upsertProject({
    actor: HUMAN_ACTOR,
    slug: "dotfiles",
    name: "shepherdjerred/dotfiles",
    repoUrl: "https://github.com/shepherdjerred/dotfiles",
    defaultBranch: "main",
    description:
      "Chezmoi workstation dotfiles, shell helpers, and SSH configuration.",
  });

  await service.upsertSubmodule({
    actor: AUDITOR_ACTOR,
    projectSlug: "dotfiles",
    slug: "chezmoi-scripts",
    name: "Chezmoi Run Scripts",
    description:
      "Bootstrap and apply lifecycle scripts executed on workstations.",
    exposure: "local",
    pathGlobs: ["home/run_*.sh.tmpl"],
    sortOrder: 0,
  });

  await service.upsertSubmodule({
    actor: AUDITOR_ACTOR,
    projectSlug: "dotfiles",
    slug: "ssh-and-gpg",
    name: "SSH & GPG Config",
    description:
      "Client SSH defaults, Tailscale SSH match blocks, and commit signing.",
    exposure: "local",
    pathGlobs: ["home/private_dot_ssh/**"],
    sortOrder: 1,
  });

  const created = await service.upsertPoints({
    actor: AUDITOR_ACTOR,
    projectSlug: "dotfiles",
    points: [
      {
        submoduleSlug: "chezmoi-scripts",
        lane: "entry_point",
        title: "Workstation install entrypoint",
        filePath: "install_macos.sh",
        symbol: "main",
        lineStart: 10,
        status: "verified",
        verifiedCommit: "e5f6a1b2c3d4",
      },
      {
        submoduleSlug: "chezmoi-scripts",
        lane: "trust_boundary",
        title: "1Password template secret lookup",
        filePath: "home/.chezmoi.toml.tmpl",
        symbol: "onepasswordRead",
        lineStart: 14,
        status: "verified",
        verifiedCommit: "e5f6a1b2c3d4",
      },
      {
        submoduleSlug: "chezmoi-scripts",
        lane: "sink",
        title: "Brewfile package installation sink",
        filePath: "home/run_onchange_brew.sh.tmpl",
        symbol: "brewBundle",
        lineStart: 22,
        status: "stale",
        notes: "[stale] Updated brew manifest pins.",
      },
      {
        submoduleSlug: "chezmoi-scripts",
        lane: "security_config",
        title: "Shell history secret ignore patterns",
        filePath: "home/dot_config/fish/config.fish",
        symbol: "fish_history_ignore",
        lineStart: 5,
        status: "verified",
        verifiedCommit: "e5f6a1b2c3d4",
      },
      {
        submoduleSlug: "ssh-and-gpg",
        lane: "access_control",
        title: "SSH agent forwarding disabled by default",
        filePath: "home/private_dot_ssh/config.tmpl",
        symbol: "Host *",
        lineStart: 1,
        status: "verified",
        verifiedCommit: "e5f6a1b2c3d4",
      },
      {
        submoduleSlug: "ssh-and-gpg",
        lane: "security_config",
        title: "StrictHostKeyChecking enforcement",
        filePath: "home/private_dot_ssh/config.tmpl",
        symbol: "StrictHostKeyChecking",
        lineStart: 12,
        status: "unverified",
      },
    ],
  });

  const scan = await service.logScan({
    actor: AUDITOR_ACTOR,
    projectSlug: "dotfiles",
    kind: "full-audit",
    title: "Dotfiles Secret Hygiene & SSH Audit",
    commit: "e5f6a1b2c3d4",
    scope: "home/private_dot_ssh, home/run_*.sh.tmpl",
    summary: "Verified SSH defaults and 1Password template lookups.",
    stats: { pointsMapped: 6, verified: 4 },
    startedAt: new Date(now.getTime() - 30 * HOUR_MS).toISOString(),
    finishedAt: new Date(now.getTime() - 29 * HOUR_MS).toISOString(),
  });

  const firstPoint = created[2];
  await service.upsertFinding({
    actor: AUDITOR_ACTOR,
    projectSlug: "dotfiles",
    submoduleSlug: "chezmoi-scripts",
    scanId: scan.id,
    fingerprint: "dotfiles:curl-pipe-installer",
    title: "Unpinned remote script checksum in optional workstation helper",
    severity: "low",
    category: "supply-chain",
    cwe: "CWE-494",
    impact:
      "Relies solely on TLS without SHA-256 verification during fresh bootstrap.",
    description:
      "Optional bootstrap helper downloads a release script without verifying a pinned digest.",
    reproduction: "Inspect `home/run_onchange_brew.sh.tmpl` lines 22-35.",
    reproductionStatus: "ready",
    status: "open",
    pointIds: firstPoint === undefined ? [] : [firstPoint.id],
  });

  await service.upsertLearning({
    actor: HUMAN_ACTOR,
    projectSlug: "dotfiles",
    submoduleSlug: "ssh-and-gpg",
    title: "Keep ForwardAgent off globally in SSH config",
    body: "Agent forwarding should only ever be enabled per-host when strictly required, never under `Host *`.",
    tags: ["ssh", "workstation"],
  });
}

export async function seedFixtureSecurityData(
  service: SecurityService,
  options: SeedClockOptions,
): Promise<void> {
  await seedMonorepoProject(service, options);
  await seedDotfilesProject(service, options);
}
