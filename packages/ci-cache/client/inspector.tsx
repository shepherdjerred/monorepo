import {
  Button,
  Chip,
  CodeBlock,
  CopyButton,
  DescriptionList,
  ExactTime,
  RelativeTime,
  Sheet,
  SheetClose,
  formatBytes,
  formatCount,
  formatDuration,
  type DescriptionItem,
} from "@shepherdjerred/console-ui";
import {
  cliBlobCommand,
  cliLogsCommand,
  namespaceFilterFor,
} from "./helpers.ts";
import type { NamespaceFilter, SummaryEntry } from "./types.ts";

export function BlobInspectorSheet({
  entry,
  generatedAt,
  onOpenChange,
  onScopeNamespace,
}: {
  readonly entry: SummaryEntry | null;
  readonly generatedAt: number;
  readonly onOpenChange: (open: boolean) => void;
  readonly onScopeNamespace: (next: NamespaceFilter) => void;
}) {
  if (entry === null) {
    return null;
  }

  const blobCli = cliBlobCommand(entry);
  const logsCli = cliLogsCommand();
  const targetScope = namespaceFilterFor(entry.namespace);

  const items: DescriptionItem[] = [
    {
      label: "Key",
      mono: true,
      wide: true,
      value: (
        <span className="ci-cache-inline">
          <span>{entry.key}</span>
          <CopyButton text={entry.key} label="Copy blob key" />
        </span>
      ),
    },
    { label: "Namespace", mono: true, value: entry.namespace },
    { label: "Protocol", value: entry.protocol },
    { label: "Size", mono: true, value: formatBytes(entry.sizeBytes) },
    { label: "Hits", mono: true, value: formatCount(entry.hitCount) },
    {
      label: "Build duration",
      mono: true,
      value: entry.durationMs === null ? "—" : formatDuration(entry.durationMs),
    },
    {
      label: "Integrity",
      value: entry.hasSignatureTag ? (
        <Chip severity="ok">Signed</Chip>
      ) : (
        <Chip>Unsigned</Chip>
      ),
    },
    {
      label: "SHA-256",
      mono: true,
      wide: true,
      value: (
        <span className="ci-cache-inline">
          <span>{entry.sha256Hex}</span>
          <CopyButton text={entry.sha256Hex} label="Copy SHA-256" />
        </span>
      ),
    },
    {
      label: "Created",
      value: (
        <span className="ci-cache-inline">
          <RelativeTime value={entry.createdAt * 1000} now={generatedAt} />
          <span className="ui-muted">
            (<ExactTime value={entry.createdAt * 1000} precision="minute" />)
          </span>
        </span>
      ),
    },
    {
      label: "Last accessed",
      value:
        entry.lastAccessedAt <= 0 ? (
          "never"
        ) : (
          <span className="ci-cache-inline">
            <RelativeTime
              value={entry.lastAccessedAt * 1000}
              now={generatedAt}
            />
            <span className="ui-muted">
              (
              <ExactTime
                value={entry.lastAccessedAt * 1000}
                precision="minute"
              />
              )
            </span>
          </span>
        ),
    },
  ];

  return (
    <Sheet
      open
      onOpenChange={onOpenChange}
      side="right"
      size="md"
      title="Blob details"
      description="Read-only metadata from the CI cache SQLite index."
      actions={
        <>
          <Button
            onClick={() => {
              onScopeNamespace(targetScope);
              onOpenChange(false);
            }}
          >
            Scope to {entry.namespace}
          </Button>
          <SheetClose render={<Button />}>Close</SheetClose>
        </>
      }
    >
      <div className="ci-cache-sheet-stack">
        <DescriptionList layout="rail" label="Blob metadata" items={items} />

        <div className="ci-cache-cli-block">
          <div className="ci-cache-cli-head">
            <span className="ui-strong">Inspect via CLI</span>
            <CopyButton text={blobCli} label="Copy jq command" variant="text" />
          </div>
          <CodeBlock code={blobCli} label="Blob inspection CLI command" wrap />
        </div>

        <div className="ci-cache-cli-block">
          <div className="ci-cache-cli-head">
            <span className="ui-strong">Server logs</span>
            <CopyButton
              text={logsCli}
              label="Copy kubectl command"
              variant="text"
            />
          </div>
          <CodeBlock code={logsCli} label="CI cache logs CLI command" wrap />
        </div>
      </div>
    </Sheet>
  );
}
