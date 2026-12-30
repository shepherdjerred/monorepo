import {
  FileCode2Icon,
  LayersIcon,
  RefreshCwIcon,
  TerminalIcon,
  type LucideIcon,
} from "lucide-react";
import { formatBytes, type PaletteSections } from "@shepherdjerred/console-ui";
import {
  cliLogsCommand,
  cliMetricsCommand,
  cliSummaryCommand,
  copyText,
  entryKey,
} from "./helpers.ts";
import type { NamespaceFilter, SummaryEntry } from "./types.ts";

export type NamespaceOption = {
  readonly value: NamespaceFilter;
  readonly label: string;
  readonly hint: string;
  readonly icon: LucideIcon;
};

/** Builds local ⌘K command-palette sections for namespaces, actions, and loaded blobs. */
export function buildCachePaletteSections(options: {
  readonly namespaceOptions: readonly NamespaceOption[];
  readonly entries: readonly SummaryEntry[];
  readonly onSelectNamespace: (next: NamespaceFilter) => void;
  readonly onInspectEntry?: ((entry: SummaryEntry) => void) | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly onToggleTab?: (() => void) | undefined;
}): PaletteSections<undefined> {
  const inspect = options.onInspectEntry;
  const blobSection: PaletteSections<undefined> =
    inspect !== undefined && options.entries.length > 0
      ? [
          {
            heading: "Indexed blobs",
            items: options.entries.map((entry) => ({
              id: `ci-cache:blob:${entryKey(entry)}`,
              label: entry.key,
              detail: `${entry.namespace} · ${formatBytes(entry.sizeBytes)}`,
              icon: FileCode2Icon,
              keywords: `${entry.namespace} ${entry.protocol} ${entry.sha256Hex.slice(0, 12)}`,
              run: () => {
                inspect(entry);
              },
            })),
          },
        ]
      : [];

  return [
    {
      heading: "Namespaces",
      items: options.namespaceOptions.map((option) => ({
        id: `ci-cache:ns:${option.value}`,
        label: option.label,
        hint: option.hint,
        icon: option.icon,
        run: () => {
          options.onSelectNamespace(option.value);
        },
      })),
    },
    {
      heading: "Actions",
      items: [
        ...(options.onRefresh === undefined
          ? []
          : [
              {
                id: "ci-cache:action:refresh",
                label: "Refresh cache telemetry",
                hint: "r",
                icon: RefreshCwIcon,
                keywords: "reload fetch summary",
                run: () => {
                  options.onRefresh?.();
                },
              },
            ]),
        ...(options.onToggleTab === undefined
          ? []
          : [
              {
                id: "ci-cache:action:toggle-tab",
                label: "Switch Largest / Recent blobs",
                hint: "t",
                icon: LayersIcon,
                keywords: "tab sort entries",
                run: () => {
                  options.onToggleTab?.();
                },
              },
            ]),
        {
          id: "ci-cache:cli:summary",
          label: "Copy summary CLI command",
          detail: "curl | jq",
          icon: TerminalIcon,
          keywords: "cli api summary jq",
          run: () => {
            copyText(cliSummaryCommand(), "summary CLI command");
          },
        },
        {
          id: "ci-cache:cli:metrics",
          label: "Copy Prometheus metrics command",
          detail: "curl | rg",
          icon: TerminalIcon,
          keywords: "cli metrics prometheus",
          run: () => {
            copyText(cliMetricsCommand(), "metrics CLI command");
          },
        },
        {
          id: "ci-cache:cli:logs",
          label: "Copy ci-cache pod logs command",
          detail: "kubectl",
          icon: TerminalIcon,
          keywords: "cli kubectl logs",
          run: () => {
            copyText(cliLogsCommand(), "kubectl logs command");
          },
        },
      ],
    },
    ...blobSection,
  ];
}
