import { Link } from "react-router";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { SwitchRow } from "@scout-for-lol/design-system/domain/rows/switch-row";
import { Hash, MessageSquare, UserRound } from "lucide-react";
import { SECTION_HEADING } from "#src/components/friendly-classes.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

export type RiotAccountSettingsData = RouterOutputs["riotAccount"]["list"];
export type VerifiedRiotAccount = RiotAccountSettingsData["accounts"][number];

function linkedFact(count: number): string {
  if (count === 0) return "No League accounts linked.";
  return count === 1
    ? "1 League account linked."
    : `${count.toString()} League accounts linked.`;
}

/** "Your accounts": the League accounts, the sign-in, and each account's posts. */
export function RiotAccountsSettings(props: {
  data: RiotAccountSettingsData;
  /** The Discord name signed in with, once known. */
  username: string | undefined;
  linking: boolean;
  savingPuuid: string | null;
  notice: string | null;
  error: string | null;
  onLink: () => void;
  onSetEnabled: (account: VerifiedRiotAccount, enabled: boolean) => void;
}) {
  const canLink = props.data.linkingEnabled && props.data.linkingConfigured;
  const { accounts } = props.data;
  return (
    <>
      <PageTitle title="Your accounts" facts={linkedFact(accounts.length)} />
      {props.notice !== null && (
        <p role="status" className="m-0 font-semibold">
          {props.notice}
        </p>
      )}
      {props.error !== null && (
        <p role="alert" className="m-0 font-semibold text-scout-danger">
          {props.error}{" "}
          <Link className="underline" to="/feedback">
            Contact support
          </Link>
        </p>
      )}
      <Panel asChild className="grid gap-3 p-3 sm:p-6">
        <section aria-labelledby="league-accounts-heading">
          <div className="flex flex-wrap items-center justify-between gap-3 px-2">
            <h2 id="league-accounts-heading" className={SECTION_HEADING}>
              League accounts
            </h2>
            <button
              type="button"
              className={chipVariants({
                variant: accounts.length === 0 ? "go" : "default",
              })}
              onClick={props.onLink}
              disabled={!canLink || props.linking}
            >
              {props.linking ? "Connecting…" : "Link an account"}
            </button>
          </div>
          {!canLink && (
            <p className="m-0 px-2 text-scout-subtle">
              Account linking is currently unavailable.
            </p>
          )}
          {accounts.length === 0 ? null : (
            <RowList aria-label="Linked accounts">
              {accounts.map((account) => (
                <SentenceRow
                  key={account.puuid}
                  leading={
                    <RowIcon>
                      <UserRound size={18} />
                    </RowIcon>
                  }
                  sentence={
                    <b className="break-all">
                      {account.gameName}#{account.tagLine}
                    </b>
                  }
                />
              ))}
            </RowList>
          )}
        </section>
      </Panel>
      {props.username === undefined ? null : (
        <Panel asChild className="grid gap-3 p-3 sm:p-6">
          <section aria-labelledby="sign-in-heading">
            <h2 id="sign-in-heading" className={`${SECTION_HEADING} px-2`}>
              Sign in with
            </h2>
            <RowList aria-label="Sign-in methods">
              <SentenceRow
                leading={
                  <RowIcon>
                    <MessageSquare size={18} />
                  </RowIcon>
                }
                sentence={<b>Discord</b>}
                detail={`@${props.username}`}
              />
            </RowList>
          </section>
        </Panel>
      )}
      {accounts.map((account) => (
        <AccountSettingsCard
          key={account.puuid}
          account={account}
          disabled={props.savingPuuid !== null}
          onSetEnabled={props.onSetEnabled}
        />
      ))}
    </>
  );
}

/** One account's settings. */
function AccountSettingsCard(props: {
  account: VerifiedRiotAccount;
  disabled: boolean;
  onSetEnabled: (account: VerifiedRiotAccount, enabled: boolean) => void;
}) {
  const { account } = props;
  const name = `${account.gameName}#${account.tagLine}`;
  const headingId = `account-${account.puuid}`;
  return (
    <Panel asChild className="grid gap-3 p-3 sm:p-6">
      <section aria-labelledby={headingId}>
        <h2 id={headingId} className={`${SECTION_HEADING} px-2 break-all`}>
          {name}
        </h2>
        <SwitchRow
          leading={
            <RowIcon>
              <Hash size={18} />
            </RowIcon>
          }
          label={
            <>
              Match notifications
              <span className="scout-sr-only"> for {name}</span>
            </>
          }
          detail="All servers"
          checked={account.matchNotificationsEnabled}
          disabled={props.disabled}
          onCheckedChange={(enabled) => {
            props.onSetEnabled(account, enabled);
          }}
        />
      </section>
    </Panel>
  );
}
