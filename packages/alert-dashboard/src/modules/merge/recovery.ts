import {
  isOpenStatus,
  type IncidentDetail,
} from "@shepherdjerred/incidents/contract";

type RecoveryRecord = Pick<
  IncidentDetail,
  "kind" | "systems" | "status" | "command" | "links" | "timeline"
>;

/** An arbitrary incident ID, stale commander, or suspect link cannot authorize red-main recovery. */
export function authorizesMainRepair(
  incident: RecoveryRecord,
  pr: number,
): boolean {
  const { command, timeline, links } = incident;
  if (
    incident.kind !== "incident" ||
    !isOpenStatus(incident.status) ||
    !incident.systems.includes("main-ci") ||
    command.state !== "owned" ||
    command.commander === null
  )
    return false;
  const commander = command.commander.id;
  const ref = String(pr);
  if (!links.some((link) => link.kind === "pr" && link.ref === ref))
    return false;
  const start = Math.max(
    0,
    ...timeline
      .filter((event) =>
        ["claimed", "handed-off", "released", "reopened"].includes(event.type),
      )
      .map((event) => event.seq),
  );
  return timeline.some(
    (event) =>
      event.seq > start &&
      event.type === "link-added" &&
      event.actor?.id === commander &&
      event.data?.["kind"] === "pr" &&
      event.data["ref"] === ref,
  );
}
