import {
  defaultCollisionContext,
  detectScaffoldCollisions,
  type ScaffoldCollision,
  type ScaffoldCollisionContext,
} from "./collisions.ts";
import {
  hostedFilesToCreate,
  hostedFilesToPatch,
  moduleFilesToCreate,
  moduleFilesToPatch,
  type ScaffoldPlannedFile,
} from "./file-lists.ts";
import {
  formatToolkitActivateCommand,
  formatToolkitNewCommand,
  serviceActivationConstant,
  ServiceScaffoldSpecSchema,
  TAILNET_DOMAIN,
  type ResolvedServiceScaffoldSpec,
  type ServiceScaffoldInput,
} from "./schema.ts";

export type ScaffoldPrerequisite = {
  readonly id: string;
  readonly status: "required" | "satisfied" | "info";
  readonly title: string;
  readonly detail: string;
};

export type ScaffoldEffectiveDefaults = {
  readonly kind: ResolvedServiceScaffoldSpec["kind"];
  readonly runtime: ResolvedServiceScaffoldSpec["runtime"];
  readonly database: ResolvedServiceScaffoldSpec["database"];
  readonly flags: boolean;
  readonly errors: boolean;
  readonly otel: boolean;
  readonly visibility: ResolvedServiceScaffoldSpec["visibility"];
  readonly port: number | null;
  readonly smokePort: number | null;
  readonly tailnetFqdn: string | null;
  readonly imageRef: string | null;
  readonly flagDeployment: string | null;
  readonly activationGate: string | null;
};

export type ServiceScaffoldPlan = {
  readonly spec: ResolvedServiceScaffoldSpec;
  readonly defaults: ScaffoldEffectiveDefaults;
  readonly filesToCreate: readonly ScaffoldPlannedFile[];
  readonly filesToPatch: readonly ScaffoldPlannedFile[];
  readonly collisions: readonly ScaffoldCollision[];
  readonly prerequisites: readonly ScaffoldPrerequisite[];
  readonly command: string;
  readonly activateCommand: string | null;
};

function buildPrerequisites(
  spec: ResolvedServiceScaffoldSpec,
  context: ScaffoldCollisionContext,
): ScaffoldPrerequisite[] {
  if (spec.kind === "module") {
    return [
      {
        id: "module-zero-infra",
        status: "satisfied",
        title: "No new infrastructure required",
        detail:
          "Hub modules ship inside alert-dashboard with zero new Docker images, Helm charts, Argo Applications, or Delivery registrations.",
      },
    ];
  }
  const prerequisites: ScaffoldPrerequisite[] = [];
  if (spec.visibility === "private") {
    const preProvisioned = context.pendingPrivateImages.includes(spec.name);
    prerequisites.push(
      preProvisioned
        ? {
            id: "dockerhub-private-repo",
            status: "satisfied",
            title: "Private Docker Hub repository pre-provisioned",
            detail: `"${spec.name}" is listed in pendingPrivateImages; scaffolding will reuse its image-registry.json entry and clear the pending marker.`,
          }
        : {
            id: "dockerhub-private-repo",
            status: "required",
            title: "Pre-provision private Docker Hub repository first",
            detail:
              "Before pushing the build target, add the image to packages/version-catalog/src/image-registry.json and pendingPrivateImages in scripts/checks/service-registration-exemptions.json, run `bun run --cwd packages/homelab-cdktn synth`, merge, and let tofu-dockerhub/prod create the private repository.",
          },
    );
  } else {
    prerequisites.push({
      id: "dockerhub-public-repo",
      status: "info",
      title: "Public Docker Hub repository",
      detail:
        "Public repositories do not require pre-provisioning in pendingPrivateImages; confirm public visibility is intended before publishing.",
    });
  }
  prerequisites.push({
    id: "two-phase-activation",
    status: "info",
    title: "Two-phase rollout (Prepare → Activate)",
    detail: `Preparation leaves ${serviceActivationConstant(spec.name)} = false so CI builds and publishes the image/chart without deploying. After the first image publishes on main, run \`toolkit service activate ${spec.name}\` in a follow-up PR.`,
  });
  return prerequisites;
}

function sortPlannedFiles(
  files: readonly ScaffoldPlannedFile[],
): readonly ScaffoldPlannedFile[] {
  return [...files].toSorted((a, b) => a.path.localeCompare(b.path));
}

/**
 * Deterministic dry-run plan for creating a first-party Hub module or hosted
 * service. Pure and zero-IO so it runs identically in CLI and Hub browser UI.
 */
export function buildScaffoldPlan(
  input: ServiceScaffoldInput,
  context: ScaffoldCollisionContext = defaultCollisionContext(),
): ServiceScaffoldPlan {
  const spec = ServiceScaffoldSpecSchema.parse(input);
  const collisions = detectScaffoldCollisions(spec, context);
  const filesToCreate = sortPlannedFiles(
    spec.kind === "module"
      ? moduleFilesToCreate(spec.name)
      : hostedFilesToCreate(spec),
  );
  const filesToPatch = sortPlannedFiles(
    spec.kind === "module" ? moduleFilesToPatch() : hostedFilesToPatch(spec),
  );
  const prerequisites = buildPrerequisites(spec, context);

  return {
    spec,
    defaults: {
      kind: spec.kind,
      runtime: spec.runtime,
      database: spec.database,
      flags: spec.flags,
      errors: spec.errors,
      otel: spec.otel,
      visibility: spec.visibility,
      port: spec.port ?? null,
      smokePort: spec.smokePort ?? null,
      tailnetFqdn:
        spec.host === undefined ? null : `${spec.host}.${TAILNET_DOMAIN}`,
      imageRef:
        spec.kind === "module" ? null : `docker.io/shepherdjerred/${spec.name}`,
      flagDeployment:
        spec.kind === "module" || !spec.flags ? null : `${spec.name}/prod`,
      activationGate:
        spec.kind === "module" ? null : serviceActivationConstant(spec.name),
    },
    filesToCreate,
    filesToPatch,
    collisions,
    prerequisites,
    command: formatToolkitNewCommand(spec),
    activateCommand: formatToolkitActivateCommand(spec),
  };
}

export type SafeScaffoldPlanResult =
  | { readonly ok: true; readonly plan: ServiceScaffoldPlan }
  | {
      readonly ok: false;
      readonly issues: readonly {
        readonly field: string;
        readonly message: string;
      }[];
    };

/** Non-throwing wrapper for interactive forms and CLI validation previews. */
export function safeBuildScaffoldPlan(
  input: ServiceScaffoldInput,
  context: ScaffoldCollisionContext = defaultCollisionContext(),
): SafeScaffoldPlanResult {
  const parsed = ServiceScaffoldSpecSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((issue) => ({
        field: issue.path.join(".") || "spec",
        message: issue.message,
      })),
    };
  }
  return {
    ok: true,
    plan: buildScaffoldPlan(input, context),
  };
}
