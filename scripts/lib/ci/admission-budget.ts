import { z } from "zod";

const SUFFIXES: Readonly<Record<string, number>> = {
  m: 1e-3,
  "": 1,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  Ki: 2 ** 10,
  Mi: 2 ** 20,
  Gi: 2 ** 30,
  Ti: 2 ** 40,
};

/** A Kubernetes resource quantity, as a plain number of base units. */
export function parseQuantity(quantity: string): number {
  const match = /^(\d+(?:\.\d+)?)([A-Za-z]*)$/u.exec(quantity);
  const multiplier = match?.[2] === undefined ? undefined : SUFFIXES[match[2]];
  if (multiplier === undefined || match?.[1] === undefined) {
    throw new Error(`unsupported resource quantity: ${quantity}`);
  }
  return Number(match[1]) * multiplier;
}

const Quota = z
  .object({
    cpu: z.string().min(1),
    memory: z.string().min(1),
    "ephemeral-storage": z.string().min(1),
  })
  .strict();

export const AdmissionBudgetSchema = z.object({
  maxWorkflows: z.number().int().positive(),
  maxServicesPerWorkflow: z.number().int().nonnegative(),
  quota: Quota,
});

/**
 * The Kueue LocalQueue an agent pool's pods join: compute, the light reserve
 * for short service-free PR checks, or the gate reserve.
 */
export type PoolQueue = "default" | "ci-light" | "ci-gates";

const pool = (queue: PoolQueue) =>
  z
    .object({
      maxWorkflows: z.number().int().positive(),
      queue: z.literal(queue),
    })
    .strict();

/** Shared validator for the language-neutral budget used by CI and cdk8s. */
export const PooledAdmissionBudgetSchema = AdmissionBudgetSchema.extend({
  $comment: z.string(),
  legacyMaxWorkflows: z.number().int().nonnegative(),
  computeQuota: Quota,
  lightQuota: Quota,
  gateQuota: Quota,
  /**
   * Memory a node-level RAM workspace pool holds outside every container.
   * Neither kubelet nor Kueue can see it, so the node budget charges it next
   * to the queues; zero while liskov has no such pool.
   */
  ramPool: z.object({ memory: z.string().min(1) }).strict(),
  /**
   * How far every queue full at once, plus the requests resident outside
   * Kueue and `ramPool`, may exceed liskov's allocatable capacity. A pod
   * admitted past allocatable waits in the scheduler; CI pods never preempt.
   */
  nodeOvercommit: z
    .object({ cpu: z.string().min(1), memory: z.string().min(1) })
    .strict(),
  /**
   * A `-ram` pool's agent creates RAM workspace claims; it shares the compute
   * queue and takes only the workflows the generator routes to it. Each is
   * optional: a budget without one runs no RAM agent for it.
   */
  pools: z
    .object({
      pr: pool("default"),
      "pr-ram": pool("default").optional(),
      main: pool("default"),
      "main-ram": pool("default").optional(),
      // Temporal-dispatched maintenance (golden workspace, CI images, seeds,
      // release notes) has its own agent so it never waits behind the PR
      // backlog, but its pods still queue for compute quota.
      maintenance: pool("default"),
      // Short, service-free PR checks (scanners, the draft preflight, small
      // contained checks) have their own agent and a reserved queue that fits
      // every slot at once, so they never wait behind verify for a slot or
      // for quota.
      "pr-light": pool("ci-light"),
      review: pool("ci-gates"),
      completion: pool("ci-gates"),
    })
    .strict(),
  priorities: z
    .object({
      main: z.number().int(),
      ready: z.number().int(),
      draft: z.number().int(),
    })
    .strict(),
}).strict();

/**
 * Workflow slots whose pods join `queue`. Pods quotas and the admission proof
 * size each queue from this, so a pool added to the budget is counted in the
 * queue it names rather than in a hard-coded list. An optional pool the budget
 * leaves out counts nothing.
 */
export function queueWorkflows(
  pools: Readonly<
    Record<string, { maxWorkflows: number; queue: PoolQueue } | undefined>
  >,
  queue: PoolQueue,
): number {
  return Object.values(pools).reduce(
    (sum, entry) => (entry?.queue === queue ? sum + entry.maxWorkflows : sum),
    0,
  );
}
