import type { MediaAutomationContext } from "#automation/context.ts";
import { prepareBoundMediaCohort } from "#automation/retention/binding.ts";
import { isReadiness } from "./readiness.ts";
import { eventMediaIds, type Delivery } from "./message.ts";

export async function prepareNotificationBinding(
  context: Pick<MediaAutomationContext, "db" | "plexAccess">,
  delivery: Delivery,
) {
  if (
    !isReadiness(delivery.event.kind) &&
    delivery.event.kind !== "retention_warning"
  )
    return;
  const cohort = await prepareBoundMediaCohort(
    context,
    eventMediaIds(delivery),
  );
  return { cohort };
}
