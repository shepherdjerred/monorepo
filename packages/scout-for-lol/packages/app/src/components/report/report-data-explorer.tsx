import type { DiscordGuildId } from "@scout-for-lol/data";
import { useState, type Dispatch, type SetStateAction } from "react";
import { Copy, CornerDownLeft, Plus, Trash2 } from "lucide-react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { StaleState } from "@scout-for-lol/design-system/domain/states";
import { scoutQlSourceCatalog } from "@scout-for-lol/data/model/scoutql/catalog/catalog-columns.ts";
import { Button } from "@scout-for-lol/design-system/components/button";
import { ClipboardError } from "#src/components/clipboard-error.tsx";
import { ErrorPanel } from "#src/components/chrome/route-error-panel.tsx";
import { ExplorerResults } from "#src/components/report/explorer-results.tsx";
import { Input } from "@scout-for-lol/design-system/components/forms/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@scout-for-lol/design-system/components/forms/select";
import { type RouterOutputs, useTRPC } from "#src/lib/query/trpc.ts";
import { track } from "#src/lib/analytics.ts";
import { copyToClipboard } from "#src/lib/clipboard.ts";

async function copyColumnId(
  value: string,
  setCopyError: (value: boolean) => void,
): Promise<void> {
  const copied = await copyToClipboard(value);
  setCopyError(!copied);
  if (copied) track("data_explorer_action", { action: "copy_column_id" });
}

type ExplorerTableId = "match_participants" | "prematch_participants";

/**
 * Which of the explorer's raw lake columns ScoutQL will actually resolve on
 * the selected source. Inserting a column the language has no name for
 * produces an unknown-identifier error, so the answer comes from the source
 * catalog rather than a list kept here: a column the lake gains is offered the
 * day the catalog has it, and internal partitioning columns never are.
 */
function insertableColumnIds(tableId: ExplorerTableId): ReadonlySet<string> {
  const catalog = scoutQlSourceCatalog(tableId);
  if (catalog === undefined) {
    throw new Error(`No ScoutQL source catalog for "${tableId}".`);
  }
  return new Set(catalog.columns.keys());
}

type ExplorerOperator = "eq" | "contains" | "gte" | "lte";
type ExplorerFilter = {
  id: string;
  column: string;
  operator: ExplorerOperator;
  value: string;
};

export function ReportDataExplorer(props: {
  guildId: DiscordGuildId;
  onInsertIdentifier: (identifier: string) => void;
}) {
  const trpc = useTRPC();
  const [tableId, setTableId] = useState<ExplorerTableId>("match_participants");
  const schemaQuery = useQuery(
    trpc.report.dataExplorerSchema.queryOptions({ guildId: props.guildId }),
  );

  return (
    <section className="report-data-explorer space-y-4 border-t border-border pt-6">
      <h3 className="text-base font-semibold">Data explorer</h3>
      <LoadingBlock
        values={{ schema: Loaded.fromQuery(schemaQuery) }}
        renderError={(errors) => (
          <ErrorPanel
            title="Unable to load report data schema"
            detail={Loaded.messageOf(errors[0].error)}
            onRetry={() => {
              void schemaQuery.refetch();
            }}
          />
        )}
      >
        {({ schema }, meta) => {
          const table = schema.find((entry) => entry.id === tableId);
          if (table === undefined) {
            throw new Error(`No report data schema for "${tableId}".`);
          }
          return (
            <>
              <p className="text-sm text-scout-subtle">{table.description}</p>
              <StaleState errors={meta.errors} />
              <ReportDataTable
                key={props.guildId}
                {...props}
                schema={schema}
                table={table}
                tableId={tableId}
                onTableChange={setTableId}
              />
            </>
          );
        }}
      </LoadingBlock>
    </section>
  );
}

type ExplorerSchema = RouterOutputs["report"]["dataExplorerSchema"];

function defaultColumnIds(table: ExplorerSchema[number]): string[] {
  return table.columns
    .filter((column) => column.defaultVisible)
    .map((column) => column.id);
}

function ReportDataTable(props: {
  guildId: DiscordGuildId;
  schema: ExplorerSchema;
  table: ExplorerSchema[number];
  tableId: ExplorerTableId;
  onTableChange: (tableId: ExplorerTableId) => void;
  onInsertIdentifier: (identifier: string) => void;
}) {
  const { table, tableId } = props;
  const trpc = useTRPC();
  const [selectedColumns, setSelectedColumns] = useState(() =>
    defaultColumnIds(table),
  );
  const [filters, setFilters] = useState<ExplorerFilter[]>([]);
  const [sortColumn, setSortColumn] = useState(table.defaultSort);
  const [sortDirection, setSortDirection] = useState<"asc" | "desc">("desc");
  const [cursor, setCursor] = useState(0);
  const [copyError, setCopyError] = useState(false);
  const pageSize = 25;
  const insertable = insertableColumnIds(tableId);

  const browseQuery = useQuery(
    trpc.report.browseData.queryOptions(
      {
        guildId: props.guildId,
        table: tableId,
        columns:
          selectedColumns.length === 0 ? ["player_alias"] : selectedColumns,
        filters: filters
          .filter((filter) => filter.value.trim().length > 0)
          .map((filter) => ({
            column: filter.column,
            operator: filter.operator,
            value: filter.value,
          })),
        sort:
          sortColumn.length === 0
            ? null
            : { column: sortColumn, direction: sortDirection },
        cursor,
        pageSize,
      },
      {
        enabled: selectedColumns.length > 0,
        // Keep the current rows visible while the next page/filter loads.
        placeholderData: keepPreviousData,
      },
    ),
  );

  return (
    <>
      <div className="grid gap-3 md:grid-cols-[minmax(12rem,0.7fr)_1fr]">
        <Select
          value={tableId}
          onValueChange={(value) => {
            if (
              value !== "match_participants" &&
              value !== "prematch_participants"
            )
              return;
            const nextTable = props.schema.find((entry) => entry.id === value);
            if (nextTable === undefined || value === tableId) return;
            setSelectedColumns(defaultColumnIds(nextTable));
            setSortColumn(nextTable.defaultSort);
            setFilters([]);
            setCursor(0);
            props.onTableChange(value);
            track("data_explorer_action", { action: "table_switch" });
          }}
        >
          <SelectTrigger aria-label="Data table">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {props.schema.map((entry) => (
              <SelectItem key={entry.id} value={entry.id}>
                {entry.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <div className="space-y-2">
          {columnGroups(table.columns).map(([group, columns]) => (
            <fieldset key={group} className="space-y-1">
              <legend className="text-xs font-medium text-scout-subtle">
                {group}
              </legend>
              <div className="flex flex-wrap gap-2">
                {columns.map((column) => (
                  <span
                    key={column.id}
                    className="flex items-center gap-2 rounded border border-border px-2 py-1 text-xs"
                    title={column.description}
                  >
                    <label className="flex items-center gap-2">
                      <input
                        name="columns"
                        value={column.id}
                        type="checkbox"
                        className="size-6 shrink-0"
                        checked={selectedColumns.includes(column.id)}
                        onChange={() => {
                          setSelectedColumns((current) =>
                            current.includes(column.id)
                              ? current.filter((id) => id !== column.id)
                              : [...current, column.id],
                          );
                          setCursor(0);
                        }}
                      />
                      {column.label}
                    </label>
                    <button
                      type="button"
                      className="size-6 shrink-0"
                      aria-label={`Copy ${column.id}`}
                      title={`Copy ${column.id}`}
                      onClick={() => {
                        void copyColumnId(column.id, setCopyError);
                      }}
                    >
                      <Copy className="size-3" />
                    </button>
                    {insertable.has(column.id) && (
                      <button
                        type="button"
                        className="size-6 shrink-0"
                        aria-label={`Insert ${column.id} into query`}
                        title={`Insert ${column.id} into query`}
                        onClick={() => {
                          props.onInsertIdentifier(column.id);
                          track("data_explorer_action", {
                            action: "insert_identifier",
                          });
                        }}
                      >
                        <CornerDownLeft className="size-3" />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            </fieldset>
          ))}
        </div>
      </div>

      <ClipboardError visible={copyError} />

      <div className="space-y-2">
        {filters.map((filter) => (
          <div
            key={filter.id}
            className="grid gap-2 sm:grid-cols-[1fr_9rem_1fr_auto]"
          >
            <Select
              value={filter.column}
              onValueChange={(column) => {
                updateFilter(filters, setFilters, filter.id, { column });
                setCursor(0);
              }}
            >
              <SelectTrigger aria-label="Filter column">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {table.columns.map((column) => (
                  <SelectItem key={column.id} value={column.id}>
                    {column.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={filter.operator}
              onValueChange={(operator) => {
                const parsed = (["eq", "contains", "gte", "lte"] as const).find(
                  (candidate) => candidate === operator,
                );
                if (parsed === undefined) return;
                updateFilter(filters, setFilters, filter.id, {
                  operator: parsed,
                });
                setCursor(0);
              }}
            >
              <SelectTrigger aria-label="Filter operator">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="eq">Equals</SelectItem>
                <SelectItem value="contains">Contains</SelectItem>
                <SelectItem value="gte">At least</SelectItem>
                <SelectItem value="lte">At most</SelectItem>
              </SelectContent>
            </Select>
            <Input
              name="filterValue"
              aria-label="Filter value"
              value={filter.value}
              onChange={(event) => {
                updateFilter(filters, setFilters, filter.id, {
                  value: event.target.value,
                });
                setCursor(0);
              }}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              title="Remove filter"
              onClick={() => {
                setFilters((current) =>
                  current.filter((entry) => entry.id !== filter.id),
                );
                setCursor(0);
              }}
            >
              <Trash2 />
            </Button>
          </div>
        ))}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={filters.length >= 5}
          onClick={() => {
            const column = table.columns[0]?.id;
            if (column === undefined) return;
            setFilters((current) => [
              ...current,
              {
                id: globalThis.crypto.randomUUID(),
                column,
                operator: "eq",
                value: "",
              },
            ]);
          }}
        >
          <Plus />
          Add filter
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <Select
          value={sortColumn}
          onValueChange={(column) => {
            setSortColumn(column);
            setCursor(0);
          }}
        >
          <SelectTrigger className="w-48" aria-label="Sort column">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {table.columns.map((column) => (
              <SelectItem key={column.id} value={column.id}>
                {column.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={sortDirection}
          onValueChange={(direction) => {
            if (direction !== "asc" && direction !== "desc") return;
            setSortDirection(direction);
            setCursor(0);
          }}
        >
          <SelectTrigger className="w-36" aria-label="Sort direction">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="desc">Descending</SelectItem>
            <SelectItem value="asc">Ascending</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {selectedColumns.length > 0 && (
        <LoadingBlock
          values={{ rows: Loaded.fromQuery(browseQuery) }}
          renderError={(errors) => (
            <ErrorPanel
              title="Unable to load rows"
              detail={Loaded.messageOf(errors[0].error)}
              onRetry={() => {
                void browseQuery.refetch();
              }}
            />
          )}
        >
          {({ rows: result }, meta) => (
            <>
              <StaleState errors={meta.errors} />
              {browseQuery.isPlaceholderData && (
                <p role="status" className="text-sm text-scout-subtle">
                  Updating rows…
                </p>
              )}
              <ExplorerResults
                result={result}
                cursor={cursor}
                pageSize={pageSize}
                isFetching={meta.fetching || browseQuery.isPlaceholderData}
                onCursor={setCursor}
              />
            </>
          )}
        </LoadingBlock>
      )}
    </>
  );
}

type ExplorerColumnInfo = {
  id: string;
  label: string;
  description: string;
  group: string;
  defaultVisible: boolean;
};

function columnGroups(
  columns: ExplorerColumnInfo[],
): [string, ExplorerColumnInfo[]][] {
  const groups = new Map<string, ExplorerColumnInfo[]>();
  for (const column of columns) {
    const existing = groups.get(column.group);
    if (existing === undefined) {
      groups.set(column.group, [column]);
    } else {
      existing.push(column);
    }
  }
  return [...groups.entries()];
}

function updateFilter(
  filters: ExplorerFilter[],
  setFilters: Dispatch<SetStateAction<ExplorerFilter[]>>,
  id: string,
  update: Partial<Pick<ExplorerFilter, "column" | "operator" | "value">>,
): void {
  setFilters(
    filters.map((filter) =>
      filter.id === id ? { ...filter, ...update } : filter,
    ),
  );
}
