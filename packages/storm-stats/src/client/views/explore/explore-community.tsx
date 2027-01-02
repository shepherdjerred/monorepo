import {
  formatDateTime,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { ResponsiveTable } from "@shepherdjerred/storm-stats/client/components/sortable-table.tsx";
import type { ExploreResponse } from "@shepherdjerred/storm-stats/shared/explore.ts";
import { Download } from "./explore-tools.tsx";

function count(value: number | null) {
  return value === null ? "—" : formatInt(value);
}

function Figure({
  label,
  value,
  detail,
}: {
  label: string;
  value: number | null;
  detail: string;
}) {
  return (
    <div className="kpi-card">
      <div className="kpi-label">{label}</div>
      <div className="kpi-value">{count(value)}</div>
      <div className="kpi-detail">{detail}</div>
    </div>
  );
}

export function ExploreCommunity({ data }: { data: ExploreResponse }) {
  const report = data.community;
  if (!report) return null;
  const coverage =
    report.friendsUpdatedAt === null
      ? "Awaiting a friendship snapshot"
      : "As of " + formatDateTime(report.friendsUpdatedAt);
  return (
    <section className="panel">
      <div className="panel-header">
        <h2>Playing together · {data.current.coverage} coverage</h2>
      </div>
      <div className="kpi-grid">
        <Figure
          label="Town members"
          value={report.townKnown === 0 ? null : report.townMembers}
          detail={
            "Of " + count(report.townKnown) + " visitors with a town snapshot"
          }
        />
        <Figure
          label="Played together"
          value={report.playedTogether}
          detail={"Of " + count(report.sampled) + " players with world records"}
        />
        <Figure
          label="Current friendships"
          value={report.friendships}
          detail={coverage}
        />
        <Figure
          label="Players with friends"
          value={report.playersWithFriends}
          detail="Current server-wide total"
        />
      </div>
      <p className="explore-note">
        Town membership uses the latest snapshot for players who visited during
        these dates. Playing together means overlapping time in the same
        recorded world. Friend counts use the current server snapshot. A dash
        means records are missing or stale.
      </p>
    </section>
  );
}

export function ExploreAcquisition({ data }: { data: ExploreResponse }) {
  const report = data.acquisition;
  if (!report) return null;
  const { web, sources } = report;
  const observed = data.current.coverage !== "unavailable";
  const joins = sources.reduce((sum, row) => sum + row.sessions, 0);
  const bounces = sources.reduce((sum, row) => sum + row.bounces, 0);
  const game = (amount: number) => (observed || amount > 0 ? amount : null);
  return (
    <>
      <section aria-label="Acquisition totals" className="kpi-grid">
        <Figure
          label="Landing page views"
          value={web.visits}
          detail={"Web coverage · " + web.coverage}
        />
        <Figure
          label="Address copies"
          value={web.copies}
          detail="Successful address copies, excluding ports"
        />
        <Figure
          label="Successful joins"
          value={game(joins)}
          detail="Session starts, including repeat visits"
        />
        <Figure
          label="Bounces"
          value={game(bounces)}
          detail="Unsuccessful connection attempts"
        />
      </section>
      <section className="panel">
        <div className="panel-header">
          <h2>
            Existing join addresses · {data.current.coverage} game coverage
          </h2>
          <Download
            label="Joins"
            name={"joins-" + data.current.from}
            rows={[
              ["address", "joins", "first_joins", "bounces"],
              ...sources.map((row) => [
                row.address,
                game(row.sessions),
                game(row.firstJoins),
                game(row.bounces),
              ]),
            ]}
          />
        </div>
        <ResponsiveTable
          compact
          caption="Server joins and bounces by public address"
        >
          <thead>
            <tr>
              <th scope="col">Address</th>
              <th scope="col">Joins</th>
              <th scope="col">First joins</th>
              <th scope="col">Bounces</th>
            </tr>
          </thead>
          <tbody>
            {sources.map((row) => (
              <tr key={row.address}>
                <th scope="row">
                  {row.address === "unattributed"
                    ? "Unattributed"
                    : row.address}
                </th>
                <td>{count(game(row.sessions))}</td>
                <td>{count(game(row.firstJoins))}</td>
                <td>{count(game(row.bounces))}</td>
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
        <p className="explore-note">
          Web counts cover the Storm home, join and campaign pages over the last
          90 Pacific days. Copies are site totals. Partial coverage includes
          today or missing dates. First joins count the first recorded session
          when it matches the player’s first day. Missing and unrecognized
          addresses stay unattributed. Web and game counts are independent. No
          browser visit is matched to a player.
        </p>
      </section>
    </>
  );
}
