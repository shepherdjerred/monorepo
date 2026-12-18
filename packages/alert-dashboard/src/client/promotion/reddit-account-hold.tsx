import type {
  RedditAccountHoldSignal,
  RedditOutreachOverview,
} from "@shepherdjerred/ops-model/promotion/reddit-outreach.ts";
import { time } from "./ui.tsx";

const holdLabels = {
  "logged-out": "Sign-in required",
  challenge: "Reddit challenge",
} as const;

const holdSignalLabels = {
  "site-challenge": "Site security challenge",
  "captcha-widget": "CAPTCHA widget",
  "logged-out": "Signed out",
  "account-mismatch": "Account mismatch",
  other: "Other signal",
} satisfies Record<RedditAccountHoldSignal, string>;

type Account = Extract<
  RedditOutreachOverview,
  { status: "available" }
>["account"];

export function AccountStatusValue({ account }: { account: Account }) {
  return (
    <>
      <span>
        {account.hold === null ? "No hold" : holdLabels[account.hold]}
      </span>
      {account.hold !== null && account.since != null && (
        <span className="p-muted p-outreach-run-status">
          Since <time dateTime={account.since}>{time(account.since)}</time>
        </span>
      )}
    </>
  );
}

export function AccountHoldCallout({ account }: { account: Account }) {
  if (account.hold === null || account.detail == null) return null;
  return (
    <div className="p-outreach-hold-detail" role="status">
      <p className="p-outreach-hold-meta">
        <strong>{holdSignalLabels[account.detail.signal]}</strong>
        {" · "}
        <span>Source: {account.detail.source}</span>
      </p>
      <p className="p-outreach-hold-message">{account.detail.message}</p>
      {account.detail.url !== null && (
        <p className="p-muted p-outreach-hold-url">
          <code>{account.detail.url}</code>
        </p>
      )}
    </div>
  );
}
