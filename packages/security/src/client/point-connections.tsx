/**
 * Point Connections subsection inside the Attack-Surface Point Inspector.
 */
import { Button, Field } from "@shepherdjerred/console-ui";
import { useQueryClient } from "@tanstack/react-query";
import { Link2Icon, UnlinkIcon } from "lucide-react";
import { useState } from "react";
import type {
  ActorInput,
  SecurityPointDetail,
  SecurityPointSummary,
} from "#shared/contract.ts";
import { runSecurityMutation } from "#client/api.ts";
import { laneLabel } from "#client/format.ts";
import { errorMessage } from "#client/ui.tsx";

export function PointConnectionsSection({
  point,
  actor,
  projectSlug,
  allPoints,
  onSelectPoint,
  onError,
}: {
  readonly point: SecurityPointDetail;
  readonly actor: ActorInput;
  readonly projectSlug: string;
  readonly allPoints: readonly SecurityPointSummary[];
  readonly onSelectPoint: (id: string) => void;
  readonly onError: (message: string | null) => void;
}): React.JSX.Element {
  const queryClient = useQueryClient();
  const [connectOpen, setConnectOpen] = useState(false);
  const [targetPointId, setTargetPointId] = useState("");
  const [relation, setRelation] = useState("flows_to");
  const [connecting, setConnecting] = useState(false);

  const connectablePoints = allPoints.filter(
    (candidate) => candidate.id !== point.id,
  );

  const handleConnect = async () => {
    if (targetPointId === "") return;
    setConnecting(true);
    onError(null);
    try {
      await runSecurityMutation(queryClient, "connectPoints", {
        actor,
        projectSlug,
        fromPointId: point.id,
        toPointId: targetPointId,
        relation: relation.trim() === "" ? "flows_to" : relation.trim(),
        note: "",
      });
      setConnectOpen(false);
      setTargetPointId("");
    } catch (error: unknown) {
      onError(errorMessage(error));
    } finally {
      setConnecting(false);
    }
  };

  const handleDisconnect = async (connectionId: string) => {
    onError(null);
    try {
      await runSecurityMutation(queryClient, "disconnectPoints", {
        actor,
        id: connectionId,
      });
    } catch (error: unknown) {
      onError(errorMessage(error));
    }
  };

  return (
    <div className="sec-inspector-section">
      <div className="sec-inspector-heading">
        <span>
          Connections ({String(point.outgoing.length + point.incoming.length)})
        </span>
        <Button
          type="button"
          onClick={() => {
            setConnectOpen((open) => !open);
          }}
        >
          <Link2Icon aria-hidden="true" />
          Connect point
        </Button>
      </div>
      {connectOpen ? (
        <div className="sec-stack">
          <Field label="Target point">
            {(control) => (
              <select
                {...control}
                value={targetPointId}
                onChange={(event) => {
                  setTargetPointId(event.currentTarget.value);
                }}
              >
                <option value="">Choose a point…</option>
                {connectablePoints.map((candidate) => (
                  <option key={candidate.id} value={candidate.id}>
                    {candidate.submoduleName} · {candidate.title}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <div className="sec-row">
            <div className="sec-grow">
              <Field label="Relation">
                {(control) => (
                  <input
                    {...control}
                    value={relation}
                    onChange={(event) => {
                      setRelation(event.currentTarget.value);
                    }}
                    placeholder="flows_to"
                  />
                )}
              </Field>
            </div>
            <Button
              type="button"
              variant="primary"
              disabled={connecting || targetPointId === ""}
              onClick={() => {
                void handleConnect();
              }}
            >
              {connecting ? "Connecting…" : "Connect"}
            </Button>
          </div>
        </div>
      ) : null}
      {point.outgoing.length === 0 && point.incoming.length === 0 ? (
        <p className="ui-muted">No mapped connections yet.</p>
      ) : (
        <ul className="sec-list">
          {point.outgoing.map((conn) => (
            <li key={conn.id} className="sec-list-item">
              <div className="sec-list-main">
                <button
                  type="button"
                  className="ui-btn"
                  onClick={() => {
                    onSelectPoint(conn.toPointId);
                  }}
                >
                  → {conn.toPointTitle}
                </button>
                <span className="ui-muted">
                  {conn.relation} · {laneLabel(conn.toPointLane)}
                </span>
              </div>
              <Button
                type="button"
                onClick={() => {
                  void handleDisconnect(conn.id);
                }}
              >
                <UnlinkIcon aria-hidden="true" />
                Disconnect
              </Button>
            </li>
          ))}
          {point.incoming.map((conn) => (
            <li key={conn.id} className="sec-list-item">
              <div className="sec-list-main">
                <button
                  type="button"
                  className="ui-btn"
                  onClick={() => {
                    onSelectPoint(conn.fromPointId);
                  }}
                >
                  ← {conn.fromPointTitle}
                </button>
                <span className="ui-muted">
                  {conn.relation} · {laneLabel(conn.fromPointLane)}
                </span>
              </div>
              <Button
                type="button"
                onClick={() => {
                  void handleDisconnect(conn.id);
                }}
              >
                <UnlinkIcon aria-hidden="true" />
                Disconnect
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
