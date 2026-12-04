import { CopyButton } from "@shepherdjerred/console-ui";
import { Fact, Facts } from "./facts.tsx";

/**
 * An identifier someone pastes into another tool, such as a Kubernetes Job
 * name or UID: shown whole, selectable as one value, with console-ui's
 * `CopyButton`, which says whether the copy worked.
 */
export function CopyableIdentifier({
  label,
  value,
}: {
  /** What the value is, so the button's name says what it copies. */
  label: string;
  value: string;
}) {
  return (
    <span className="copyable">
      <code className="mono copyable-value">{value}</code>
      <CopyButton text={value} label={`Copy ${label} ${value}`} />
    </span>
  );
}

/** Labelled identifiers to paste elsewhere, as facts; nothing when there are none. */
export function CopyableFacts({
  items,
}: {
  items: readonly { label: string; value: string }[];
}) {
  if (items.length === 0) return null;
  return (
    <Facts>
      {items.map((item) => (
        <Fact key={item.label} label={item.label}>
          <CopyableIdentifier label={item.label} value={item.value} />
        </Fact>
      ))}
    </Facts>
  );
}
