import type { MediaAutomationContext } from "#automation/context.ts";
import { prepareBoundMediaCohort } from "#automation/retention/binding.ts";
import { runtimeAuthority } from "#infrastructure/runtime/authority.ts";
import { isReadiness } from "./readiness.ts";
import { eventMediaIds, type Delivery } from "./message.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";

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
  const runtime = await runtimeAuthority(context.db);
  if (!runtime.active) throw new PlexBindingProtection("ownership_changed");
  return { cohort };
}
