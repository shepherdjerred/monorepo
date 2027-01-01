import type { ApprovalRisk } from "@shepherdjerred/iris-protocol/approvals";
import { ExternalLink, KeyRound, Loader2 } from "lucide-react";
import { useCallback } from "react";
import type { GrantButton } from "#src/features/approvals/grant-button.ts";
import type { ApprovalActionDecision } from "#src/features/approvals/use-resolve-approval.ts";
import { isIrisApp } from "#src/sync/ios-bridge.ts";
import {
  buildPopupApprovalUrl,
  openVaultApprovalPopup,
} from "#src/features/approvals/vault-links.ts";

export function ApprovalRiskBadge({
  risk,
  label,
}: {
  readonly risk: ApprovalRisk;
  readonly label: string;
}) {
  return (
    <span className="iris-risk-pill" data-risk={risk}>
      <span className="iris-risk-dot" aria-hidden="true" />
      <span>{label}</span>
      <span className="visually-hidden"> risk</span>
    </span>
  );
}

function BusyButtonLabel({
  busy,
  busyText,
  idleText,
}: {
  readonly busy: boolean;
  readonly busyText: string;
  readonly idleText: string;
}) {
  if (!busy) return <>{idleText}</>;
  return (
    <>
      <Loader2 size={13} className="iris-spin" aria-hidden="true" />
      {busyText}
    </>
  );
}

function grantBtnClass(variant: GrantButton["variant"], small: boolean) {
  const size = small ? " iris-btn-sm" : "";
  return variant === "primary"
    ? `iris-btn iris-btn-primary${size}`
    : `iris-btn iris-btn-quiet${size}`;
}

export function PasskeyApprovalLink({
  passkeyUrl,
  small = false,
}: {
  readonly passkeyUrl: string;
  readonly small?: boolean;
}) {
  return (
    <a
      href={isIrisApp() ? passkeyUrl : buildPopupApprovalUrl(passkeyUrl)}
      target="_blank"
      rel="noopener noreferrer"
      className={
        small
          ? "iris-btn iris-btn-primary iris-btn-sm"
          : "iris-btn iris-btn-primary"
      }
      onClick={(event) => {
        if (!isIrisApp() && openVaultApprovalPopup(passkeyUrl))
          event.preventDefault();
      }}
    >
      <KeyRound size={13} aria-hidden="true" />
      Approve with Passkey
      <ExternalLink size={small ? 12 : 13} aria-hidden="true" />
    </a>
  );
}

export function ApprovalGrantFooter({
  passkeyUrl,
  grantButtons,
  disabled,
  activeDecision,
  autoFocusDeny = false,
  small = false,
  onDecide,
}: {
  readonly passkeyUrl: string | null;
  readonly grantButtons: readonly GrantButton[];
  readonly disabled: boolean;
  readonly activeDecision?: ApprovalActionDecision | undefined;
  readonly autoFocusDeny?: boolean;
  readonly small?: boolean;
  readonly onDecide: (decision: ApprovalActionDecision) => void;
}) {
  const denyButtonRef = useCallback(
    (node: HTMLButtonElement | null) => {
      if (
        autoFocusDeny &&
        node !== null &&
        node.closest("dialog[open]") !== null
      ) {
        node.focus({ preventScroll: true });
      }
    },
    [autoFocusDeny],
  );

  return (
    <div className="iris-approval-footer">
      <button
        ref={denyButtonRef}
        type="button"
        className={`iris-btn iris-btn-ghost-danger${small ? " iris-btn-sm" : ""}`}
        data-dialog-focus={autoFocusDeny ? "" : undefined}
        disabled={disabled}
        onClick={() => {
          onDecide("deny");
        }}
      >
        <BusyButtonLabel
          busy={activeDecision === "deny"}
          busyText="Denying…"
          idleText="Deny"
        />
      </button>
      <div className="iris-approval-footer-grants">
        {passkeyUrl === null ? (
          grantButtons.map((btn) => (
            <button
              key={btn.decision}
              type="button"
              className={grantBtnClass(btn.variant, small)}
              aria-label={btn.ariaLabel}
              disabled={disabled}
              onClick={() => {
                onDecide(btn.decision);
              }}
            >
              <BusyButtonLabel
                busy={activeDecision === btn.decision}
                busyText={btn.busyLabel}
                idleText={btn.label}
              />
            </button>
          ))
        ) : (
          <PasskeyApprovalLink passkeyUrl={passkeyUrl} small={small} />
        )}
      </div>
    </div>
  );
}
