import type { ReactNode } from "react";
import {
  CategoryActionSchema,
  CategoryThresholdSchema,
  type CategoryRuleDto,
} from "@shepherdjerred/orange/shared/categories.ts";
import type { FilterChange } from "@shepherdjerred/orange/client/lib/use-filters.ts";

type OnChange = (change: FilterChange) => void;

function matchLabel(count: number): string {
  return `${String(count)} ${count === 1 ? "story" : "stories"} in the last 2 days`;
}

export function NoAiToggle(props: {
  readonly rule: CategoryRuleDto;
  readonly onChange: OnChange;
}) {
  const { rule } = props;
  const on = rule.action === "HIDE";
  return (
    <section className="hn-section-card hn-no-ai">
      <div>
        <h2>No AI frontpage</h2>
        <p className="hn-page-intro">
          {on
            ? "AI and LLM stories are hidden."
            : "Hide AI and LLM stories with one click."}
        </p>
      </div>
      <button
        type="button"
        className={on ? "hn-btn" : "hn-btn hn-btn-primary"}
        data-track="no-ai-toggle"
        onClick={() => {
          props.onChange({
            rule,
            action: on ? "OFF" : "HIDE",
            threshold: rule.threshold,
          });
        }}
      >
        {on ? "Show AI stories" : "Hide AI stories"}
      </button>
    </section>
  );
}

export function RuleRow(props: {
  readonly rule: CategoryRuleDto;
  readonly onChange: OnChange;
  readonly children?: ReactNode;
}) {
  const { rule } = props;
  return (
    <li className="hn-rule-row">
      <div className="hn-rule-name">
        <strong>{rule.name}</strong>
        <span>{matchLabel(rule.recentMatchCount)}</span>
        {props.children}
      </div>
      <div className="hn-rule-controls">
        <select
          name={`${rule.slug}-action`}
          aria-label={`What to do with ${rule.name}`}
          value={rule.action}
          onChange={(event) => {
            props.onChange({
              rule,
              action: CategoryActionSchema.parse(event.target.value),
              threshold: rule.threshold,
            });
          }}
        >
          <option value="OFF">Off</option>
          <option value="HIDE">Hide</option>
          <option value="DIM">Dim</option>
          <option value="TAG">Tag</option>
        </select>
        <select
          name={`${rule.slug}-threshold`}
          aria-label={`How closely stories must match ${rule.name}`}
          value={rule.threshold}
          onChange={(event) => {
            props.onChange({
              rule,
              action: rule.action,
              threshold: CategoryThresholdSchema.parse(event.target.value),
            });
          }}
        >
          <option value="STRICT">Strict</option>
          <option value="BALANCED">Balanced</option>
          <option value="BROAD">Broad</option>
        </select>
      </div>
    </li>
  );
}
