import {
  createContext,
  useContext,
  useId,
  useState,
  type ReactNode,
} from "react";
import { formatInt } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import "@shepherdjerred/storm-stats/client/styles/leaderboards.css";

const STORAGE_KEY = "storm-stats:find-me";
const FindMeContext = createContext("");

export function useFindMeName() {
  return useContext(FindMeContext).trim();
}

/** Minecraft names ignore case, and a stray space should not hide a player. */
export function isSamePlayerName(name: string, wanted: string): boolean {
  const cleaned = wanted.trim().toLowerCase();
  return cleaned !== "" && name.toLowerCase() === cleaned;
}

function readSavedName(): string {
  return typeof localStorage === "undefined"
    ? ""
    : (localStorage.getItem(STORAGE_KEY) ?? "");
}

/** A name box above a page's leaderboards, remembered in this browser only. */
export function FindMe({ children }: { readonly children: ReactNode }) {
  const [name, setName] = useState(readSavedName);
  const inputId = useId();

  return (
    <FindMeContext value={name}>
      <search aria-label="Find me on the leaderboards">
        <div className="field find-me">
          <label htmlFor={inputId}>Find me</label>
          <input
            id={inputId}
            type="search"
            value={name}
            maxLength={32}
            autoComplete="off"
            spellCheck={false}
            placeholder="Your Minecraft name"
            onChange={(event) => {
              const next = event.target.value;
              setName(next);
              localStorage.setItem(STORAGE_KEY, next);
            }}
          />
        </div>
      </search>
      {children}
    </FindMeContext>
  );
}

/** Says where the named player is on one leaderboard. */
export function FindMeResult<Row extends { readonly name: string }>({
  rows,
  ranks,
  paged = false,
}: {
  readonly rows: readonly Row[];
  readonly ranks: ReadonlyMap<Row, number>;
  readonly paged?: boolean;
}) {
  const wanted = useContext(FindMeContext);
  if (wanted.trim() === "") {
    return null;
  }
  const row = rows.find((candidate) =>
    isSamePlayerName(candidate.name, wanted),
  );
  const rank = row === undefined ? undefined : ranks.get(row);
  return (
    <span className="find-me-result">
      {row === undefined || rank === undefined
        ? paged
          ? "Not on this page"
          : "Not on this leaderboard"
        : `${row.name} is #${formatInt(rank)}`}
    </span>
  );
}

/** A leaderboard row led by its place, marked when it is the named player's. */
export function RankedRow({
  name,
  rank,
  children,
}: {
  readonly name: string;
  readonly rank: number | undefined;
  readonly children: ReactNode;
}) {
  const isMe = isSamePlayerName(name, useContext(FindMeContext));
  return (
    <tr
      className={isMe ? "is-me" : undefined}
      aria-current={isMe ? "true" : undefined}
    >
      <td data-label="Rank" className="rank-col mono">
        {rank === undefined ? "—" : `#${formatInt(rank)}`}
      </td>
      {children}
    </tr>
  );
}

export function RankTh() {
  return (
    <th scope="col" className="rank-col">
      Rank
    </th>
  );
}
