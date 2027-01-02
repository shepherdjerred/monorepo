import { useState } from "react";
import {
  DUEL_PAGE,
  DuelBoardSchema,
  DuelSummarySchema,
  type DuelBoard,
} from "@shepherdjerred/storm-stats/shared/ingest/duels.ts";
import { useApiQuery } from "./api.ts";
import {
  DUEL_API,
  DuelData,
  MatchRow,
  Scores,
  Values,
} from "./duel-details.tsx";
import {
  formatCount,
  formatDecimal,
  formatDurationMs,
  formatTitleIdentifier as title,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import "./duels.css";

type Change = (field: string, value: string) => void;
function Filters({
  board,
  params,
  change,
  clear,
}: {
  readonly board: DuelBoard;
  readonly params: URLSearchParams;
  readonly change: Change;
  readonly clear: () => void;
}) {
  const dates = ["from", "to"];
  const lists = [
    ["court", "Arena", DuelSummarySchema.shape.court.options],
    ["format", "Format", DuelSummarySchema.shape.format.options],
    ["gear", "Gear", DuelSummarySchema.shape.gear.options],
    ["kit", "Kit", board.kitOptions],
  ] as const;
  const value = (name: string) => params.get(name) ?? "";
  return (
    <div className="duelGrid duelCard">
      {["player", "opponent"].map((name) => (
        <label key={name}>
          {name === "player" ? "Fighter" : "Opponent"}
          <select
            value={value(name)}
            disabled={name === "opponent" && value("player") === ""}
            onChange={(e) => {
              change(name, e.target.value);
            }}
          >
            <option value="">Everyone</option>
            {board.choices
              .filter((p) => name === "player" || p.uuid !== value("player"))
              .map((p) => (
                <option key={p.uuid} value={p.uuid}>
                  {p.name}
                </option>
              ))}
          </select>
        </label>
      ))}
      {lists.map(([name, label, options]) => (
        <label key={name}>
          {label}
          <select
            value={value(name)}
            onChange={(e) => {
              change(name, e.target.value);
            }}
          >
            <option value="">All</option>
            {options.map((item) => (
              <option key={item} value={item}>
                {item === "byo" ? "BYO" : title(item)}
              </option>
            ))}
          </select>
        </label>
      ))}
      {dates.map((name) => (
        <label key={name}>
          {title(name)} (Pacific)
          <input
            type="date"
            value={value(name)}
            onChange={(e) => {
              change(name, e.target.value);
            }}
          />
        </label>
      ))}
      <button type="button" onClick={clear}>
        Reset filters
      </button>
    </div>
  );
}

type Bar = { name: string; value: number; label: string };
function Bars({
  heading,
  rows,
}: {
  readonly heading: string;
  readonly rows: Bar[];
}) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <section className="duelCard">
      <h3>{heading}</h3>
      {rows.length === 0 ? <p>No recorded hits</p> : null}
      {rows.map((row) => (
        <div className="duelBar" key={row.name}>
          <span>{row.name}</span>
          <strong>{row.label}</strong>
          <meter min={0} max={max} value={row.value} aria-label={row.name} />
        </div>
      ))}
    </section>
  );
}

function Charts({
  board,
  personal,
}: {
  readonly board: DuelBoard;
  readonly personal: boolean;
}) {
  const records = (rows: DuelBoard["kits"]) =>
    rows.map((r) => ({
      name: title(r.name),
      value: r.matches,
      label: personal
        ? formatInt(r.wins) + " won / " + formatInt(r.matches)
        : formatInt(r.matches),
    }));
  return (
    <>
      <div className="duelColumns">
        <Bars heading="Matches by kit" rows={records(board.kits)} />
        <Bars heading="Matches by arena" rows={records(board.arenas)} />
        <Bars
          heading="Last 14 active days"
          rows={board.days.slice(-14).map((d) => ({
            name: d.day,
            value: d.matches,
            label: formatCount(d.matches, "match", "matches"),
          }))}
        />
        <Bars
          heading="Damage by weapon"
          rows={board.weapons.map((w) => ({
            name: title(w.name),
            value: w.damage,
            label: formatDecimal(w.damage),
          }))}
        />
      </div>
      <div className="duelCard">
        <h3>Hits by location</h3>
        <p>
          North is at the top. Hit locations use the first 4,000 events per
          match.
        </p>
      </div>
      <div className="duelColumns">
        {board.heat.map((h) => {
          const max = Math.max(1, ...h.cells);
          const cells = h.cells.map((count, position) => ({ count, position }));
          return (
            <figure key={h.court} className="duelCard">
              <figcaption>{title(h.court)}</figcaption>
              <div className="duelHeat">
                {cells.map(({ count, position }) => (
                  <span
                    key={position}
                    style={{
                      backgroundColor:
                        "color-mix(in srgb, var(--storm-accent) " +
                        String((40 * count) / max) +
                        "%, var(--storm-content-alt-bg))",
                    }}
                  >
                    {count === 0 ? "·" : formatInt(count)}
                  </span>
                ))}
              </div>
            </figure>
          );
        })}
      </div>
    </>
  );
}

function Results({
  board,
  params,
  change,
}: {
  readonly board: DuelBoard;
  readonly params: URLSearchParams;
  readonly change: Change;
}) {
  const page = Number(params.get("page") ?? 1);
  const pages = Math.ceil(board.matches / DUEL_PAGE);
  const fighter = board.players.find((p) => p.uuid === params.get("player"));
  if (board.matches === 0)
    return (
      <p className="duelCard" role="status">
        No public duels match these filters.
      </p>
    );
  return (
    <>
      <section className="duelCard">
        <h2>{fighter?.name ?? "Public duels"}</h2>
        <p>
          {formatCount(board.matches, "match", "matches")} ·{" "}
          {fighter === undefined ? null : (
            <>
              {formatInt(fighter.wins)} won ·{" "}
              {formatInt(board.matches - fighter.wins - board.draws)} lost
              ·{" "}
            </>
          )}
          {formatCount(board.draws, "draw")} ·{" "}
          {formatDurationMs(board.durationMs)} played
        </p>
        {fighter === undefined ? null : (
          <details>
            <summary>Combat and equipment totals</summary>
            <Values stats={fighter.stats} />
          </details>
        )}
        {board.players.length === 0 ? null : (
          <Scores players={board.players} career />
        )}
      </section>
      <section className="duelCard">
        <h2>Match history</h2>
        {board.history.map((m) => (
          <MatchRow key={m.id} match={m} />
        ))}
        {pages > 1 || page > 1 ? (
          <div className="duelPager">
            <button
              type="button"
              disabled={page === 1}
              onClick={() => {
                change("page", String(page - 1));
              }}
            >
              Previous
            </button>
            <span>
              Page {formatInt(page)} of {formatInt(pages)}
            </span>
            <button
              type="button"
              disabled={page >= pages}
              onClick={() => {
                change("page", String(page + 1));
              }}
            >
              Next
            </button>
          </div>
        ) : null}
      </section>
      <Charts board={board} personal={fighter !== undefined} />
    </>
  );
}

export function Duels() {
  const [params, setParams] = useState(new URLSearchParams());
  const query = useApiQuery(
    DUEL_API + (params.size === 0 ? "" : "?" + params.toString()),
    DuelBoardSchema,
    "public",
    { keepPreviousData: true },
  );
  const change: Change = (name, value) => {
    const next = new URLSearchParams(params);
    next.delete("page");
    if (name === "player") next.delete("opponent");
    if (value === "") next.delete(name);
    else next.set(name, value);
    setParams(next);
  };
  return (
    <DuelData query={query}>
      {(board) => (
        <div className="duelStack">
          <Filters
            board={board}
            params={params}
            change={change}
            clear={() => {
              setParams(new URLSearchParams());
            }}
          />
          <div
            className="duelStack"
            aria-busy={query.isPlaceholderData}
            inert={query.isPlaceholderData}
          >
            <Results board={board} params={params} change={change} />
          </div>
        </div>
      )}
    </DuelData>
  );
}
