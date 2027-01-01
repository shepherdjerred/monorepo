import type { UiNode } from "@shepherdjerred/iris-protocol/ui-nodes";
import type { ReactNode } from "react";
import { ChartWidget } from "#src/react/catalog-chart.tsx";
import { MapWidget } from "#src/react/catalog-map.tsx";
import { MathWidget } from "#src/react/catalog-math.tsx";
import {
  propBoolean,
  propNumber,
  propRecordArray,
  propString,
  propStringArray,
  toDisplayString,
  toPlainRecord,
  type UiRenderContext,
} from "#src/react/node-props.ts";

function rowToCells(
  row: unknown,
  columns: readonly string[],
): readonly string[] {
  if (Array.isArray(row)) {
    return row.map((val) => toDisplayString(val));
  }
  const rec = toPlainRecord(row);
  if (rec !== null) {
    return columns.map((col) => toDisplayString(rec[col]));
  }
  return [toDisplayString(row)];
}

function renderTableNode(node: UiNode): ReactNode {
  const caption = propString(node.props, "caption");
  const columns = propStringArray(node.props, "columns");
  const rawRows = node.props["rows"];
  const rows = Array.isArray(rawRows) ? rawRows : [];

  return (
    <div
      className="iris-table-scroll"
      role="region"
      aria-label={caption || "Widget table"}
      tabIndex={0}
    >
      <table className="iris-md-table">
        {caption === "" ? null : <caption>{caption}</caption>}
        {columns.length > 0 ? (
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col} scope="col">
                  {col}
                </th>
              ))}
            </tr>
          </thead>
        ) : null}
        <tbody>
          {rows.map((row, rowIdx) => {
            const cells = rowToCells(row, columns);
            const rowKey = `${cells.join("|")}-${String(rowIdx)}`;
            return (
              <tr key={rowKey}>
                {cells.map((cell, cellIdx) => (
                  <td
                    key={`${columns[cellIdx] ?? "c"}-${String(cellIdx)}-${cell}`}
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function renderDataNode(
  node: UiNode,
  ctx: UiRenderContext,
): ReactNode | undefined {
  if (node.type === "Table") return renderTableNode(node);
  if (node.type === "Chart") return <ChartWidget node={node} />;
  if (node.type === "Math") return <MathWidget node={node} />;
  if (node.type === "Map") return <MapWidget node={node} />;

  if (node.type === "Progress") {
    const value = propNumber(node.props, "value", 0);
    const max = Math.max(1, propNumber(node.props, "max", 100));
    const label = propString(node.props, "label");
    return (
      <div className="iris-ui-progress">
        {label === "" ? null : (
          <div className="iris-ui-field-row">
            <span>{label}</span>
            <span>{Math.round((value / max) * 100)}%</span>
          </div>
        )}
        <progress value={value} max={max} />
      </div>
    );
  }

  if (node.type === "KeyValueList") {
    const items = propRecordArray(node.props, "items");
    return (
      <dl className="iris-ui-kv-list">
        {items.map((item) => {
          const label = propString(item, "label");
          const value = propString(item, "value");
          return (
            <div key={`${label}-${value}`} className="iris-ui-kv-row">
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          );
        })}
      </dl>
    );
  }

  if (node.type === "Checklist") {
    const items = propRecordArray(node.props, "items");
    return (
      <div className="iris-ui-checklist">
        {items.map((item) => {
          const itemLabel = propString(item, "label");
          const itemId = propString(item, "id", itemLabel);
          const checked = propBoolean(item, "checked", false);
          return (
            <label key={itemId} className="iris-ui-checkbox">
              <input
                type="checkbox"
                checked={checked}
                onChange={(event) => {
                  ctx.dispatchEvent(node.id, "onToggle", [
                    itemId,
                    event.target.checked,
                  ]);
                }}
              />
              <span>{itemLabel}</span>
            </label>
          );
        })}
      </div>
    );
  }

  if (node.type === "Timeline") {
    const items = propRecordArray(node.props, "items");
    return (
      <ol className="iris-ui-timeline" role="list">
        {items.map((item) => {
          const time = propString(item, "time");
          const itemTitle = propString(item, "title");
          const detail = propString(item, "detail");
          return (
            <li key={`${time}-${itemTitle}`} className="iris-ui-timeline-item">
              <span className="iris-ui-timeline-time">{time}</span>
              <div className="iris-ui-timeline-body">
                <strong>{itemTitle}</strong>
                {detail === "" ? null : <p>{detail}</p>}
              </div>
            </li>
          );
        })}
      </ol>
    );
  }

  return undefined;
}
