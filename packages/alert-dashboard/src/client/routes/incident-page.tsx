import { Button } from "@shepherdjerred/console-ui";
import { IncidentsPages } from "@shepherdjerred/incidents/hub-client";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { PlusIcon } from "lucide-react";

import { trackerIssueHref } from "#modules/tracker/quick-create-dialog.tsx";
import { openQuickCreateIssue } from "#modules/tracker/store.ts";

/** The Incidents package's detail page, joined to Hub's Tracker module. */
export function IncidentPage({
  incidentRef,
}: {
  readonly incidentRef: string;
}): React.JSX.Element {
  const path = `/incidents/${incidentRef}`;
  return (
    <IncidentsPages.IncidentDetailPage
      incidentRef={incidentRef}
      trackerIssueHref={(identifier) => trackerIssueHref({ identifier }, path)}
      renderActions={({ linkTrackerIssue }) => (
        <Button
          onClick={() => {
            openQuickCreateIssue({
              teamKey: "AI",
              title: `[${incidentRef}] Follow-up from incident ${incidentRef}`,
              description: `Incident: **${incidentRef}**\nHub link: ${APP_HOSTS.hub}${path}\n`,
              urgency: "high",
              impact: "high",
              labels: ["Bug"],
              contextLabel: `Incident ${incidentRef}`,
              onCreated: linkTrackerIssue,
            });
          }}
        >
          <PlusIcon aria-hidden="true" />
          Create linked issue
        </Button>
      )}
    />
  );
}
