import {
  bucketBySeverity,
  State,
  useRowNavigation,
} from "@shepherdjerred/console-ui";
import { Temporal } from "@js-temporal/polyfill";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { RouterLink } from "@shepherdjerred/console-client";

import { age, formatInstant } from "./time.ts";
import type { AlertView } from "#shared/schema";
import { AlertSeverity, LEDGER_TONE } from "./ledger-severity.tsx";

const SEVERITY_RANK: Record<AlertView["severity"], number> = {
  critical: 4,
  warning: 3,
  info: 2,
  unknown: 1,
};

export type AlertNameGroup = {
  alertname: string;
  severity: AlertView["severity"];
  newestOpenedAt: AlertView["openedAt"];
  alerts: readonly AlertView[];
};

function summarizeAlertGroup(
  alertname: string,
  first: AlertView,
  items: readonly AlertView[],
): AlertNameGroup {
  let severity = first.severity;
  let newestOpenedAt = first.openedAt;
  for (const item of items.slice(1)) {
    if (SEVERITY_RANK[item.severity] > SEVERITY_RANK[severity])
      severity = item.severity;
    if (
      Temporal.Instant.compare(
        Temporal.Instant.from(item.openedAt),
        Temporal.Instant.from(newestOpenedAt),
      ) > 0
    )
      newestOpenedAt = item.openedAt;
  }
  return { alertname, severity, newestOpenedAt, alerts: items };
}

export function partitionAlertsByGroup(alerts: readonly AlertView[]): {
  groups: readonly AlertNameGroup[];
  singles: readonly AlertView[];
} {
  const byName = new Map<string, AlertView[]>();
  for (const alert of alerts) {
    const existing = byName.get(alert.alertname);
    if (existing === undefined) byName.set(alert.alertname, [alert]);
    else existing.push(alert);
  }
  const groups: AlertNameGroup[] = [];
  const singles: AlertView[] = [];
  for (const [alertname, items] of byName) {
    const first = items[0];
    if (first === undefined) continue;
    if (items.length < 2) singles.push(first);
    else groups.push(summarizeAlertGroup(alertname, first, items));
  }
  return { groups, singles };
}

type AlertTableEntry =
  | { readonly type: "alert"; readonly alert: AlertView }
  | { readonly type: "group"; readonly group: AlertNameGroup };

const GROUP_KEY_PREFIX = "group:";
const ALERT_KEY_PREFIX = "alert:";
const COLUMNS = ["Alert", "Namespace", "State", "Opened", "Last seen"] as const;

function groupNamespaces(group: AlertNameGroup): string {
  const namespaces = new Set(group.alerts.map((a) => a.namespace ?? "—"));
  const [only] = namespaces;
  return only !== undefined && namespaces.size === 1
    ? only
    : `${String(namespaces.size)} namespaces`;
}

function entryRowKeys(
  entry: AlertTableEntry,
  openGroups: ReadonlySet<string>,
): readonly string[] {
  if (entry.type === "alert") return [`${ALERT_KEY_PREFIX}${entry.alert.id}`];
  const groupKey = `${GROUP_KEY_PREFIX}${entry.group.alertname}`;
  return openGroups.has(entry.group.alertname)
    ? [groupKey, ...entry.group.alerts.map((m) => `${ALERT_KEY_PREFIX}${m.id}`)]
    : [groupKey];
}

export function AlertStateAndOpenedCells({
  alert,
}: {
  readonly alert: AlertView;
}): React.JSX.Element {
  return (
    <>
      <td data-label="State">
        <span className="state-chips">
          <span className="state">{alert.lifecycleState}</span>
          {alert.suppressionState === "none" ? null : (
            <span className="suppression">{alert.suppressionState}</span>
          )}
        </span>
      </td>
      <td className="mono" data-label="Opened">
        <time dateTime={alert.openedAt} title={formatInstant(alert.openedAt)}>
          {age(alert.openedAt)}
        </time>
      </td>
    </>
  );
}

function AlertRow(p: {
  readonly alert: AlertView;
  readonly memberOf?: string;
  readonly hidden?: boolean;
  readonly isCurrent?: boolean;
  readonly onSelect?: () => void;
}): React.JSX.Element {
  const { alert, memberOf, hidden = false, isCurrent = false, onSelect } = p;
  return (
    <tr
      className={
        memberOf === undefined
          ? "alert-row"
          : "alert-row ui-table-child ledger-child-row"
      }
      data-alert-id={alert.id}
      data-row-key={`${ALERT_KEY_PREFIX}${alert.id}`}
      data-sev={LEDGER_TONE[alert.severity]}
      data-current={isCurrent ? "true" : undefined}
      {...(memberOf === undefined ? {} : { "data-member-of": memberOf })}
      hidden={hidden}
      onClick={onSelect}
    >
      <th
        scope="row"
        className="ui-lead alert-cell"
        data-label="Alert"
        data-wrap
      >
        <span className="alert-line">
          <AlertSeverity severity={alert.severity} hideLabel />
          <RouterLink className="alert-link" href={`/alerts/${alert.id}`}>
            <strong>{alert.alertname}</strong>
            <span>{alert.summary}</span>
          </RouterLink>
        </span>
      </th>
      <td className="mono" data-label="Namespace">
        {alert.namespace ?? "—"}
      </td>
      <AlertStateAndOpenedCells alert={alert} />
      <td className="mono" data-label="Last seen">
        <time
          dateTime={alert.lastSeenAt}
          title={formatInstant(alert.lastSeenAt)}
        >
          {age(alert.lastSeenAt)}
        </time>
      </td>
    </tr>
  );
}

function AlertGroupRows(p: {
  readonly group: AlertNameGroup;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly currentKey: string | undefined;
  readonly onSelectRow: (key: string) => void;
}): React.JSX.Element {
  const { group, open, onToggle, currentKey, onSelectRow } = p;
  const groupId = `group-${group.alertname}`;
  const groupRowKey = `${GROUP_KEY_PREFIX}${group.alertname}`;
  return (
    <>
      <tr
        className="alert-group"
        data-group={groupId}
        data-row-key={groupRowKey}
        data-sev={LEDGER_TONE[group.severity]}
        data-current={currentKey === groupRowKey ? "true" : undefined}
        onClick={() => {
          onSelectRow(groupRowKey);
        }}
      >
        <th
          scope="row"
          className="ui-lead alert-cell"
          data-label="Alert"
          data-wrap
        >
          <span className="alert-line">
            <AlertSeverity severity={group.severity} hideLabel />
            <button
              type="button"
              className="alert-group-toggle"
              aria-expanded={open}
              onClick={onToggle}
            >
              <ChevronRightIcon
                aria-hidden="true"
                className="alert-group-chevron"
              />
              <strong className="alert-group-name">{group.alertname}</strong>
              <span className="ui-count">
                {group.alerts.length} occurrences
              </span>
            </button>
          </span>
        </th>
        <td className="mono" data-label="Namespace">
          {groupNamespaces(group)}
        </td>
        <td data-label="State" />
        <td className="mono" data-label="Opened">
          <span>
            newest{" "}
            <time
              dateTime={group.newestOpenedAt}
              title={formatInstant(group.newestOpenedAt)}
            >
              {age(group.newestOpenedAt)}
            </time>
          </span>
        </td>
        <td data-label="Last seen" />
      </tr>
      {group.alerts.map((alert) => {
        const key = `${ALERT_KEY_PREFIX}${alert.id}`;
        return (
          <AlertRow
            alert={alert}
            key={alert.id}
            memberOf={groupId}
            hidden={!open}
            isCurrent={currentKey === key}
            onSelect={() => {
              onSelectRow(key);
            }}
          />
        );
      })}
    </>
  );
}

export function AlertTable({
  alerts,
  empty = "No alerts match these filters.",
  emptyAction,
  label = "Alerts",
}: {
  readonly alerts: readonly AlertView[];
  readonly empty?: string | undefined;
  readonly emptyAction?: React.ReactNode;
  readonly label?: string;
}): React.JSX.Element {
  const navigate = useNavigate();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [currentKey, setCurrentKey] = useState<string | undefined>(undefined);
  const buckets = useMemo(() => {
    const { groups, singles } = partitionAlertsByGroup(alerts);
    const entries: AlertTableEntry[] = [
      ...groups.map((group) => ({ type: "group" as const, group })),
      ...singles.map((alert) => ({ type: "alert" as const, alert })),
    ];
    return bucketBySeverity(
      entries,
      (e) => (e.type === "alert" ? e.alert.severity : e.group.severity),
      (severity) => SEVERITY_RANK[severity],
    );
  }, [alerts]);
  const visibleRowKeys = useMemo(
    () =>
      buckets.flatMap(([, bucket]) =>
        bucket.flatMap((entry) => entryRowKeys(entry, openGroups)),
      ),
    [buckets, openGroups],
  );
  const toggleGroup = useCallback((alertname: string) => {
    setOpenGroups((prev) => {
      const next = new Set(prev);
      if (next.has(alertname)) next.delete(alertname);
      else next.add(alertname);
      return next;
    });
  }, []);

  const navRef = useRowNavigation({
    keys: visibleRowKeys,
    current: currentKey,
    onChange: useCallback((key: string) => {
      setCurrentKey(key);
      wrapRef.current
        ?.querySelector<HTMLTableRowElement>(
          `tr[data-row-key="${CSS.escape(key)}"]`,
        )
        ?.scrollIntoView({ block: "nearest" });
    }, []),
    onOpen: useCallback(
      (key: string) => {
        if (key.startsWith(GROUP_KEY_PREFIX))
          toggleGroup(key.slice(GROUP_KEY_PREFIX.length));
        else if (key.startsWith(ALERT_KEY_PREFIX))
          void navigate({
            href: `/alerts/${key.slice(ALERT_KEY_PREFIX.length)}`,
          });
      },
      [navigate, toggleGroup],
    ),
    enabled: alerts.length > 0,
  });

  const setContainerRef = useCallback(
    (el: HTMLDivElement | null) => {
      wrapRef.current = el;
      return navRef(el);
    },
    [navRef],
  );

  if (alerts.length === 0)
    return (
      <State kind="empty" action={emptyAction}>
        {empty}
      </State>
    );

  return (
    <div className="ledger-table-wrap" ref={setContainerRef}>
      <table className="ui-table ledger-table" aria-label={label}>
        <thead>
          <tr>
            {COLUMNS.map((column) => (
              <th scope="col" key={column}>
                {column}
              </th>
            ))}
          </tr>
        </thead>
        {buckets.map(([severity, bucket]) => (
          <tbody key={severity} data-sev={LEDGER_TONE[severity]}>
            <tr className="ui-table-group ledger-group-row">
              <th scope="rowgroup" colSpan={COLUMNS.length}>
                <AlertSeverity severity={severity} />
                <span className="ui-count">
                  {bucket.reduce(
                    (sum, e) =>
                      sum + (e.type === "alert" ? 1 : e.group.alerts.length),
                    0,
                  )}
                </span>
              </th>
            </tr>
            {bucket.map((entry) =>
              entry.type === "alert" ? (
                <AlertRow
                  alert={entry.alert}
                  key={entry.alert.id}
                  isCurrent={
                    currentKey === `${ALERT_KEY_PREFIX}${entry.alert.id}`
                  }
                  onSelect={() => {
                    setCurrentKey(`${ALERT_KEY_PREFIX}${entry.alert.id}`);
                  }}
                />
              ) : (
                <AlertGroupRows
                  group={entry.group}
                  key={entry.group.alertname}
                  open={openGroups.has(entry.group.alertname)}
                  onToggle={() => {
                    toggleGroup(entry.group.alertname);
                  }}
                  currentKey={currentKey}
                  onSelectRow={setCurrentKey}
                />
              ),
            )}
          </tbody>
        ))}
      </table>
    </div>
  );
}
