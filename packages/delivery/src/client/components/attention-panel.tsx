import { useId, useState } from "react";
import type { Attention } from "#shared/hub/hub-contract.ts";
import { TargetLink } from "./links.tsx";
import {
  Button,
  Chip,
  RelativeTime,
  Section,
} from "@shepherdjerred/console-ui";

const ATTENTION: Record<Attention["kind"], string> = {
  approval: "Approval",
  failed: "Failed",
  recovery: "Recovery",
  alarm: "Alarm",
  queued: "Queued",
  build_failed: "Build",
};

/** How many items every page shows before the rest wait behind "Show all". */
export const ATTENTION_COLLAPSE_AFTER = 5;

/** Kinds that wait on someone rather than report a failure. */
const WAITS: ReadonlySet<Attention["kind"]> = new Set(["approval", "queued"]);

/**
 * What someone has to act on, newest first, as a `Section`. Renders nothing
 * when there is nothing to act on. A failure, a recovery or an alarm is told
 * from a wait by its chip's severity. Each row keeps
 * its kind, its lead, its summary and its time in fixed columns, so rows read
 * alike however long their words. `collapseAfter` shows only that many
 * items, with a button for the rest, on a page where the list is not the
 * point.
 */
export function AttentionPanel({
  items,
  collapseAfter,
}: {
  items: Attention[];
  collapseAfter?: number;
}) {
  const [expanded, setExpanded] = useState(false);
  const list = useId();
  if (items.length === 0) return null;
  const collapsible =
    collapseAfter !== undefined && items.length > collapseAfter;
  const shown =
    collapsible && !expanded ? items.slice(0, collapseAfter) : items;
  return (
    <Section
      title="Needs attention"
      count={`${String(items.length)} ${items.length === 1 ? "item" : "items"}`}
      footer={
        collapsible && (
          <Button
            aria-expanded={expanded}
            aria-controls={list}
            onClick={() => {
              setExpanded(!expanded);
            }}
          >
            {expanded ? "Show fewer" : `Show all ${String(items.length)}`}
          </Button>
        )
      }
    >
      <ul id={list} className="attention">
        {shown.map((item) => (
          <li key={`${item.kind}:${item.target.id}`} className="attention-row">
            <span className="attention-kind">
              <Chip severity={WAITS.has(item.kind) ? "warning" : "error"}>
                {ATTENTION[item.kind]}
              </Chip>
            </span>
            <span className="attention-lead">
              <TargetLink target={item.target}>{item.title}</TargetLink>
            </span>
            <span className="ui-muted attention-summary" data-part="summary">
              {item.detail}
            </span>
            {item.at !== null && (
              <span className="attention-when">
                <RelativeTime value={item.at} />
              </span>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}
