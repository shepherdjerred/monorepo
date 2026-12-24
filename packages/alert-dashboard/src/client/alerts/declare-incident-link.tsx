import { RouterLink } from "@shepherdjerred/console-client";
import { ButtonLink } from "@shepherdjerred/console-ui";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { SirenIcon } from "lucide-react";

import type { AlertDetail } from "#shared/schema";

/** Opens the declare form filled in with what the alert already says. */
export function DeclareIncidentLink({
  alert,
}: {
  readonly alert: Pick<AlertDetail, "id" | "alertname" | "summary">;
}): React.JSX.Element {
  const draft = new URLSearchParams({
    title: `${alert.alertname}: ${alert.summary}`,
    summary: `Alert: ${alert.alertname}\nHub link: ${APP_HOSTS.hub}/alerts/${alert.id}`,
  });
  return (
    <ButtonLink
      render={<RouterLink href={`/incidents/new?${draft.toString()}`} />}
    >
      <SirenIcon aria-hidden="true" />
      Declare incident
    </ButtonLink>
  );
}
