import type { RuleItem } from "@shepherdjerred/finance/server/types.ts";
import type { ReactNode } from "react";

export function RulesPanel({
  rules,
  hintsDraft,
  onHintsChange,
  onToggleRule,
  onSaveHints,
  isSavingHints,
}: {
  readonly rules: readonly RuleItem[];
  readonly hintsDraft: string;
  readonly onHintsChange: (val: string) => void;
  readonly onToggleRule: (id: string) => void;
  readonly onSaveHints: () => void;
  readonly isSavingHints: boolean;
}): ReactNode {
  return (
    <div className="rules-grid">
      <div className="sheet" style={{ overflow: "hidden" }}>
        <div className="sheet-bar" style={{ minHeight: 34 }}>
          <span className="eyebrow">
            Deterministic Merchant &amp; Split Rules
          </span>
          <span className="mono subtle" style={{ fontSize: 10.5 }}>
            Click status to pause/enable
          </span>
        </div>
        <div
          className="scroller"
          style={{ flex: 1, minHeight: 0, overflowY: "auto" }}
        >
          {rules.map((r) => (
            <div key={r.id} className="rule-row">
              <div>
                <div style={{ fontWeight: 600, fontSize: 12 }}>
                  {r.name}{" "}
                  <span className="mono subtle" style={{ fontWeight: 400 }}>
                    · {r.hits} matches
                  </span>
                </div>
                <div
                  className="mono muted"
                  style={{ fontSize: 10.5, marginTop: 2 }}
                >
                  IF {r.match}
                </div>
                <div className="muted" style={{ fontSize: 11.5, marginTop: 1 }}>
                  → {r.action}
                </div>
              </div>
              <button
                type="button"
                className={`st-pill ${r.enabled ? "auto" : "slate"}`}
                style={{ cursor: "pointer" }}
                onClick={() => {
                  onToggleRule(r.id);
                }}
              >
                {r.enabled ? "Active" : "Paused"}
              </button>
            </div>
          ))}
        </div>
      </div>

      <div
        className="sheet"
        style={{ overflow: "hidden", padding: "10px 12px", gap: 8 }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <span className="eyebrow">
            hints.txt · Plain-Text Categorization Policies
          </span>
          <button
            type="button"
            className="btn btn-forest btn-sm"
            disabled={isSavingHints}
            onClick={onSaveHints}
          >
            {isSavingHints ? "Saving…" : "Apply Policy"}
          </button>
        </div>
        <textarea
          className="hints-editor scroller"
          aria-label="Editable hints.txt categorization policies"
          value={hintsDraft}
          onChange={(e) => {
            onHintsChange(e.target.value);
          }}
        />
      </div>
    </div>
  );
}
