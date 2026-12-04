import { StatusGlyph } from "@shepherdjerred/console-ui";
import { RouterLink } from "@shepherdjerred/flags/client/router.tsx";
import {
  deploymentCounts,
  driftPath,
  driftSeverity,
  itemCount,
  type DeploymentDrift,
} from "./drift-model.ts";

/** A deployment's drift as a status glyph linking to its section of the drift page. */
export function DriftChip({
  entry,
}: {
  readonly entry: DeploymentDrift | undefined;
}): React.JSX.Element | null {
  if (entry === undefined) return null;
  const counts = deploymentCounts(entry);
  const total = itemCount(counts);
  return (
    <RouterLink
      className="fl-drift-chip"
      href={driftPath(entry.id)}
      aria-label={
        total === 0
          ? `${entry.id} matches the inventory`
          : `${entry.id} has ${String(total)} drifted ${total === 1 ? "item" : "items"}`
      }
    >
      <StatusGlyph
        severity={driftSeverity(counts)}
        label={total === 0 ? "In sync" : `${String(total)} drift`}
      />
    </RouterLink>
  );
}
