import { useMemo, useState } from "react";
import { CopyIcon, EyeIcon, FilterIcon, TerminalIcon } from "lucide-react";
import {
  Chip,
  ContextMenu,
  DataTable,
  MenuItem,
  MenuSeparator,
  RelativeTime,
  Section,
  Tabs,
  formatBytes,
  formatCount,
  formatDuration,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import {
  cliBlobCommand,
  copyText,
  entryKey,
  namespaceFilterFor,
} from "./helpers.ts";
import type { EntryViewTab, NamespaceFilter, SummaryEntry } from "./types.ts";

const ENTRY_TABS = [
  { value: "largest", label: "Largest entries" },
  { value: "recent", label: "Recent entries" },
] as const;

function LastAccessed({
  epochSecs,
  generatedAt,
}: {
  epochSecs: number;
  generatedAt: number;
}) {
  return epochSecs <= 0 ? (
    "never"
  ) : (
    <RelativeTime value={epochSecs * 1000} now={generatedAt} />
  );
}

function buildEntryColumns(options: {
  readonly generatedAt: number;
  readonly onInspectEntry?: ((entry: SummaryEntry) => void) | undefined;
}): readonly DataTableColumn<SummaryEntry>[] {
  const { generatedAt, onInspectEntry } = options;
  return [
    {
      key: "key",
      header: "Key",
      wrap: true,
      sortValue: (entry) => entry.key,
      render: (entry) =>
        onInspectEntry === undefined ? (
          <span className="ui-mono">{entry.key}</span>
        ) : (
          <button
            type="button"
            className="ci-cache-link-btn ui-mono"
            onClick={() => {
              onInspectEntry(entry);
            }}
          >
            {entry.key}
          </button>
        ),
    },
    {
      key: "namespace",
      header: "Namespace",
      sortValue: (entry) => entry.namespace,
      render: (entry) => (
        <span className="ui-mono ui-muted">{entry.namespace}</span>
      ),
    },
    {
      key: "sizeBytes",
      header: "Size",
      align: "right",
      sortValue: (entry) => entry.sizeBytes,
      exportValue: (entry) => formatBytes(entry.sizeBytes),
      render: (entry) => formatBytes(entry.sizeBytes),
    },
    {
      key: "hitCount",
      header: "Hits",
      align: "right",
      sortValue: (entry) => entry.hitCount,
      render: (entry) => formatCount(entry.hitCount),
    },
    {
      key: "durationMs",
      header: "Build time",
      align: "right",
      sortValue: (entry) => entry.durationMs ?? -1,
      exportValue: (entry) =>
        entry.durationMs === null ? "" : formatDuration(entry.durationMs),
      render: (entry) =>
        entry.durationMs === null ? (
          <span className="ui-zero">—</span>
        ) : (
          <span className="ui-muted">{formatDuration(entry.durationMs)}</span>
        ),
    },
    {
      key: "integrity",
      header: "Integrity",
      sortValue: (entry) => (entry.hasSignatureTag ? 1 : 0),
      exportValue: (entry) =>
        entry.hasSignatureTag
          ? `signed sha256:${entry.sha256Hex}`
          : `sha256:${entry.sha256Hex}`,
      render: (entry) => (
        <span className="ci-cache-inline">
          <span className="ui-mono ui-muted">
            sha256:{entry.sha256Hex.slice(0, 12)}
          </span>
          {entry.hasSignatureTag ? <Chip severity="ok">Signed</Chip> : null}
        </span>
      ),
    },
    {
      key: "lastAccessedAt",
      header: "Last accessed",
      align: "right",
      sortValue: (entry) => entry.lastAccessedAt,
      render: (entry) => (
        <span className="ui-muted">
          <LastAccessed
            epochSecs={entry.lastAccessedAt}
            generatedAt={generatedAt}
          />
        </span>
      ),
    },
  ];
}

export function EntriesSection({
  tab,
  entries,
  generatedAt,
  currentRowKey,
  onCurrentRowChange,
  onInspectEntry,
  onSelectNamespace,
  onTabChange,
}: {
  tab: EntryViewTab;
  entries: readonly SummaryEntry[];
  generatedAt: number;
  currentRowKey?: string | undefined;
  onCurrentRowChange?: ((key: string) => void) | undefined;
  onInspectEntry?: ((entry: SummaryEntry) => void) | undefined;
  onSelectNamespace?: ((next: NamespaceFilter) => void) | undefined;
  onTabChange: (next: EntryViewTab) => void;
}) {
  const [menuTarget, setMenuTarget] = useState<SummaryEntry | null>(null);

  const columns = useMemo(
    () => buildEntryColumns({ generatedAt, onInspectEntry }),
    [generatedAt, onInspectEntry],
  );

  return (
    <Section
      title="Indexed blobs"
      count={String(entries.length)}
      actions={
        <Tabs
          label="Entry sort order"
          options={ENTRY_TABS}
          value={tab}
          onChange={onTabChange}
        />
      }
    >
      <ContextMenu
        label={
          menuTarget === null ? "Blob actions" : `Actions for ${menuTarget.key}`
        }
        targets="tr[data-key]"
        onOpenChange={(open, details) => {
          if (!open || !(details.target instanceof HTMLElement)) {
            setMenuTarget(null);
            return;
          }
          const key = details.target.dataset["key"];
          setMenuTarget(entries.find((item) => entryKey(item) === key) ?? null);
        }}
        menu={
          menuTarget === null ? null : (
            <>
              {onInspectEntry === undefined ? null : (
                <MenuItem
                  icon={EyeIcon}
                  onSelect={() => {
                    onInspectEntry(menuTarget);
                  }}
                >
                  Inspect blob
                </MenuItem>
              )}
              <MenuItem
                icon={CopyIcon}
                onSelect={() => {
                  copyText(menuTarget.key, "blob key");
                }}
              >
                Copy key
              </MenuItem>
              <MenuItem
                icon={CopyIcon}
                onSelect={() => {
                  copyText(menuTarget.sha256Hex, "SHA-256");
                }}
              >
                Copy SHA-256
              </MenuItem>
              {onSelectNamespace === undefined ? null : (
                <MenuItem
                  icon={FilterIcon}
                  onSelect={() => {
                    onSelectNamespace(namespaceFilterFor(menuTarget.namespace));
                  }}
                >
                  Scope to {menuTarget.namespace}
                </MenuItem>
              )}
              <MenuSeparator />
              <MenuItem
                icon={TerminalIcon}
                onSelect={() => {
                  copyText(cliBlobCommand(menuTarget), "blob jq command");
                }}
              >
                Copy CLI jq command
              </MenuItem>
            </>
          )
        }
      >
        <DataTable
          caption="Indexed cache blobs"
          hideCaption
          rows={entries}
          rowKey={entryKey}
          rowLabel={(entry) => entry.key}
          columns={columns}
          exportFilename="ci-cache-blobs"
          initialCap={Number.POSITIVE_INFINITY}
          emptyMessage="No cached blobs match the current filter."
          keyboardNavigation={onInspectEntry !== undefined}
          currentRowKey={currentRowKey}
          onCurrentRowChange={onCurrentRowChange}
          onRowOpen={onInspectEntry}
          stack
        />
      </ContextMenu>
    </Section>
  );
}
