import { describe, expect, test } from "vitest";
import path from "node:path";
import { parse, parseDocument } from "yaml";
import { z } from "zod";
import { BUN_CACHE, BUN_CACHE_CONTROL } from "#src/pipeline/cache.ts";
import { completionStep } from "#src/pipeline/completion.ts";
import {
  SOURCE_CACHE_PREPARATION_IMAGE,
  cacheSourceSteps,
} from "#src/pipeline/source-cache.ts";
import { CHECKOUT_TIER, LIGHT_TIER } from "#src/pipeline/tiers.ts";
import type { CiCommandStep, CiStep } from "#src/pipeline/model.ts";
import {
  WORKFLOW_CHECKOUT_TIER,
  WORKFLOW_TIMEOUT_MINUTES,
  emitWorkflow,
  wrapCommands,
} from "#src/pipeline/emit.ts";
import { substitute } from "./envsubst.ts";
import { TEST_IDENTITY, TEST_IMAGES, testPipelineSteps } from "./identity.ts";

const EmittedCommand = z.object({
  name: z.string(),
  commands: z.array(z.string()),
});
const EmittedCommands = z.object({
  steps: z.tuple([EmittedCommand]).rest(EmittedCommand),
});

function assertEmittedCommandOrder(
  step: CiStep,
  emitted: readonly { name: string }[],
) {
  const commands = [step, ...(step.orderedSteps ?? [])];
  expect(
    emitted.map((command) => command.name),
    step.key,
  ).toEqual(commands.map((command) => command.key));
  return commands;
}

const EmittedStep = z.object({
  steps: z.tuple([
    z.object({
      commands: z.array(z.string()),
      environment: z.record(z.string(), z.string()),
    }),
  ]),
});

test("checkout-free startup uses the existing workspace mount instead of creating a checkout", () => {
  const step = completionStep(testPipelineSteps(), TEST_IMAGES.base, "/app");
  const emitted = z
    .object({
      workspace: z.object({ base: z.string(), path: z.string() }),
      skip_clone: z.literal(true),
    })
    .parse(parse(emitWorkflow(step, TEST_IDENTITY)));
  // Woodpecker joins these fields before its startup mkdir/cd. A fresh RWX
  // volume permits a non-root process to enter its root but not create children.
  expect(path.posix.join(emitted.workspace.base, emitted.workspace.path)).toBe(
    emitted.workspace.base,
  );
});

describe("variable substitution", () => {
  const steps = testPipelineSteps();

  /**
   * An odd run is a `$` envsubst would read as the start of a substitution:
   * a braced one is rewritten or rejects the whole pipeline.
   */
  test("leaves no unescaped `$` in any workflow", () => {
    for (const step of steps) {
      const runs = emitWorkflow(step, TEST_IDENTITY).match(/\$+/gu) ?? [];
      for (const run of runs) {
        expect(run.length % 2, `${step.key} has an unescaped $`).toBe(0);
      }
    }
  });

  test("hands every step back its exact commands", () => {
    for (const step of steps) {
      const parsed = EmittedCommands.parse(
        parse(substitute(emitWorkflow(step, TEST_IDENTITY))),
      );
      const commands = assertEmittedCommandOrder(step, parsed.steps);
      for (const [index, command] of commands.entries())
        expect(parsed.steps[index]?.commands, command.key).toEqual(
          wrapCommands({
            ...command,
            label: command.key,
            ...(step.backend === undefined ? {} : { backend: step.backend }),
          }),
        );
    }
  });

  /** Keep the envsubst guard even when no production lane uses an array. */
  test("keeps bash array expansions intact", () => {
    const sites = steps.find((step) => step.key === "sites");
    expect(sites).toBeDefined();
    if (sites === undefined) return;
    const probe = {
      ...sites,
      commands: [
        "filters=(one two)",
        'printf "%s" "${filters[@]}" "${#filters[@]}"',
      ],
    };
    const command = EmittedCommands.parse(
      parse(substitute(emitWorkflow(probe, TEST_IDENTITY))),
    ).steps[0].commands[0];
    expect(command).toContain('"${filters[@]}"');
    expect(command).toContain("${#filters[@]}");
  });

  /**
   * A sed backreference once emitted `\\1`, which envsubst left as `\1`.
   * Doubling it then left `\\"` in the raw text the linter parses.
   */
  test("keeps backslashes intact", () => {
    const sites = steps.find((step) => step.key === "sites");
    expect(sites).toBeDefined();
    if (sites === undefined) return;
    const probe = String.raw`sed -nE 's/"v": "([0-9.]+)"/\1/p' "$manifest"`;
    const commands = [probe, String.raw`printf '%s\n' 'a\/b' 'c\\d'`];
    // Wrapped commands become block scalars; a one-line value does not.
    const raw = emitWorkflow(
      {
        ...sites,
        commands,
        environment: { ...sites.environment, PROBE: probe },
      },
      TEST_IDENTITY,
    );
    expectWoodpeckerAccepts(raw);
    const emitted = EmittedStep.parse(parse(substitute(raw))).steps[0];
    expect(emitted.commands).toEqual(wrapCommands({ ...sites, commands }));
    expect(emitted.environment["PROBE"]).toBe(probe);
  });

  /**
   * Woodpecker compiles the substituted text but lints the raw text, and a
   * parse error from either fails the pipeline. Services carry commands too.
   */
  test("every workflow parses before and after substitution", () => {
    for (const step of steps) {
      expectWoodpeckerAccepts(emitWorkflow(step, TEST_IDENTITY));
    }
  });

  test("refuses a value that needs a YAML escape sequence", () => {
    const sites = steps.find((step) => step.key === "sites");
    expect(sites).toBeDefined();
    if (sites === undefined) return;
    expect(() =>
      emitWorkflow({ ...sites, commands: ["printf '\u{7}'"] }, TEST_IDENTITY),
    ).toThrow(/YAML escape sequence/u);
  });
});

/**
 * Both texts must parse, and to the same values once substitution has run
 * over the raw ones: a YAML escape would read differently in each.
 */
function expectWoodpeckerAccepts(raw: string): void {
  const linted = parseStrict(raw);
  const compiled = parseStrict(substitute(raw));
  expect(compiled).toEqual(substituteValues(linted));
}

function parseStrict(text: string): unknown {
  const document = parseDocument(text, { uniqueKeys: true });
  expect(document.errors.map((error) => error.message)).toEqual([]);
  return document.toJS();
}

function substituteValues(value: unknown): unknown {
  if (typeof value === "string") return substitute(value);
  if (Array.isArray(value))
    return value.map((entry) => substituteValues(entry));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        substitute(key),
        substituteValues(entry),
      ]),
    );
  }
  return value;
}

function assertBunCacheEnvironment(
  command: CiCommandStep,
  environment: Readonly<Record<string, string>> | undefined,
): void {
  if (environment === undefined) throw new Error("Emitted command missing");
  const cacheClaims = new Set(
    (command.volumes ?? []).map((volume) => volume.claim),
  );
  const shared =
    cacheClaims.has(BUN_CACHE.claim) &&
    cacheClaims.has(BUN_CACHE_CONTROL.claim);

  expect(environment["BUN_INSTALL_LOCK_MODE"], command.key).toBe(
    shared ? "shared" : "local",
  );
  expect(environment["BUN_CACHE_LOCK_FILE"], command.key).toBe(
    shared ? `${BUN_CACHE_CONTROL.path}/.gc.lock` : undefined,
  );
}

describe("Bun cache install mode", () => {
  test("sets a valid install mode on every workflow and locks shared cache use", () => {
    for (const step of testPipelineSteps()) {
      const parsed = z
        .object({
          steps: z.array(
            z.object({
              name: z.string(),
              environment: z.record(z.string(), z.string()),
            }),
          ),
        })
        .parse(parse(substitute(emitWorkflow(step, TEST_IDENTITY))));
      const commands = assertEmittedCommandOrder(step, parsed.steps);
      for (const [index, command] of commands.entries()) {
        assertBunCacheEnvironment(command, parsed.steps[index]?.environment);
      }
    }
  });
});

/** Clone, image pull, and pod start all count against the workflow timeout. */
const WORKFLOW_OVERHEAD_MINUTES = 15;

describe("workflow timeout", () => {
  /**
   * Woodpecker kills the whole workflow at the repository timeout, so a step
   * budgeted past it would be cut off mid-run rather than by its own bound.
   */
  test("fits every step's worst case inside it", () => {
    for (const step of testPipelineSteps()) {
      const attempts = Math.max(step.retries ?? 1, 1);
      expect(
        step.timeoutMinutes * attempts + WORKFLOW_OVERHEAD_MINUTES,
        step.key,
      ).toBeLessThanOrEqual(WORKFLOW_TIMEOUT_MINUTES);
    }
  });
});

const EmittedPodOptions = z.object({
  backend_options: z.object({
    kubernetes: z
      .object({
        resources: z.object({
          requests: z.record(z.string(), z.string()),
          limits: z.record(z.string(), z.string()),
        }),
        serviceAccountName: z.string(),
        labels: z.record(z.string(), z.string()),
      })
      .loose(),
  }),
});

const EmittedServices = z.object({
  steps: z.array(EmittedPodOptions.extend({ name: z.string() }).loose()),
  clone: z
    .array(EmittedPodOptions.extend({ name: z.string() }).loose())
    .optional(),
  services: z.array(EmittedPodOptions.loose()).optional(),
});

/**
 * Only the Git checkout itself carries a measured working set above the light
 * tier; the ownership containers around it stay light.
 */
function expectCloneRequests(
  stepKey: string,
  clones: z.infer<typeof EmittedServices>["clone"] & object,
): void {
  for (const clone of clones) {
    expect(
      clone.backend_options.kubernetes.resources.requests["memory"],
      `${stepKey} ${clone.name}`,
    ).toBe(
      clone.name === "clone"
        ? CHECKOUT_TIER.memoryRequest
        : LIGHT_TIER.memoryRequest,
    );
  }
}

const QUANTITY_UNITS: Readonly<Record<string, number>> = {
  m: 1e-3,
  "": 1,
  Mi: 2 ** 20,
  Gi: 2 ** 30,
};

function quantity(value: string): number {
  const match = /^(\d+(?:\.\d+)?)(m|Mi|Gi)?$/u.exec(value);
  const unit = QUANTITY_UNITS[match?.[2] ?? ""];
  if (unit === undefined || match?.[1] === undefined)
    throw new Error(`unsupported quantity ${value}`);
  return Number(match[1]) * unit;
}

/**
 * The admission proof sizes the light reserve from the checkout tier the step
 * dump records. Every clone pod the emitter actually renders, ordinary or
 * source-cached, must fit inside it, and the largest must be it.
 */
test("records the largest emitted clone pod as the workflow checkout tier", () => {
  const image = `docker.io/shepherdjerred/woodpecker-config-extension@sha256:${"a".repeat(64)}`;
  const cloning = testPipelineSteps().filter(
    (step) => step.skipClone !== true && step.backend !== "local",
  );
  const cached = cacheSourceSteps(cloning, {
    enabled: true,
    credentialless: false,
    trustDomain: "pull-request",
    main: false,
    image,
  });
  expect(cached.some((step) => step.sourceCache !== undefined)).toBe(true);
  const checkout = {
    cpu: WORKFLOW_CHECKOUT_TIER.cpuRequest,
    memory: WORKFLOW_CHECKOUT_TIER.memoryRequest,
    "ephemeral-storage": WORKFLOW_CHECKOUT_TIER.ephemeralStorageRequest,
  };
  for (const step of [...cloning, ...cached]) {
    const clones =
      EmittedServices.parse(
        parse(substitute(emitWorkflow(step, TEST_IDENTITY))),
      ).clone ?? [];
    expect(clones.length, step.key).toBeGreaterThan(0);
    for (const [resource, limit] of Object.entries(checkout)) {
      const requests = clones.map((clone) =>
        quantity(
          clone.backend_options.kubernetes.resources.requests[resource] ?? "",
        ),
      );
      expect(Math.max(...requests), `${step.key} ${resource}`).toBe(
        quantity(limit),
      );
    }
  }
});

test("every command reports the emitted checkout commit and no clone overrides Woodpecker's", () => {
  const image = `docker.io/shepherdjerred/woodpecker-config-extension@sha256:${"a".repeat(64)}`;
  const steps = testPipelineSteps();
  const cached = cacheSourceSteps(
    steps.filter((step) => step.skipClone !== true && step.backend !== "local"),
    {
      enabled: true,
      credentialless: false,
      trustDomain: "trusted",
      main: true,
      image,
    },
  );
  const Container = z.object({
    name: z.string(),
    environment: z.record(z.string(), z.string()).optional(),
  });
  const Workflow = z.object({
    steps: z.array(Container),
    clone: z.array(Container).optional(),
  });
  for (const step of [...steps, ...cached]) {
    const workflow = Workflow.parse(
      parse(substitute(emitWorkflow(step, TEST_IDENTITY))),
    );
    for (const container of workflow.steps)
      expect(
        container.environment?.["CI_COMMIT_SHA"],
        `${step.key} ${container.name}`,
      ).toBe(TEST_IDENTITY.commit);
    // The clone's declared-source check compares against Woodpecker's value.
    for (const container of workflow.clone ?? [])
      expect(
        container.environment?.["CI_COMMIT_SHA"],
        `${step.key} ${container.name}`,
      ).toBeUndefined();
  }
});

describe("pod shape", () => {
  /**
   * Services are separate pods. Without their own requests Kueue and the
   * scheduler cannot see them, and without the step-key label neither can
   * the telemetry or network policy that select CI pods.
   */
  test("gives every clone, step and service pod requests, limits, and CI labels", () => {
    let services = 0;
    let clones = 0;
    for (const step of testPipelineSteps()) {
      if (step.backend === "local") continue;
      const emitted = EmittedServices.parse(
        parse(substitute(emitWorkflow(step, TEST_IDENTITY))),
      );
      const commands = [step, ...(step.orderedSteps ?? [])];
      expect(
        emitted.steps.map((command) => command.name),
        step.key,
      ).toEqual(commands.map((command) => command.key));
      for (const [index, command] of commands.entries()) {
        const options = emitted.steps[index]?.backend_options.kubernetes;
        if (options === undefined) throw new Error("Emitted pod missing");
        expect(options.resources, command.key).toEqual({
          requests: {
            cpu: command.resources.cpuRequest,
            memory: command.resources.memoryRequest,
            "ephemeral-storage": command.resources.ephemeralStorageRequest,
          },
          limits: {
            cpu: command.resources.cpuLimit,
            memory: command.resources.memoryLimit,
            "ephemeral-storage": command.resources.ephemeralStorageLimit,
          },
        });
        expect(options.labels["ci.sjer.red/step-key"]).toBe(command.key);
        expect(options.labels["ci.sjer.red/commit"]).toBe(TEST_IDENTITY.commit);
        expect(options.serviceAccountName).toBe("woodpecker-job");
      }
      const pods = [...(emitted.services ?? []), ...(emitted.clone ?? [])];
      services += emitted.services?.length ?? 0;
      clones += emitted.clone?.length ?? 0;
      expectCloneRequests(step.key, emitted.clone ?? []);
      for (const pod of pods) {
        const options = pod.backend_options.kubernetes;
        for (const resource of ["cpu", "memory", "ephemeral-storage"]) {
          expect(options.resources.requests[resource], step.key).toBeDefined();
          expect(options.resources.limits[resource], step.key).toBeDefined();
        }
        expect(options.labels["ci.sjer.red/step-key"]).toBe(step.key);
        expect(options.labels["ci.sjer.red/commit"]).toBe(TEST_IDENTITY.commit);
        expect(options.serviceAccountName).toBe("woodpecker-job");
      }
    }
    expect(services).toBeGreaterThan(0);
    expect(clones).toBeGreaterThan(0);
  });
});

test.each(["push", "pull_request", "tag"])(
  "ordinary %s checkouts preserve native Git plugin settings",
  (event) => {
    const step = testPipelineSteps()[0];
    if (step === undefined) throw new Error("Missing pipeline fixture");
    const emitted = z
      .object({
        clone: z.tuple([
          z.object({
            name: z.literal("clear-golden"),
            image: z.literal(SOURCE_CACHE_PREPARATION_IMAGE),
            commands: z.tuple([z.string(), z.string()]),
          }),
          z.object({
            image: z.string(),
            settings: z.object({
              depth: z.literal(0),
              partial: z.literal(false),
              tags: z.literal(true).optional(),
            }),
            commands: z.never().optional(),
            environment: z.never().optional(),
          }),
          z
            .object({
              name: z.literal("finalize-clone"),
            })
            .loose(),
        ]),
      })
      .parse(parse(emitWorkflow(step, { ...TEST_IDENTITY, event })));
    // The Git plugin needs an empty directory; only a golden clone is cleared.
    expect(emitted.clone[0].commands[0]).toBe(
      "if [ -e .ci-golden ]; then find . -mindepth 1 -maxdepth 1 -exec rm -rf {} +; fi",
    );
    expect(emitted.clone[1].image).toMatch(
      /^docker\.io\/woodpeckerci\/plugin-git:\d+\.\d+\.\d+@sha256:[a-f0-9]{64}$/,
    );
    expect(emitted.clone[1].settings.tags).toBe(
      event === "tag" ? true : undefined,
    );
  },
);

describe("service entrypoints", () => {
  test("starts Tempo directly without a shell wrapper", () => {
    const step = testPipelineSteps().find(
      (candidate) => candidate.key === "docker-e2e",
    );
    expect(step).toBeDefined();
    if (step === undefined) return;
    const emitted = z
      .object({
        services: z.array(
          z.object({
            name: z.string(),
            entrypoint: z.array(z.string()).optional(),
            commands: z.array(z.string()).optional(),
          }),
        ),
      })
      .parse(parse(substitute(emitWorkflow(step, TEST_IDENTITY))));
    const tempo = emitted.services.find((service) => service.name === "tempo");
    expect(tempo?.entrypoint).toEqual([
      "/tempo",
      "-config.file=/woodpecker/src/github.com/shepherdjerred/monorepo/packages/llm-observability/test/tempo.yaml",
    ]);
    expect(tempo?.commands).toBeUndefined();
  });

  /**
   * Tempo and MinIO hold quota while their step waits, so a literal group caps
   * them across every PR and main push; the admission proof counts only that
   * cap, not one per compute slot.
   */
  test("caps docker-e2e's held services with a fixed repository-wide group", () => {
    const step = testPipelineSteps().find(
      (candidate) => candidate.key === "docker-e2e",
    );
    if (step === undefined) throw new Error("missing docker-e2e");
    expect(
      z
        .object({
          concurrency: z.object({ limit: z.number(), group: z.string() }),
        })
        .parse(parse(substitute(emitWorkflow(step, TEST_IDENTITY))))
        .concurrency,
    ).toEqual({ limit: 3, group: "docker-e2e" });
  });
});
