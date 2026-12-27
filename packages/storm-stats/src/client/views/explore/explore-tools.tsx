import { useState } from "react";
import { navigate } from "@shepherdjerred/storm-stats/client/router.ts";
import type {
  ExploreMetric,
  ExploreQuery,
  ExploreResponse,
  Horizon,
  Milestone,
} from "@shepherdjerred/storm-stats/shared/explore.ts";

type Change = Partial<Record<keyof ExploreQuery, string | number | undefined>>;
export type ExploreProps = {
  data: ExploreResponse;
  filters: ExploreQuery;
  update: (changes: Change) => void;
};

export const metrics: Record<ExploreMetric, string> = {
  players: "Players",
  newPlayers: "New players",
  returningPlayers: "Returning players",
  activeHours: "Active hours",
  connectedHours: "Connected hours",
  sessions: "Sessions",
};
export const milestones: Record<Milestone, string> = {
  ten: "10 active minutes in first session",
  spawn: "Left spawn",
  town: "In a town",
  quest: "Completed a quest",
};
export const windows: Record<Horizon, string> = {
  d1: "Day 1",
  d7: "Day 7",
  d30: "Day 30",
  w1: "Week 1",
  w2: "Week 2",
  w4: "Week 4",
};
export const clearSelection = {
  day: undefined,
  cohort: undefined,
  horizon: undefined,
  result: undefined,
};

export function makeUpdate(
  search: string,
  data: ExploreResponse,
): ExploreProps["update"] {
  return (changes) => {
    const params = new URLSearchParams(search);
    params.delete("page");
    for (const [key, value] of Object.entries(changes)) {
      if (value === undefined || value === "") params.delete(key);
      else params.set(key, String(value));
    }
    // Pin a selected date or cohort so shared links survive the moving range.
    if (changes.day !== undefined || changes.cohort !== undefined) {
      params.delete("range");
      params.set("from", data.current.from);
      params.set("to", data.current.to);
    }
    navigate("/explore?" + params.toString(), { preserveScroll: true });
  };
}

export function ShareView({
  search,
  data,
}: {
  search: string;
  data: ExploreResponse;
}) {
  const [message, setMessage] = useState("");
  async function copy() {
    const url = new URL("/explore", globalThis.location.origin);
    url.search = search;
    url.searchParams.delete("range");
    url.searchParams.set("from", data.current.from);
    url.searchParams.set("to", data.current.to);
    try {
      await navigator.clipboard.writeText(url.href);
      setMessage("Link copied with fixed dates.");
    } catch {
      setMessage(url.href);
    }
  }
  return (
    <>
      <button
        type="button"
        className="btn"
        onClick={() => {
          void copy();
        }}
      >
        Copy link
      </button>
      {message && (
        <span className="explore-message" role="status">
          {message}
        </span>
      )}
    </>
  );
}

type CsvValue = string | number | null;

function csvCell(value: CsvValue): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const safe = /^\s*[=+@-]/u.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function Download({
  name,
  rows,
  label,
}: {
  name: string;
  rows: CsvValue[][];
  label: string;
}) {
  function download() {
    const csv = rows
      .map((row) => row.map((cell) => csvCell(cell)).join(","))
      .join("\r\n");
    const href = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = href;
    link.download = "storm-" + name + ".csv";
    link.click();
    globalThis.setTimeout(() => {
      URL.revokeObjectURL(href);
    }, 1000);
  }
  return (
    <button
      type="button"
      className="btn"
      onClick={download}
      disabled={rows.length < 2}
    >
      {label} CSV
    </button>
  );
}
