import { plural, shortDay } from "@shepherdjerred/finance/client/format.ts";
import { NEW_SCORE } from "@shepherdjerred/finance/client/search.ts";
import {
  DetailLink,
  useCloseDetail,
} from "@shepherdjerred/finance/client/shell/detail.tsx";
import { Row } from "@shepherdjerred/finance/client/shell/rows.tsx";
import { Sheet } from "@shepherdjerred/finance/client/shell/sheet.tsx";
import type {
  BureauScores,
  CreditScores,
} from "@shepherdjerred/finance/server/credit/scores.ts";
import { Link, useSearch } from "@tanstack/react-router";
import { BUREAU_NAMES } from "./bureaus.ts";
import { AddScores, CorrectScore } from "./score-forms.tsx";

type Latest = NonNullable<BureauScores["latest"]>;

/** Only against the same bureau and model; anything else says nothing. */
function changeText({ change, model }: Latest, today: string): string {
  if (change === null) return `First ${model} score here`;
  const since = shortDay(change.since, today);
  if (change.points === 0) return `Same as ${since}`;
  return `${change.points > 0 ? "Up" : "Down"} ${plural(Math.abs(change.points), "point")} since ${since}`;
}

function Bureau({
  scores: { bureau, latest },
  today,
}: {
  readonly scores: BureauScores;
  readonly today: string;
}) {
  return latest === null ? (
    <Row title={BUREAU_NAMES[bureau]} value="Not added yet" />
  ) : (
    <Row
      title={BUREAU_NAMES[bureau]}
      note={
        <>
          {latest.model}, {shortDay(latest.asOf, today)}
          <br />
          {changeText(latest, today)}
        </>
      }
      value={<b className="score">{latest.score}</b>}
      opens={{ score: latest.id }}
    />
  );
}

function Reminder({ scores }: { readonly scores: CreditScores }) {
  const old = scores.bureaus.filter((bureau) => bureau.isOld);
  if (old.length === 0) return null;
  const names = new Intl.ListFormat("en-US").format(
    old.map(({ bureau }) => BUREAU_NAMES[bureau]),
  );
  return (
    <p className="soft">
      Your {names} {old.length === 1 ? "score is" : "scores are"} more than a
      month old. Add new ones when you have a minute.
    </p>
  );
}

function AllEntries({ scores }: { readonly scores: CreditScores }) {
  return (
    <details className="more">
      <summary>See or correct {plural(scores.entries.length, "score")}</summary>
      <div className="rows">
        {scores.entries.map((entry) => (
          <Row
            key={entry.id}
            title={`${BUREAU_NAMES[entry.bureau]}, ${entry.model}`}
            note={[
              shortDay(entry.asOf, scores.today),
              ...(entry.source === null ? [] : [entry.source]),
            ].join(", ")}
            value={entry.score}
            opens={{ score: entry.id }}
          />
        ))}
      </div>
    </details>
  );
}

function ScoreSheet({ scores }: { readonly scores: CreditScores }) {
  const { score: wanted } = useSearch({ from: "__root__" });
  const close = useCloseDetail();
  if (wanted === undefined) return null;
  if (wanted === NEW_SCORE) {
    return (
      <Sheet title="Add scores">
        <p className="soft">Leave a bureau empty to skip it.</p>
        <AddScores scores={scores} onSaved={close} />
      </Sheet>
    );
  }
  const entry = scores.entries.find(({ id }) => id === wanted);
  return (
    <Sheet title={entry === undefined ? "Credit score" : "Correct this score"}>
      {entry === undefined ? (
        <p>This score is not here any more.</p>
      ) : (
        <CorrectScore
          key={entry.id}
          entry={entry}
          today={scores.today}
          onSaved={close}
        />
      )}
    </Sheet>
  );
}

/** The newest score of each bureau, and the way to add this month's. */
export function CreditSection({ scores }: { readonly scores: CreditScores }) {
  const isEmpty = scores.entries.length === 0;
  return (
    <section id="credit" className="credit">
      <h2 className="group-head">Credit scores</h2>
      {isEmpty ? (
        <>
          <p className="soft">
            Add your scores about once a month to see how they change.
          </p>
          <AddScores scores={scores} />
        </>
      ) : (
        <>
          <div className="rows">
            {scores.bureaus.map((bureau) => (
              <Bureau
                key={bureau.bureau}
                scores={bureau}
                today={scores.today}
              />
            ))}
          </div>
          <Reminder scores={scores} />
          <p className="credit-actions">
            <DetailLink detail={{ score: NEW_SCORE }} className="button">
              Add scores
            </DetailLink>
            <Link to="/trends" search={{ range: "All" }}>
              See them over time
            </Link>
          </p>
          <AllEntries scores={scores} />
        </>
      )}
      <ScoreSheet scores={scores} />
    </section>
  );
}
