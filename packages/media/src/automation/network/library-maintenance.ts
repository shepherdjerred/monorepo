import type { MediaAutomationContext } from "#automation/context.ts";
import { TrashGuideClient } from "#integrations/trash-guide/client.ts";
import { qualityGuideActivities } from "#automation/quality-guide/activities.ts";
import { subtitleMaintenanceActivitiesV1 } from "#automation/subtitle-maintenance/activities.ts";

export function createLibraryMaintenanceFacets(
  context: MediaAutomationContext,
  subtitleMaintenanceEnabled: () => Promise<boolean>,
) {
  return {
    qualityGuide: qualityGuideActivities(context.db, new TrashGuideClient()),
    subtitleMaintenance: subtitleMaintenanceActivitiesV1(
      context,
      subtitleMaintenanceEnabled,
    ),
  };
}
