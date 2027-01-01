import { AlertTriangle, Ban, X } from "lucide-react";
import type { ComposerBudgetNotice } from "#src/features/shell/provider-limits.ts";

export function ProviderBudgetBanner({
  notice,
  dismissedKey,
  descriptionId,
  onDismiss,
  onSwitchModel,
  onOpenBudget,
}: {
  readonly notice: ComposerBudgetNotice | null;
  readonly dismissedKey: string | null;
  readonly descriptionId: string;
  readonly onDismiss: (key: string) => void;
  readonly onSwitchModel: (modelId: string) => void;
  readonly onOpenBudget: () => void;
}) {
  if (notice === null) return null;

  if (notice.kind === "blocked") {
    const fallback = notice.fallbackModel;
    return (
      <div
        className="iris-budget-banner iris-budget-banner-blocked"
        role="alert"
      >
        <div className="iris-budget-banner-copy">
          <Ban
            size={14}
            aria-hidden="true"
            className="iris-budget-banner-icon"
          />
          <span id={descriptionId} className="iris-budget-banner-text">
            <strong>{notice.title}</strong>
            {notice.detail === "" ? null : (
              <span className="iris-budget-banner-detail">
                {" "}
                · {notice.detail}
              </span>
            )}
          </span>
        </div>
        <div className="iris-budget-banner-actions">
          {fallback === null ? null : (
            <button
              type="button"
              className="iris-budget-switch-btn"
              onClick={() => {
                onSwitchModel(fallback.id);
              }}
            >
              Switch to {fallback.displayName}
            </button>
          )}
          <button
            type="button"
            className="iris-budget-link-btn"
            onClick={onOpenBudget}
          >
            Budget
          </button>
        </div>
      </div>
    );
  }

  if (dismissedKey === notice.key) return null;

  const toneClass =
    notice.severity === "critical"
      ? "iris-budget-banner iris-budget-banner-critical"
      : "iris-budget-banner iris-budget-banner-warn";

  return (
    <div className={toneClass} role="status">
      <div className="iris-budget-banner-copy">
        <AlertTriangle
          size={14}
          aria-hidden="true"
          className="iris-budget-banner-icon"
        />
        <span className="iris-budget-banner-text">
          <strong>{notice.title}</strong>
          {notice.detail === "" ? null : (
            <span className="iris-budget-banner-detail">
              {" "}
              · {notice.detail}
            </span>
          )}
        </span>
      </div>
      <div className="iris-budget-banner-actions">
        <button
          type="button"
          className="iris-budget-link-btn"
          onClick={onOpenBudget}
        >
          Budget
        </button>
        <button
          type="button"
          className="iris-icon-btn iris-budget-dismiss-btn"
          aria-label="Dismiss budget warning"
          onClick={() => {
            onDismiss(notice.key);
          }}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
