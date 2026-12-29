import { Banner, Button, Section, State } from "@shepherdjerred/console-ui";
import type { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { LinkItem } from "#shared/contract.ts";
import type { KindCounts } from "./directory-sections.tsx";
import { LinksTable } from "./links-table.tsx";
import { errorMessage } from "./trpc.ts";

/** The headline figures under the header bar; dashes until the first load. */
export function summaryFigures(
  counts: KindCounts,
  links: readonly LinkItem[],
  loaded: boolean,
) {
  const figure = (value: number): string => (loaded ? String(value) : "—");
  const clicks = links.reduce((total, item) => total + (item.clicks ?? 0), 0);
  return [
    { label: "Links", value: figure(counts.all) },
    { label: "Manual", value: figure(counts.manual) },
    { label: "Tailnet", value: figure(counts.ingress) },
    { label: "Public sites", value: figure(counts.site) },
    { label: "Clicks", value: figure(clicks) },
  ];
}

type LinksSectionProps = {
  directory: Loaded<{ items: readonly LinkItem[]; totalCount: number }>;
  writesEnabled: boolean;
  deletingShort: string | null;
  currentRowKey?: string | undefined;
  onCurrentRowChange?: ((key: string) => void) | undefined;
  onRetry: () => void;
  onEdit: (item: LinkItem) => void;
  onOverride: (item: LinkItem) => void;
  onDelete: (item: LinkItem) => void;
  onCopyShortlink?: (item: LinkItem) => void;
  onCopyDestination?: (item: LinkItem) => void;
};

/** The links section: the table, or its loading and error line. */
export function LinksSection({
  directory,
  onRetry,
  ...table
}: LinksSectionProps) {
  return (
    <Section id="links" title="Links">
      <LoadingBlock
        values={{ directory }}
        fallback={<State kind="loading">Loading shortlink directory…</State>}
        renderError={([failure]) => (
          <State kind="error" action={<Button onClick={onRetry}>Retry</Button>}>
            {errorMessage(failure.error, "Unable to load shortlink directory.")}
          </State>
        )}
      >
        {({ directory: data }, { errors }) => (
          <>
            {errors.length > 0 && (
              <Banner severity="warning" role="status">
                Showing the last known links. Refresh failed.
              </Banner>
            )}
            <LinksTable {...table} {...data} />
          </>
        )}
      </LoadingBlock>
    </Section>
  );
}
