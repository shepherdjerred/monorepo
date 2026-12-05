import { Scalar, parseDocument, stringify, visit } from "yaml";
import { sharedCacheEnvironment } from "#src/pipeline/cache.ts";
import {
  SOURCE_CACHE_PATH,
  SOURCE_CACHE_CONTROL,
  SOURCE_CACHE_CONTROL_PATH,
  SOURCE_CACHE_PREPARATION_IMAGE,
  ORDINARY_CLONE_IMAGE,
} from "#src/pipeline/source-cache.ts";
import { CHECKOUT_TIER, LIGHT_TIER } from "#src/pipeline/tiers.ts";
import type {
  CiCommandStep,
  CiStep,
  ResourceTier,
} from "#src/pipeline/model.ts";
import { GOLDEN_MARKER } from "#src/checkout/golden.ts";
import { WORKSPACE_SEEDS } from "#src/pipeline/performance.ts";
import { onRamWorkspace } from "#src/pipeline/routing.ts";
import { ramScratchProfile } from "./ram-scratch.ts";

/**
 * The checkout container's tier: the largest pod a workflow runs before its
 * step, since the ownership containers around it stay light. `dump-steps.ts`
 * records it on every workflow that clones, so the admission check sizes a
 * reserve that holds a whole workflow, not only its step.
 */
export const WORKFLOW_CHECKOUT_TIER: ResourceTier = { ...CHECKOUT_TIER };

/**
 * Node the CI step pods run on, and the taint they must tolerate to get there.
 *
 * CI never falls back onto the production node. If the CI node is down,
 * steps stay pending rather than displacing production workloads.
 */
const CI_NODE_SELECTOR = { "kubernetes.io/hostname": "liskov" } as const;
const CI_TOLERATION = {
  key: "ci",
  operator: "Equal",
  value: "only",
  effect: "NoSchedule",
} as const;

/** Tokenless identity for step pods — no Kubernetes API access. */
const STEP_SERVICE_ACCOUNT = "woodpecker-job";

/**
 * Which agent may run this workflow.
 *
 * Woodpecker schedules a workflow onto any agent satisfying every label the
 * workflow asks for, so a workflow that asks for nothing is eligible for every
 * agent — including the Mac, whose `local` backend runs commands directly on
 * the host as the logged-in user with no container around them. Declaring the
 * label only on the macOS lanes was therefore half a guard: it kept mac work
 * off Linux, and did nothing to keep Linux work off the Mac.
 *
 * `backend` rather than `platform` because it names the property that actually
 * matters — container versus host shell — instead of coupling every workflow
 * to the CI node's architecture. Every agent advertises it automatically from
 * its engine name, so neither agent needs configuring to make this work.
 */
function agentLabels(step: CiStep): Record<string, string> {
  return {
    backend: step.backend === "local" ? "local" : "kubernetes",
    ...step.agentLabels,
  };
}

/**
 * Pod metadata the CI I/O telemetry attributes cgroup counters through.
 *
 * Woodpecker names step pods `wp-<ulid>`, which carries no information about
 * WHICH step ran, so the pipeline stamps its own identity instead.
 *
 * Commit plus step key, rather than a pipeline number: the configuration
 * extension generates this YAML while the pipeline record is still being
 * created, and the `number` field in that request is not yet meaningful. A
 * commit and a step key do identify a job — except across a retry or a
 * push/pull_request pair on the same commit, where two pods can carry the same
 * pair. That is not silently wrong: the reporter's integrity check already
 * fails loudly when more than one pod maps to a job, so the ambiguity surfaces
 * as a refusal to report rather than as misattributed bytes.
 *
 * Branch is an annotation, not a label: branch names contain `/`, which is not
 * a legal label value.
 *
 * These keys are load-bearing outside this package. Their counterparts are the
 * kube-state-metrics allowlist in the homelab observability values and the
 * recording rules in `resources/monitoring/monitoring/rules/woodpecker.ts`,
 * which join on the flattened forms (`label_ci_sjer_red_step_key`,
 * `annotation_ci_sjer_red_branch`). Changing one without the others silently
 * empties the join.
 */
const POD_STEP_KEY_LABEL = "ci.sjer.red/step-key";
const POD_COMMIT_LABEL = "ci.sjer.red/commit";
const POD_BRANCH_ANNOTATION = "ci.sjer.red/branch";
const POD_PIPELINE_URL_ANNOTATION = "ci.sjer.red/pipeline-url";

type SourceCache = NonNullable<CiStep["sourceCache"]>;
function cloneEnvironment(cache: SourceCache) {
  return {
    CI_SOURCE_CACHE_COLD: String(cache.cold === true),
    CI_SOURCE_CACHE_TIER: cache.tier,
    CI_SOURCE_INCREMENTAL: String(cache.incremental === true),
    ...(cache.gradle === undefined
      ? {}
      : { CI_GRADLE_SEED_IMAGE: cache.gradle.image }),
    ...(cache.prepared === undefined
      ? {}
      : {
          CI_PREPARED_PROFILE: cache.prepared.profile,
          CI_PREPARED_IMAGE: cache.prepared.image,
        }),
  };
}
function seedLock(cache: SourceCache) {
  return cache.prepared === undefined && cache.gradle === undefined
    ? ""
    : `flock -s ${SOURCE_CACHE_CONTROL_PATH}/seeds.lock `;
}
function seedVolumes(cache: SourceCache) {
  return cache.prepared === undefined && cache.gradle === undefined
    ? []
    : [`${WORKSPACE_SEEDS.claim}:${WORKSPACE_SEEDS.path}`];
}

/** Identity of the pipeline being generated, stamped onto every step pod. */
export type PipelineIdentity = {
  /**
   * The commit every workflow checks out. A pinned maintenance or extended
   * request checks out its declared source instead of the tip Woodpecker
   * started, so command containers receive this as `CI_COMMIT_SHA`.
   */
  readonly commit: string;
  readonly branch: string;
  /** Forge URL for the commit this pipeline is building. */
  readonly linkUrl: string;
  readonly event: string;
};

/**
 * The Woodpecker workflow timeout, in minutes.
 *
 * Woodpecker kills a whole workflow at its repository's timeout, whatever the
 * step's own budget says, so every step's worst case -- its timeout times its
 * attempts -- has to fit inside it with room for the clone. The server sets
 * this as both the default and the maximum
 * (`resources/woodpecker/index.ts` in the homelab cdk8s package); a repository
 * activated before that keeps the value it was activated with until its
 * settings are changed.
 */
export const WORKFLOW_TIMEOUT_MINUTES = 270;

/**
 * GNU timeout on the Mac, where macOS ships none. Homebrew's coreutils
 * installs it under a `g` prefix; `mac-ci/bootstrap.sh` provisions it. The path
 * is absolute because this runs before `macos-native-env.sh` puts Homebrew on
 * PATH.
 */
const MACOS_TIMEOUT = "/opt/homebrew/bin/gtimeout";

/**
 * Wrap a step's commands so they inherit the guarantees Woodpecker's step
 * schema does not provide.
 *
 * Woodpecker has neither a per-step timeout nor step retries, so both are
 * expressed in the shell instead of declaratively. `timeout` bounds each
 * attempt rather than the whole loop, so a hung attempt cannot consume the
 * budget for the rest; the pipeline-level timeout remains the outer backstop.
 */
export function wrapCommands(step: CiStep): string[] {
  const seconds = step.timeoutMinutes * 60;
  // Historical 2.0.0-17xxx charts and images already exist. Woodpecker's
  // pipeline counter starts near zero, so release versions need a new range.
  const body = [
    'export CI_RELEASE_NUMBER="$((1000000 + CI_PIPELINE_NUMBER))"',
    ...step.commands,
  ].join("\n");
  const timeout = step.backend === "local" ? MACOS_TIMEOUT : "timeout";
  const shell = step.shell ?? "bash";
  const shellOptions = shell === "bash" ? "-euo pipefail" : "-eu";
  // Some build tools keep children alive after timeout sends SIGTERM. Escalate
  // after a short cleanup window so one wedged process tree cannot occupy a CI
  // runner until the workflow-wide timeout.
  const attemptScript = `${timeout} -k 30s ${seconds.toString()}s ${shell} ${shellOptions} -c ${shellQuote(body)}`;

  if (step.retries === undefined || step.retries <= 1) {
    return [attemptScript];
  }

  // A plain `for` loop rather than a helper binary: the CI image is shared
  // with developer machines and should not need extra tooling to run a step.
  return [
    [
      `for attempt in $(seq 1 ${step.retries.toString()}); do`,
      `  if ${attemptScript}; then exit 0; fi`,
      `  echo "attempt $attempt of ${step.retries.toString()} failed" >&2`,
      "done",
      "exit 1",
    ].join("\n"),
  ];
}

/** Explains a RAM workspace step that ran out of space; in the checkout. */
export const RAM_WORKSPACE_ENOSPC_SCRIPT = "ci/scripts/ram-workspace-enospc.sh";

/**
 * The first command of every container in a workflow routed to a RAM
 * workspace agent.
 *
 * Woodpecker runs a container's commands as one `sh -e` script from the
 * checkout, so this EXIT trap sees the status the container exits with, after
 * the step's own timeout and retries. On failure it lets the script say when
 * the RAM workspace was out of space, then exits with the original status.
 * The explanation never decides that status: `set +e` keeps `sh -e` from
 * exiting with the script's own status inside the trap, and the explicit
 * `exit` restores the step's. A checkout older than the script has nothing to
 * run, and the step fails as it would have.
 */
export const RAM_WORKSPACE_ENOSPC_TRAP = `trap 'ci_step_status=$?; set +e; if [ "$ci_step_status" -ne 0 ] && [ -f ${RAM_WORKSPACE_ENOSPC_SCRIPT} ]; then sh ${RAM_WORKSPACE_ENOSPC_SCRIPT} "$ci_step_status"; fi; exit "$ci_step_status"' EXIT`;

/** Single-quote a string for POSIX sh, escaping embedded single quotes. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

function resources(tier: ResourceTier): Record<string, unknown> {
  return {
    requests: {
      cpu: tier.cpuRequest,
      memory: tier.memoryRequest,
      "ephemeral-storage": tier.ephemeralStorageRequest,
    },
    limits: {
      cpu: tier.cpuLimit,
      memory: tier.memoryLimit,
      "ephemeral-storage": tier.ephemeralStorageLimit,
    },
  };
}

/** Admission mounts tmpfs only for a known lane profile; any other key is a bug. */
function scratchLabel(stepKey: string): Record<string, string> {
  const profile = ramScratchProfile(stepKey);
  if (profile === undefined)
    throw new Error(`No RAM scratch profile for step ${stepKey}`);
  return { [profile.label]: profile.profile };
}

/**
 * Pod shape shared by a clone, step and its services.
 *
 * Services are separate pods, and Woodpecker gives them nothing a step
 * declares: without their own requests they would be invisible to Kueue and
 * the scheduler, and without the labels, to the telemetry and network policy
 * that select CI pods.
 */
function podOptions(
  step: CiStep,
  identity: PipelineIdentity,
  tier: ResourceTier,
  ramScratch = false,
): Record<string, unknown> {
  return {
    resources: resources(tier),
    nodeSelector: CI_NODE_SELECTOR,
    tolerations: [CI_TOLERATION],
    serviceAccountName: STEP_SERVICE_ACCOUNT,
    labels: {
      [POD_STEP_KEY_LABEL]: step.key,
      [POD_COMMIT_LABEL]: identity.commit,
      ...(ramScratch ? scratchLabel(step.key) : {}),
    },
    annotations: {
      [POD_BRANCH_ANNOTATION]: identity.branch,
      "ci.sjer.red/event":
        identity.event === "pull_request_metadata"
          ? "pull_request"
          : identity.event,
      [POD_PIPELINE_URL_ANNOTATION]: identity.linkUrl,
    },
  };
}

function backendOptions(
  step: CiStep,
  identity: PipelineIdentity,
): Record<string, unknown> {
  const secrets = (step.secrets ?? []).map((grant) => ({
    name: grant.secret,
    key: grant.key,
    target: { env: grant.env },
  }));

  return {
    kubernetes: {
      ...podOptions(step, identity, step.resources, step.ramScratch === true),
      ...(secrets.length > 0 ? { secrets } : {}),
    },
  };
}

/** Emit one container with only its own credentials and resource bounds. */
function emitCommand(
  command: CiCommandStep,
  backend: CiStep["backend"],
  identity: PipelineIdentity,
  ramWorkspace: boolean,
): Record<string, unknown> {
  const step: CiStep = {
    ...command,
    label: command.key,
    ...(backend === undefined ? {} : { backend }),
  };
  return {
    name: step.key,
    image: step.image,
    commands: [
      ...(ramWorkspace ? [RAM_WORKSPACE_ENOSPC_TRAP] : []),
      ...wrapCommands(step),
    ],
    ...(step.runAfterFailure === true
      ? { when: [{ status: ["success", "failure"] }] }
      : {}),
    environment: {
      ...step.environment,
      ...sharedCacheEnvironment(step.volumes),
      // Woodpecker sets `CI_COMMIT_SHA` to the commit it started, which for a
      // pinned manual request is main's tip rather than the checkout. Step
      // environment overrides it, so every build, pin and diagnostic reports
      // the commit the workflow actually checked out.
      CI_COMMIT_SHA: identity.commit,
    },
    ...(step.volumes === undefined || step.volumes.length === 0
      ? {}
      : {
          volumes: step.volumes.map(
            (volume) => `${volume.claim}:${volume.path}`,
          ),
        }),
    ...(step.allowFailure === true ? { failure: "ignore" } : {}),
    ...(step.backend === "local"
      ? {}
      : { backend_options: backendOptions(step, identity) }),
  };
}

function finalizeCloneStep(
  step: CiStep,
  identity: PipelineIdentity,
): Record<string, unknown> {
  return {
    name: "finalize-clone",
    image: SOURCE_CACHE_PREPARATION_IMAGE,
    // Build images run as root. Git checks the owners of both the worktree and
    // its Git directory before allowing later fetches. Transfer only those
    // private roots; cached objects stay under UID 1000 and this container
    // cannot mount the source cache.
    commands: ["test -d .git", "test ! -L .git", "chown 0:0 . .git"],
    backend_options: {
      kubernetes: {
        ...podOptions(step, identity, LIGHT_TIER),
        securityContext: {
          runAsUser: 0,
          runAsGroup: 0,
          allowPrivilegeEscalation: false,
        },
      },
    },
  };
}

function ordinaryCloneConfiguration(
  step: CiStep,
  identity: PipelineIdentity,
): Record<string, unknown> {
  if (step.skipClone === true || step.backend === "local") return {};
  return {
    // Match Woodpecker's native Git plugin settings while declaring the pod
    // metadata that its implicit clone cannot inherit.
    clone: [
      {
        // A workspace may be a golden clone (workspace-clone-policy.ts in
        // homelab) owned by UID 1000; the Git plugin expects an empty directory
        // and build containers run as root. Deleting the clone's files writes
        // nothing back to the pool.
        name: "clear-golden",
        image: SOURCE_CACHE_PREPARATION_IMAGE,
        commands: [
          `if [ -e ${GOLDEN_MARKER} ]; then find . -mindepth 1 -maxdepth 1 -exec rm -rf {} +; fi`,
          "chown 0:0 .",
        ],
        backend_options: {
          kubernetes: {
            ...podOptions(step, identity, LIGHT_TIER),
            securityContext: {
              runAsUser: 0,
              runAsGroup: 0,
              allowPrivilegeEscalation: false,
            },
          },
        },
      },
      {
        name: "clone",
        image: ORDINARY_CLONE_IMAGE,
        settings: {
          depth: 0,
          partial: false,
          ...(identity.event === "tag" ? { tags: true } : {}),
        },
        backend_options: {
          kubernetes: podOptions(step, identity, WORKFLOW_CHECKOUT_TIER),
        },
      },
      finalizeCloneStep(step, identity),
    ],
  };
}

/**
 * Render a selected workflow, optionally with sequential command containers
 * sharing one checkout. No container receives another container's grants.
 * Selection has already closed dependencies; adding path conditions here
 * could strand dependents. Only completion runs after a failed prerequisite.
 */
export function emitWorkflow(step: CiStep, identity: PipelineIdentity): string {
  if (step.sourceCache !== undefined && !/^[a-f\d]{40}$/u.test(identity.commit))
    throw new Error("Source cache requires an exact Git commit SHA");
  const commands = [step, ...(step.orderedSteps ?? [])];
  if (
    new Set(commands.map((command) => command.key)).size !== commands.length
  ) {
    throw new Error(`Duplicate container names in workflow ${step.key}`);
  }
  const commandBudget = commands.reduce(
    (total, command) =>
      total + (command.timeoutMinutes + 0.5) * (command.retries ?? 1),
    0,
  );
  if (commandBudget + 5 > WORKFLOW_TIMEOUT_MINUTES) {
    throw new Error(`Command timeouts exceed workflow budget for ${step.key}`);
  }
  const workflow: Record<string, unknown> = {
    // Checkout-free workflows run trusted code from their image. Woodpecker's
    // startup script still creates its working directory before our commands.
    // Use the existing mount root so a non-root image need not create a checkout
    // directory on the fresh, root-owned RWX workspace volume.
    ...(step.skipClone === true
      ? { workspace: { base: "/woodpecker", path: "." } }
      : {}),
    steps: commands.map((command) =>
      emitCommand(command, step.backend, identity, onRamWorkspace(step)),
    ),
    ...(step.services === undefined || step.services.length === 0
      ? {}
      : {
          services: step.services.map((service) => ({
            name: service.name,
            image: service.image,
            ...(service.entrypoint === undefined
              ? {}
              : { entrypoint: [...service.entrypoint] }),
            ...(service.commands === undefined
              ? {}
              : { commands: [...service.commands] }),
            ...(service.environment === undefined
              ? {}
              : { environment: { ...service.environment } }),
            // Services hold no grants: nothing they run needs a credential.
            backend_options: {
              kubernetes: podOptions(step, identity, service.resources),
            },
          })),
        }),
    ...(step.dependsOn === undefined || step.dependsOn.length === 0
      ? {}
      : { depends_on: [...step.dependsOn] }),
    ...(step.skipClone === true ? { skip_clone: true } : {}),
    ...(step.sourceCache === undefined
      ? ordinaryCloneConfiguration(step, identity)
      : {
          clone: [
            {
              name: "prepare-clone",
              image: SOURCE_CACHE_PREPARATION_IMAGE,
              // The ZFS driver does not apply fsGroup to RWX claims. Only the
              // empty workspace and mounted cache roots need ownership setup;
              // traversing cached objects would serialize every warm checkout.
              // A golden clone's Git directory was last owned by root, and the
              // non-root helper updates it in place.
              commands: [
                `chown 1000:1000 . ${SOURCE_CACHE_PATH} ${SOURCE_CACHE_CONTROL_PATH}`,
                `if [ -e ${GOLDEN_MARKER} ]; then chown -R 1000:1000 .git; fi`,
              ],
              volumes: [
                `${step.sourceCache.claim}:${SOURCE_CACHE_PATH}`,
                `${SOURCE_CACHE_CONTROL}:${SOURCE_CACHE_CONTROL_PATH}`,
              ],
              backend_options: {
                kubernetes: {
                  ...podOptions(step, identity, LIGHT_TIER),
                  // BusyBox's image user initializes fresh root-owned volumes.
                  // This pod executes no repository code and has no API token.
                  securityContext: { allowPrivilegeEscalation: false },
                },
              },
            },
            {
              name: "clone",
              image: step.sourceCache.image,
              environment: cloneEnvironment(step.sourceCache),
              commands: [
                `mkdir -p ${SOURCE_CACHE_CONTROL_PATH}`,
                `flock -s ${SOURCE_CACHE_CONTROL_PATH}/gc.lock ${seedLock(step.sourceCache)}bash /app/packages/woodpecker-config-extension/src/checkout/checkout.sh ${SOURCE_CACHE_PATH} ${SOURCE_CACHE_CONTROL_PATH} ${identity.commit}`,
              ],
              volumes: [
                `${step.sourceCache.claim}:${SOURCE_CACHE_PATH}`,
                `${SOURCE_CACHE_CONTROL}:${SOURCE_CACHE_CONTROL_PATH}`,
                ...seedVolumes(step.sourceCache),
              ],
              backend_options: {
                kubernetes: {
                  ...podOptions(step, identity, WORKFLOW_CHECKOUT_TIER),
                  securityContext: {
                    // Ownership was prepared before the non-root helper starts.
                    runAsUser: 1000,
                    runAsGroup: 1000,
                    runAsNonRoot: true,
                    fsGroup: 1000,
                    fsGroupChangePolicy: "OnRootMismatch",
                    allowPrivilegeEscalation: false,
                  },
                },
              },
            },
            finalizeCloneStep(step, identity),
          ],
        }),
    ...(step.runOnFailure === true
      ? { when: [{ status: ["success", "failure"] }] }
      : {}),
    labels: agentLabels(step),
    ...(step.concurrency === undefined
      ? {}
      : {
          concurrency: {
            limit: step.concurrency.limit,
            ...(step.concurrency.group === undefined
              ? {}
              : { group: step.concurrency.group }),
          },
        }),
  };

  return escapeSubstitution(stringifyWithoutEscapes(workflow));
}

/**
 * Serialize with no YAML escape sequences, so Woodpecker reads the same values
 * from the text before and after its substitution.
 *
 * Woodpecker compiles the substituted text but lints the raw text, and both
 * parses must succeed. Escapes live only in double-quoted scalars, where the
 * doubled `\"` that {@link escapeSubstitution} leaves in the raw text ends the
 * scalar early. Single-quoted, plain and block scalars read every backslash
 * literally, so preferring single quotes keeps both texts valid. The library
 * still forces double quotes for control characters and whitespace around a
 * newline; such a value fails here rather than at pipeline compile time.
 */
function stringifyWithoutEscapes(workflow: unknown): string {
  const yaml = stringify(workflow, { lineWidth: 0, singleQuote: true });
  visit(parseDocument(yaml), {
    Scalar(_key, node) {
      if (node.type === Scalar.QUOTE_DOUBLE) {
        throw new Error(
          `Workflow value needs a YAML escape sequence: ${JSON.stringify(node.value)}`,
        );
      }
    },
  });
  return yaml;
}

/**
 * Double every `$` and `\` so Woodpecker's substitution hands back exactly
 * what was emitted.
 *
 * Woodpecker runs every configuration -- extension-served ones included --
 * through envsubst before parsing it. That rewrites any braced `${NAME}`,
 * blanking names it does not know, and rejects bash forms such as
 * `"${array[@]}"` outright, failing the whole pipeline at compile time. It
 * also unescapes `\\` and `\/`. None of the emitted text is a Woodpecker
 * template: steps read `CI_*` from their environment at run time. envsubst
 * collapses `$$` and `\\` pairwise, so doubling is exact rather than a guess
 * about which forms it would have touched. The doubled raw text is still valid
 * YAML for Woodpecker's linter only because it contains no escape sequences.
 */
export function escapeSubstitution(yaml: string): string {
  return yaml.replaceAll(/[$\\]/gu, (character) => character.repeat(2));
}

export function emitWorkflows(
  steps: readonly CiStep[],
  identity: PipelineIdentity,
): { name: string; data: string }[] {
  return steps.map((step) => ({
    name: `.woodpecker/${step.key}.yaml`,
    data: emitWorkflow(step, identity),
  }));
}
