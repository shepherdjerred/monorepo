import { Digits } from "@shepherdjerred/finance/client/shell/digits.tsx";
import {
  BUREAU_NAMES,
  scoreLines,
} from "@shepherdjerred/finance/client/credit/bureaus.ts";
import { shortDay } from "@shepherdjerred/finance/client/format.ts";
import { HistoryChart } from "@shepherdjerred/finance/client/shell/history-chart.tsx";
import type { CreditScores } from "@shepherdjerred/finance/server/credit/scores.ts";
import { Link } from "@tanstack/react-router";

/** Credit scores over time, each bureau and model by itself. */
export function ScoreTrend({
  scores,
  months,
}: {
  readonly scores: CreditScores;
  readonly months: readonly string[];
}) {
  const [first] = months;
  if (first === undefined) return null;
  const entries = scores.entries.filter((entry) => entry.asOf >= first);
  // Years of nothing would squeeze a few scores into a corner.
  const oldest = entries.at(-1)?.asOf.slice(0, 7) ?? first;
  const shown = months.filter((month) => month >= oldest);
  const lines = scoreLines(entries, shown);
  return (
    <section className="section">
      <h2>Credit scores</h2>
      {lines.length === 0 ? (
        <p className="soft">
          {scores.entries.length === 0
            ? "You have not added any yet. "
            : "You added none in this range. "}
          <Link to="/accounts" hash="credit">
            Add scores
          </Link>
        </p>
      ) : (
        <>
          <p className="soft">
            Each line is one bureau and model. Two models can disagree about the
            same person, so compare a line only with itself.
          </p>
          <HistoryChart
            months={shown}
            lines={lines}
            label="Credit scores by bureau and model"
            today={scores.today}
            unit="points"
            hasDots
          />
          <details className="more">
            <summary>Show as a table</summary>
            <table>
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Bureau and model</th>
                  <th scope="col">Score</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.id}>
                    <th scope="row">{shortDay(entry.asOf, scores.today)}</th>
                    <td>
                      {BUREAU_NAMES[entry.bureau]}, {entry.model}
                    </td>
                    <td>
                      <Digits>{String(entry.score)}</Digits>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
    </section>
  );
}
