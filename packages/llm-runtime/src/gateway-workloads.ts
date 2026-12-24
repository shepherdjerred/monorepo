import {
  GATEWAY_KEY_VARIABLE_PREFIX,
  GATEWAY_WORKLOADS_VARIABLE,
  gatewayKeyVariable,
  findGatewayWorkload,
  SHARED_GATEWAY_KEY_VARIABLE,
  type GatewayWorkload,
} from "@shepherdjerred/llm-policy/workloads";

/**
 * One gateway key per named workload, for a process that runs several.
 *
 * `LLM_GATEWAY_WORKLOADS` names the workloads that use their own key, and
 * `LLM_GATEWAY_API_KEY_<NAME>` holds each one. Every other workload keeps using
 * `LLM_GATEWAY_API_KEY`, so workloads move one at a time.
 *
 * The keys are read once, at startup, and removed from the environment. After
 * that no child process can inherit them by accident; a child that calls models
 * gets exactly one key, from {@link gatewayChildEnv}.
 */
type Environment = Record<string, string | undefined>;
type WorkloadKeys = ReadonlyMap<GatewayWorkload, string>;

function workloadVariables(env: Readonly<Environment>): string[] {
  return Object.keys(env).filter(
    (name) =>
      env[name] !== undefined &&
      (name === GATEWAY_WORKLOADS_VARIABLE ||
        name.startsWith(GATEWAY_KEY_VARIABLE_PREFIX)),
  );
}

function listedWorkloads(list: string | undefined): Set<GatewayWorkload> {
  const listed = new Set<GatewayWorkload>();
  if (list === undefined) return listed;
  for (const entry of list.split(",")) {
    const name = entry.trim();
    if (name === "") {
      throw new Error(
        `${GATEWAY_WORKLOADS_VARIABLE} has an empty entry in "${list}"`,
      );
    }
    const workload = findGatewayWorkload(name);
    if (workload === undefined) {
      throw new Error(
        `${GATEWAY_WORKLOADS_VARIABLE} lists "${name}", which llm-policy does not declare`,
      );
    }
    if (listed.has(workload)) {
      throw new Error(`${GATEWAY_WORKLOADS_VARIABLE} lists "${name}" twice`);
    }
    listed.add(workload);
  }
  return listed;
}

/** Read and check the whole contract; any mismatch throws and names its cause. */
function readWorkloadKeys(env: Readonly<Environment>): WorkloadKeys {
  const listed = listedWorkloads(env[GATEWAY_WORKLOADS_VARIABLE]);
  const keys = new Map<GatewayWorkload, string>();
  for (const workload of listed) {
    const variable = gatewayKeyVariable(workload);
    const key = env[variable]?.trim();
    if (key === undefined || key === "") {
      throw new Error(
        `${GATEWAY_WORKLOADS_VARIABLE} lists "${workload}", but ${variable} is not set`,
      );
    }
    keys.set(workload, key);
  }
  const expected = new Set([...listed].map((name) => gatewayKeyVariable(name)));
  for (const variable of workloadVariables(env)) {
    if (variable !== GATEWAY_WORKLOADS_VARIABLE && !expected.has(variable)) {
      throw new Error(
        `${variable} is set, but ${GATEWAY_WORKLOADS_VARIABLE} does not list its workload`,
      );
    }
  }
  return keys;
}

let taken: WorkloadKeys = new Map();

/** Check the workload keys and move them out of the environment, at startup. */
export function takeGatewayWorkloadKeys(env: Environment = Bun.env): void {
  const variables = workloadVariables(env);
  if (variables.length === 0) return;
  taken = readWorkloadKeys(env);
  for (const variable of variables) {
    Reflect.deleteProperty(env, variable);
  }
}

export function resetGatewayWorkloadKeysForTests(): void {
  taken = new Map();
}

/**
 * The workload's own key, or undefined while it still uses the shared one.
 * Keys that are still in the environment mean that this process never took them,
 * so its children would inherit them all.
 */
export function gatewayWorkloadKey(
  workload: GatewayWorkload | undefined,
  env: Readonly<Environment>,
): string | undefined {
  const [leftover] = workloadVariables(env);
  if (leftover !== undefined) {
    throw new Error(
      `${leftover} is still in the environment; import @shepherdjerred/llm-runtime/take-workload-keys first in this process's entry point`,
    );
  }
  return workload === undefined ? undefined : taken.get(workload);
}

/** Every key this process took, so that redaction can match them by value. */
export function takenGatewayKeys(): string[] {
  return [...taken.values()];
}

/**
 * Environment overrides for a child process that calls models as `workload`.
 * Once the workload has its own key, the child sees it as an ordinary
 * single-key process does, in place of the shared key. Before that, nothing
 * changes.
 */
export function gatewayChildEnv(
  workload: GatewayWorkload,
): Record<string, string> {
  const key = taken.get(workload);
  return key === undefined ? {} : { [SHARED_GATEWAY_KEY_VARIABLE]: key };
}
