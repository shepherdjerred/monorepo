import type { ReactNode } from "react";
import { Panel } from "@shepherdjerred/storm-theme/react";
import type { Colosseum } from "@shepherdjerred/storm-stats/shared/next/games/runs.ts";
import {
  formatCount,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import "./colosseum.css";

/** Each boss with a bar for the share of runs that beat it. */
export function Bosses({
  bosses,
  runs,
}: {
  readonly bosses: Colosseum["bosses"];
  readonly runs: number;
}): ReactNode {
  return (
    <Panel title="Bosses" variant="minor">
      <ol className="gamesBosses" aria-label="Bosses">
        {bosses.map((boss) => (
          <li key={boss.wave} className="gamesBoss">
            <div className="gamesBossName">
              <b>{boss.name}</b>
              <span className="stormMuted">Wave {formatInt(boss.wave)}</span>
            </div>
            <div className="gamesBossTrack" aria-hidden="true">
              <span
                style={{
                  inlineSize: `${String(runs === 0 ? 0 : (boss.beat / runs) * 100)}%`,
                }}
              />
            </div>
            <div className="gamesBossCounts">
              <span>
                <b>{formatInt(boss.beat)}</b> beat it
              </span>
              <span className="stormMuted">
                {formatInt(boss.reached)} reached it
              </span>
            </div>
          </li>
        ))}
      </ol>
      <p className="stormMuted gamesNote">
        A bar is the share of {formatCount(runs, "run")} that beat the boss.
      </p>
    </Panel>
  );
}
