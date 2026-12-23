import { Chip, StatusGlyph } from "@shepherdjerred/console-ui";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleMinusIcon,
  CrosshairIcon,
  OctagonAlertIcon,
  type LucideIcon,
} from "lucide-react";
import type { FlagExceptionItem } from "@shepherdjerred/flags/client/management-api.ts";
import {
  deploymentPath,
  flagPath,
  splitDeploymentId,
} from "@shepherdjerred/flags/client/model.ts";
import { RouterLink } from "@shepherdjerred/flags/client/router.tsx";
import {
  EXCEPTION_STATUS_LABEL,
  ROLLOUT_STATE_DISPLAY,
  exceptionSeverity,
  httpUrlOrUndefined,
  hubExperimentUrl,
  isOverdueException,
  trackerIssueUrl,
} from "./review-model.ts";

const ROLLOUT_ICONS: Readonly<
  Record<FlagExceptionItem["liveState"], LucideIcon>
> = {
  on: CircleCheckIcon,
  off: CircleMinusIcon,
  targeted: CrosshairIcon,
  partial: CrosshairIcon,
  missing: CircleAlertIcon,
  invalid: OctagonAlertIcon,
};

function RolloutGlyph({
  state,
}: {
  readonly state: FlagExceptionItem["liveState"];
}): React.JSX.Element {
  const display = ROLLOUT_STATE_DISPLAY[state];
  return (
    <StatusGlyph
      severity={display.severity}
      label={display.label}
      icon={ROLLOUT_ICONS[state]}
    />
  );
}

function WhereToTestValue({
  whereToTest,
}: {
  readonly whereToTest: string;
}): React.JSX.Element {
  const url = httpUrlOrUndefined(whereToTest);
  return url === undefined ? (
    <>{whereToTest}</>
  ) : (
    <a href={url} target="_blank" rel="noreferrer">
      {whereToTest}
    </a>
  );
}

function ReviewRow({
  item,
  today,
}: {
  readonly item: FlagExceptionItem;
  readonly today: string;
}): React.JSX.Element {
  const { exception } = item;
  const route = splitDeploymentId(item.deployment);
  const overdue = isOverdueException(exception, today);
  const hasLinks =
    exception.issue !== undefined || exception.experimentId !== undefined;
  return (
    <tr
      data-exception-status={exception.status}
      data-overdue={overdue ? "" : undefined}
    >
      <th scope="row" data-label="Flag" data-wrap="">
        <RouterLink
          className="ui-mono fl-review-key"
          href={flagPath(route.catalog, route.stage, item.key)}
        >
          {item.key}
        </RouterLink>
        <span className="fl-desc" title={item.purpose}>
          {item.purpose}
        </span>
      </th>
      <td data-label="Deployment">
        <RouterLink
          className="ui-mono"
          href={deploymentPath(route.catalog, route.stage)}
        >
          {item.deployment}
        </RouterLink>
      </td>
      <td data-label="State">
        <div className="fl-review-states">
          <RolloutGlyph state={item.liveState} />
          {item.betaState === null ? null : (
            <span className="fl-review-beta ui-muted">
              Beta: <RolloutGlyph state={item.betaState} />
            </span>
          )}
        </div>
      </td>
      <td data-label="Status">
        <Chip severity={exceptionSeverity(exception, today)}>
          {EXCEPTION_STATUS_LABEL[exception.status]}
        </Chip>
      </td>
      <td data-label="Details" data-wrap="">
        <div className="fl-review-details">
          {exception.whereToTest === undefined ? null : (
            <p className="fl-review-line">
              <span className="ui-strong">Where to test: </span>
              <WhereToTestValue whereToTest={exception.whereToTest} />
            </p>
          )}
          <p className="fl-review-line">{exception.reason}</p>
          {exception.enableWhen === undefined ? null : (
            <p className="fl-review-line ui-muted">
              <span className="ui-strong">Enable when: </span>
              {exception.enableWhen}
            </p>
          )}
          {hasLinks ? (
            <div className="fl-review-links">
              {exception.issue === undefined ? null : (
                <Chip href={trackerIssueUrl(exception.issue)} external>
                  {exception.issue}
                </Chip>
              )}
              {exception.experimentId === undefined ? null : (
                <Chip
                  href={hubExperimentUrl(exception.experimentId)}
                  external
                  title={exception.experimentId}
                >
                  Experiment {exception.experimentId.slice(0, 8)}
                </Chip>
              )}
            </div>
          ) : null}
        </div>
      </td>
      <td data-label="Review by">
        {exception.reviewBy === undefined ? (
          <span className="ui-muted">—</span>
        ) : overdue ? (
          <StatusGlyph
            severity="error"
            label={`${exception.reviewBy} · Overdue`}
          />
        ) : (
          <span className="ui-mono">{exception.reviewBy}</span>
        )}
      </td>
    </tr>
  );
}

/** Table of default-off and targeted flag exceptions for `/review`. */
export function ReviewTable({
  items,
  today,
}: {
  readonly items: readonly FlagExceptionItem[];
  readonly today: string;
}): React.JSX.Element {
  return (
    <div
      className="ui-table-scroll"
      tabIndex={0}
      role="region"
      aria-label="Flag exceptions"
    >
      <table className="ui-table" data-stack="">
        <caption className="ui-sr-only">
          Default-off and targeted boolean flag exceptions
        </caption>
        <thead>
          <tr>
            <th scope="col">Flag</th>
            <th scope="col">Deployment</th>
            <th scope="col">State</th>
            <th scope="col">Status</th>
            <th scope="col">Details</th>
            <th scope="col">Review by</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <ReviewRow
              key={`${item.deployment}:${item.key}`}
              item={item}
              today={today}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}
