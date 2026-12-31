import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { ChevronDown, History } from "lucide-react";
import { InstallBand } from "#src/components/public/install-band.tsx";
import { PageHero } from "#src/components/public/page-hero.tsx";
import type { ChangelogEntry } from "#src/data/changelog-builder.tsx";
import { formatChangelogDate } from "#src/data/changelog.tsx";

/** How many releases and patches show before the reader asks for more. */
const FEATURED = 3;
const RECENT_PATCHES = 2;

function Feature({ entry }: { entry: ChangelogEntry }) {
  return (
    <Panel asChild>
      <article className="news-feature">
        <p className="news-date">{formatChangelogDate(entry)}</p>
        <h2 className="news-feature__title">{entry.banner}</h2>
        {entry.text}
      </article>
    </Panel>
  );
}

/** One entry that opens in place to what changed. */
function EntryRow({
  entry,
  name,
}: {
  entry: ChangelogEntry;
  name: ChangelogEntry["banner"];
}) {
  return (
    <details className="news-row">
      <summary>
        <RowIcon>
          <History size={20} aria-hidden="true" />
        </RowIcon>
        <span className="news-row__words">
          <b>{name}</b>
          <span className="news-date">{formatChangelogDate(entry)}</span>
        </span>
        <ChevronDown className="news-row__chevron" size={18} aria-hidden />
      </summary>
      <div className="news-row__body">{entry.text}</div>
    </details>
  );
}

function PatchRow({ entry }: { entry: ChangelogEntry }) {
  return <EntryRow entry={entry} name={`Patch ${String(entry.patch)}`} />;
}

function Patches({ entries }: { entries: readonly ChangelogEntry[] }) {
  const older = entries.slice(RECENT_PATCHES);
  return (
    <Panel asChild>
      <section aria-labelledby="news-patches">
        <h2 id="news-patches" className="public-heading">
          Patches
        </h2>
        {entries.slice(0, RECENT_PATCHES).map((entry) => (
          <PatchRow key={entry.date} entry={entry} />
        ))}
        {older.length > 0 && (
          <details className="news-more">
            <summary className="scout-chip scout-chip--ghost">See all</summary>
            {older.map((entry) => (
              <PatchRow key={entry.date} entry={entry} />
            ))}
          </details>
        )}
      </section>
    </Panel>
  );
}

export function WhatsNew({ entries }: { entries: readonly ChangelogEntry[] }) {
  const releases = entries.filter((entry) => entry.patch === undefined);
  const patches = entries.filter((entry) => entry.patch !== undefined);
  const [latest, ...pair] = releases.slice(0, FEATURED);
  const earlier = releases.slice(FEATURED);
  return (
    <>
      <PageHero title="What's new" />
      {latest !== undefined && <Feature entry={latest} />}
      {pair.length > 0 && (
        <div className="news-pair">
          {pair.map((entry, index) => (
            // Two releases can share a day, so the date alone is no key.
            <Feature key={`${entry.date}-${String(index)}`} entry={entry} />
          ))}
        </div>
      )}
      {patches.length > 0 && <Patches entries={patches} />}
      {earlier.length > 0 && (
        <Panel asChild>
          <section aria-labelledby="news-earlier">
            <h2 id="news-earlier" className="public-heading">
              Earlier
            </h2>
            {earlier.map((entry, index) => (
              // Two releases can share a day, so the date alone is no key.
              <EntryRow
                key={`${entry.date}-${String(index)}`}
                entry={entry}
                name={entry.banner}
              />
            ))}
          </section>
        </Panel>
      )}
      <InstallBand location="whatsnew" />
    </>
  );
}
