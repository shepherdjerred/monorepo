import { Section as SectionBlock } from "@shepherdjerred/console-ui";
import { useHiddenConsoles } from "@shepherdjerred/console-ui/components/shell/hidden-consoles.ts";
import { ExternalLinkIcon } from "lucide-react";

import { APPS, TOOLS, type ExternalEntry } from "./external-links.ts";
import { useOpsHomeHeader } from "./ops/home-overview.tsx";
import { PageHeading } from "./ops/ops-ui.tsx";
import { PeriodicTableSection } from "./periodic-table/periodic-table-section.tsx";
import { useRegistry } from "./platform/registry.tsx";

function ExternalGroup({
  title,
  entries,
}: {
  readonly title: string;
  readonly entries: readonly ExternalEntry[];
}): React.JSX.Element {
  const id = `launcher-${title.toLowerCase()}`;
  return (
    <div className="launcher-group">
      <h3 className="launcher-group-label" id={id}>
        {title}
      </h3>
      <ul className="launcher-grid" aria-labelledby={id}>
        {entries.map((entry) => (
          <li key={entry.id}>
            <a
              className="launcher-card"
              href={entry.url}
              target="_blank"
              rel="noreferrer"
            >
              <entry.icon aria-hidden="true" />
              <span>{entry.label}</span>
              <ExternalLinkIcon
                className="launcher-external"
                aria-hidden="true"
              />
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Launcher(): React.JSX.Element {
  const hidden = useHiddenConsoles();
  return (
    <SectionBlock title="Launcher">
      <div className="launcher-groups">
        <ExternalGroup
          title="Apps"
          entries={APPS.filter(({ id }) => !hidden.includes(id))}
        />
        <ExternalGroup title="Tools" entries={TOOLS} />
      </div>
    </SectionBlock>
  );
}

/**
 * The landing page: a header bar with the attention filter and the
 * snapshot's age, every module's Home block (the ops overview first so Areas
 * opens on the first screen), the Homelab Periodic Table of all catalog
 * services, then a launcher for the other apps and the tools. The app's own
 * pages are in the sidebar. Both the periodic table and launcher stay usable
 * when a module's data is unavailable.
 */
export function HomePage(): React.JSX.Element {
  const { modules } = useRegistry();
  const header = useOpsHomeHeader();
  return (
    <main className="home">
      <title>Home · Hub</title>
      <PageHeading title="Home" {...header} />
      {modules.flatMap((module) =>
        (module.homeCards ?? []).map((entry) => (
          <entry.card key={`${module.id}:${entry.id}`} />
        )),
      )}
      <PeriodicTableSection />
      <Launcher />
    </main>
  );
}
