import { useMutation, useQuery } from "@tanstack/react-query";
import { useParams } from "react-router";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { LoadingState } from "@scout-for-lol/design-system/domain/states";
import type { ScoutDesktopScope } from "@scout-for-lol/data";
import { useTRPC } from "#src/lib/query/trpc.ts";
import {
  SECTION_HEADING,
  TEXT_LINK,
} from "#src/components/friendly-classes.ts";
import { FriendlyPage } from "#src/components/friendly-page.tsx";
import { FailureState } from "#src/components/page-notices.tsx";

type PairingSummary = {
  readonly deviceName: string;
  readonly platform: string;
  readonly architecture: string;
  readonly appVersion: string;
  readonly scopes: readonly ScoutDesktopScope[];
  /** Approving adds the scopes to this already paired device. */
  readonly upgrade: boolean;
  /** Shown only for a request from a client that displays it too. */
  readonly matchCode: string | null;
  readonly state: "PENDING" | "APPROVED" | "EXCHANGED" | "EXPIRED";
};

/** What approving each scope lets this computer do, in the approver's words. */
const SCOPE_COPY: Record<
  ScoutDesktopScope,
  { readonly title: string; readonly detail: string }
> = {
  ingest: {
    title: "Send your League games",
    detail: "Upload the games this computer captures from the League client.",
  },
  explore: {
    title: "Use Explore as you",
    detail:
      "Read your saved Explore conversations and ask Explore questions with your Discord account.",
  },
};

const PAIRING_COPY = {
  title: "Pair Scout Client",
  description: "Approve only if you started this request on your own computer.",
  scopesHeading: "This device will be able to",
  button: "Approve this device",
  failure:
    "Pairing could not be approved. Start a new request from Scout Client.",
  approved: "Approved. Return to Scout Client.",
};

/** An already paired device asking to add scopes to itself. */
const UPGRADE_COPY = {
  title: "Add chat to this device",
  description: "This device is already paired.",
  scopesHeading: "This device will also be able to",
  button: "Add chat to this device",
  failure:
    "This request could not be approved with your account. Start a new request from Scout Desktop.",
  approved: "Approved. Chat is now on this device; return to Scout Desktop.",
};

export function ScoutClientPairingCard(props: {
  readonly pairing: PairingSummary;
  readonly approvalState: "idle" | "pending" | "error";
  readonly onApprove: () => void;
}) {
  const copy = props.pairing.upgrade ? UPGRADE_COPY : PAIRING_COPY;
  const mayApprove = props.pairing.state === "PENDING";
  const approved =
    props.pairing.state === "APPROVED" || props.pairing.state === "EXCHANGED";

  return (
    <div className="mx-auto grid max-w-xl gap-7 px-4 py-5 sm:px-8 sm:pt-8 sm:pb-14">
      <PageTitle title={copy.title} facts={copy.description} />
      <Panel className="grid gap-6 p-5 sm:p-9">
        {props.pairing.matchCode === null ? null : (
          <MatchCode code={props.pairing.matchCode} />
        )}
        <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-5 gap-y-2">
          <dt className="text-scout-subtle">Device</dt>
          <dd className="m-0 break-words font-semibold">
            {props.pairing.deviceName}
          </dd>
          <dt className="text-scout-subtle">Platform</dt>
          <dd className="m-0 font-semibold">
            {props.pairing.platform} · {props.pairing.architecture}
          </dd>
          <dt className="text-scout-subtle">Client</dt>
          <dd className="m-0 font-semibold">{props.pairing.appVersion}</dd>
        </dl>
        <section
          aria-labelledby="pairing-scopes-heading"
          className="grid gap-2"
        >
          <h2 id="pairing-scopes-heading" className={SECTION_HEADING}>
            {copy.scopesHeading}
          </h2>
          <RowList aria-label={copy.scopesHeading}>
            {props.pairing.scopes.map((scope) => (
              <SentenceRow
                key={scope}
                sentence={<b>{SCOPE_COPY[scope].title}</b>}
                detail={SCOPE_COPY[scope].detail}
              />
            ))}
          </RowList>
        </section>
        {props.approvalState === "error" && (
          <p role="alert" className="m-0 font-semibold text-scout-danger">
            {copy.failure}
          </p>
        )}
        {approved ? (
          <p className="m-0 font-semibold" role="status">
            {copy.approved}{" "}
            <a className={TEXT_LINK} href="/app/scout-client/history">
              View your recovered games.
            </a>
          </p>
        ) : mayApprove ? (
          <button
            type="button"
            className={`${chipVariants({ variant: "go" })} justify-center`}
            disabled={props.approvalState === "pending"}
            onClick={props.onApprove}
          >
            {props.approvalState === "pending" ? "Approving…" : copy.button}
          </button>
        ) : (
          <p className="m-0 font-semibold text-scout-danger">
            This pairing request has expired. Start a new request from Scout
            Client.
          </p>
        )}
      </Panel>
    </div>
  );
}

/** The code the desktop client shows too, so the two can be compared. */
function MatchCode(props: { code: string }) {
  return (
    <div className="rounded-[var(--scout-radius-panel)] bg-[var(--scout-surface-inset)] px-4 py-4 text-center">
      <p className="m-0 text-sm font-semibold text-scout-subtle">Match code</p>
      <p
        className="m-0 font-mono text-3xl font-bold tracking-widest"
        data-testid="pairing-match-code"
      >
        {props.code}
      </p>
      <p className="m-0 text-sm text-scout-subtle">
        Scout Client on your computer shows the same code. If it does not, do
        not approve.
      </p>
    </div>
  );
}

export function ScoutClientPairing() {
  const { pairingId } = useParams();
  const trpc = useTRPC();
  const pairing = useQuery(
    trpc.scoutClient.pairing.queryOptions(
      { pairingId: pairingId ?? "" },
      { enabled: pairingId !== undefined, retry: false },
    ),
  );
  const approve = useMutation(
    trpc.scoutClient.approve.mutationOptions({
      onSuccess: async () => await pairing.refetch(),
    }),
  );

  if (pairingId === undefined) {
    return (
      <FriendlyPage>
        <FailureState title="This pairing link is incomplete" />
      </FriendlyPage>
    );
  }
  if (pairing.isPending) return <LoadingState label="Checking pairing…" />;
  if (pairing.isError) {
    return (
      <FriendlyPage>
        <FailureState
          title="This pairing link is invalid, expired, or unavailable"
          detail="Start again from Scout Client."
          onRetry={() => void pairing.refetch()}
        />
      </FriendlyPage>
    );
  }

  return (
    <ScoutClientPairingCard
      pairing={pairing.data}
      approvalState={
        approve.isError ? "error" : approve.isPending ? "pending" : "idle"
      }
      onApprove={() => {
        approve.mutate({ pairingId });
      }}
    />
  );
}
