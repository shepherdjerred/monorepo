import { z } from "zod";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import { SyncedArgoHistorySchema } from "#lib/delivery/argocd-proof.ts";
import {
  createArgoApplication,
  getArgoApplication,
  updateArgoApplication,
} from "#lib/delivery/argo-client.ts";
import type { RenderedApplication } from "#lib/delivery/model/application.ts";
import { effectSignal } from "#lib/delivery/model/effect-signal.ts";
import { isTransientArgoError, retryTransientArgo } from "./argo-retry.ts";
import type { ApplicationStep } from "./refused-sync.ts";

export function readCandidateApplication(rendered: RenderedApplication) {
  return getArgoApplication(rendered.name, {
    signal: effectSignal(),
    project: rendered.body.spec.project,
  });
}

const WrittenSchema = z.object({
  metadata: z.object({
    labels: z.record(z.string(), z.string()).default({}),
    annotations: z.record(z.string(), z.string()).default({}),
    finalizers: z.array(z.string()).default([]),
  }),
  spec: z.record(z.string(), z.unknown()),
});

/** Argo omits empty lists and objects when it serializes what it stored. */
function withoutEmpty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => withoutEmpty(item));
  const object = z.record(z.string(), z.unknown()).safeParse(value);
  if (!object.success) return value;
  return Object.fromEntries(
    Object.entries(object.data)
      .map(([key, item]) => [key, withoutEmpty(item)] as const)
      .filter(([, item]) => !isEmpty(item)),
  );
}

function isEmpty(value: unknown) {
  if (value === undefined) return true;
  return (
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).length === 0
  );
}

function includesAll(
  actual: Readonly<Record<string, string>>,
  wanted: Readonly<Record<string, string>>,
) {
  return Object.entries(wanted).every(([key, value]) => actual[key] === value);
}

/** Whether the Application already carries the body Delivery is writing. */
function holdsBody(current: unknown, rendered: RenderedApplication): boolean {
  const parsed = WrittenSchema.safeParse(current);
  if (!parsed.success) return false;
  const { metadata, spec } = parsed.data;
  const { body } = rendered;
  return (
    canonicalJson(withoutEmpty(spec)) ===
      canonicalJson(withoutEmpty(body.spec)) &&
    includesAll(metadata.annotations, body.metadata.annotations) &&
    includesAll(metadata.labels, body.metadata.labels) &&
    canonicalJson(metadata.finalizers) ===
      canonicalJson(body.metadata.finalizers)
  );
}

function specOf(application: unknown) {
  return canonicalJson(
    z.object({ spec: z.unknown() }).nullable().parse(application)?.spec ?? null,
  );
}

/** The spec alone: Argo's controller changes status and resourceVersion itself. */
function sameSpec(left: unknown, right: unknown): boolean {
  return specOf(left) === specOf(right);
}

/** Create when absent; otherwise replace the whole body under CAS and ownership (T2). */
async function sendBody(
  rendered: RenderedApplication,
  current: unknown,
): Promise<void> {
  if (current === null) {
    await createArgoApplication(rendered.body, { signal: effectSignal() });
    return;
  }
  const observed = SyncedArgoHistorySchema.parse(current);
  if (
    ["Running", "Terminating"].includes(
      observed.status?.operationState?.phase ?? "",
    )
  )
    throw new Error(
      `Application ${rendered.name} has an unsettled operation; retain ownership`,
    );
  await updateArgoApplication(
    rendered.name,
    {
      ...rendered.body,
      metadata: {
        ...rendered.body.metadata,
        resourceVersion: observed.metadata.resourceVersion,
      },
    },
    { environmentId: rendered.environmentId },
    { signal: effectSignal() },
  );
}

/**
 * Writes the body, retrying transient failures. Each retry reads first: a
 * write whose answer was lost is not repeated, and a spec another writer
 * changed is not overwritten.
 */
export async function writeApplicationBody(
  step: ApplicationStep,
  onPriorRead: (prior: unknown) => void,
): Promise<"created" | "updated"> {
  const { rendered, operationId } = step;
  let prior: { value: unknown } | undefined;
  const written = () => (prior?.value === null ? "created" : "updated");
  try {
    return await retryTransientArgo(
      { operationId, application: rendered.name },
      async () => {
        const current = await readCandidateApplication(rendered);
        if (prior === undefined) {
          prior = { value: current };
          onPriorRead(current);
        } else if (holdsBody(current, rendered)) return written();
        else if (!sameSpec(prior.value, current))
          throw new Error(
            `Application ${rendered.name} was changed by another writer between write attempts; not overwriting it`,
          );
        await sendBody(rendered, current);
        return written();
      },
    );
  } catch (error) {
    // The last attempt's answer may be the one that was lost.
    if (prior !== undefined && isTransientArgoError(error)) {
      const current = await readCandidateApplication(rendered).catch(
        () => null,
      );
      if (holdsBody(current, rendered)) return written();
    }
    throw error;
  }
}
