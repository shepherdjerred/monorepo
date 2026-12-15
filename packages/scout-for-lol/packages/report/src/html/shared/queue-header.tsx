import type { CompletedMatch } from "@scout-for-lol/data";
import { palette } from "@scout-for-lol/design-system/satori/colors";
import { formatDuration, queueLabel } from "#src/html/shared/format.ts";

export function QueueHeader({
  queueType,
  durationInSeconds,
}: {
  queueType: CompletedMatch["queueType"];
  durationInSeconds?: number;
}) {
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "2rem",
        fontSize: "3rem",
        letterSpacing: "0.4rem",
        color: palette.gold[1],
      }}
    >
      <span style={{ color: palette.gold[4], display: "flex" }}>◆</span>
      <span style={{ display: "flex" }}>{queueLabel(queueType)}</span>
      {durationInSeconds !== undefined && (
        <>
          <span style={{ display: "flex", color: palette.grey[1] }}>·</span>
          <span style={{ display: "flex", color: palette.grey[1] }}>
            {formatDuration(durationInSeconds)}
          </span>
        </>
      )}
    </div>
  );
}
