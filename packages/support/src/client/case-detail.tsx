import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeftIcon,
  CheckIcon,
  GlobeIcon,
  LockIcon,
  RotateCcwIcon,
} from "lucide-react";
import { RouterLink } from "@shepherdjerred/console-client";
import {
  Banner,
  Button,
  Chip,
  RelativeTime,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { CaseDetail as CaseRecord } from "@shepherdjerred/ops-model/support/contract.ts";
import { useCaseActions } from "./case-actions.ts";
import { CaseComposer } from "./case-composer.tsx";
import { CaseControls } from "./case-controls.tsx";
import { CONTEXT_LABELS } from "./case-form.tsx";
import { loadFailed, protectedResult } from "./inbox-data.ts";
import { CHANNEL_LABELS, DELIVERY_LABELS, PRODUCTS } from "./inbox-model.ts";
import { ModeratedContent } from "./moderated-content.tsx";
import { useTRPCClient } from "./trpc.ts";

function hasPendingModeration(record: CaseRecord) {
  return (
    record.moderation?.title === "pending" ||
    record.moderation?.requester === "pending" ||
    Object.values(record.contextModeration ?? {}).includes("pending") ||
    record.messages.some(
      (message) =>
        message.moderation === "pending" ||
        message.authorModeration === "pending" ||
        message.attachments?.some((item) => item.moderation === "pending") ===
          true,
    )
  );
}

function Conversation({
  record,
}: {
  readonly record: CaseRecord;
}): React.JSX.Element {
  const newest = record.messages.at(-1)?.id;
  const scroll = useCallback(
    (node: HTMLDivElement | null) => {
      if (newest !== undefined && node !== null) {
        node.scrollTop = node.scrollHeight;
      }
    },
    [newest],
  );
  return (
    <div
      ref={scroll}
      className="support-thread"
      role="region"
      aria-label="Case conversation"
      tabIndex={0}
    >
      <ol className="support-message-list" role="list">
        {record.messages.map((message) => (
          <li
            key={message.id}
            className="support-message"
            data-kind={message.kind}
          >
            <div className="support-row support-row-wrap">
              <strong>{message.author}</strong>
              {message.kind === "note" && (
                <Chip severity="warning">
                  <LockIcon aria-hidden="true" /> Private note
                </Chip>
              )}
              {message.delivery !== null && (
                <Chip
                  severity={
                    message.delivery === "failed" ||
                    message.delivery === "unknown"
                      ? "warning"
                      : "info"
                  }
                >
                  {DELIVERY_LABELS[message.delivery]}
                </Chip>
              )}
              <RelativeTime value={message.createdAt} />
            </div>
            {message.authorModeration !== undefined &&
              message.authorModeration !== "cleared" && (
                <ModeratedContent
                  caseId={record.id}
                  sourceKey={`author:${message.id}`}
                  state={message.authorModeration}
                />
              )}
            {message.body.length > 0 && <p>{message.body}</p>}
            {message.moderation !== undefined &&
              message.moderation !== "cleared" && (
                <ModeratedContent
                  key={record.id}
                  caseId={record.id}
                  sourceKey={`message:${message.id}`}
                  state={message.moderation}
                />
              )}
            {message.attachments?.map((attachment) => (
              <ModeratedContent
                key={`${record.id}:${attachment.id}`}
                caseId={record.id}
                sourceKey={`scout-image:${attachment.id}`}
                state={attachment.moderation}
                image
              />
            ))}
          </li>
        ))}
      </ol>
    </div>
  );
}

function Context({
  record,
}: {
  readonly record: CaseRecord;
}): React.JSX.Element | null {
  const fields = Object.entries(record.context);
  const moderated = Object.entries(record.contextModeration ?? {});
  return fields.length === 0 && moderated.length === 0 ? null : (
    <dl className="support-context">
      {fields.map(([key, val]) => (
        <div key={key}>
          <dt>{CONTEXT_LABELS[key] ?? key}</dt>
          <dd>{val}</dd>
        </div>
      ))}
      {moderated.map(([key, state]) => (
        <div key={key}>
          <dt>{CONTEXT_LABELS[key] ?? key}</dt>
          <dd>
            <ModeratedContent
              caseId={record.id}
              sourceKey={`context:${key}`}
              state={state}
            />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function CaseRecordView({
  record,
  scope,
  stale,
}: {
  readonly record: CaseRecord;
  readonly scope: string;
  readonly stale: boolean;
}): React.JSX.Element {
  const actions = useCaseActions(scope, record.id);
  const product = PRODUCTS[record.product];
  const Icon = product.icon;
  const resolved = record.state === "resolved";
  return (
    <>
      {stale && (
        <Banner severity="warning" role="status">
          Showing the last available case. A refresh failed.
        </Banner>
      )}
      <header className="support-subject">
        <div className="support-row support-row-wrap">
          <div className="ui-chips">
            <Chip>{record.id}</Chip>
            <Chip>
              <Icon aria-hidden="true" /> {product.label}
            </Chip>
            {record.environment === "beta" && <Chip>Beta</Chip>}
          </div>
          <Button
            type="button"
            disabled={actions.busy}
            onClick={() => {
              actions.run(
                {
                  action: "triage",
                  fields: { state: resolved ? "needs-reply" : "resolved" },
                },
                record.revision,
              );
            }}
          >
            {resolved ? (
              <RotateCcwIcon aria-hidden="true" />
            ) : (
              <CheckIcon aria-hidden="true" />
            )}
            {resolved ? "Reopen" : "Resolve"}
          </Button>
        </div>
        <h2>{record.title ?? record.id}</h2>
        {record.moderation !== undefined &&
          record.moderation.title !== "cleared" && (
            <ModeratedContent
              key={`${record.id}:title`}
              caseId={record.id}
              sourceKey="title"
              state={record.moderation.title}
            />
          )}
        <p className="support-copy-muted">
          {record.requester ?? "Requester"} · {CHANNEL_LABELS[record.channel]}
        </p>
        {record.moderation !== undefined &&
          record.moderation.requester !== "cleared" && (
            <ModeratedContent
              key={`${record.id}:requester`}
              caseId={record.id}
              sourceKey="requester"
              state={record.moderation.requester}
            />
          )}
        <CaseControls record={record} actions={actions} scope={scope} />
        <Context record={record} />
        {record.destination?.public === true && (
          <div className="support-public">
            <GlobeIcon aria-hidden="true" />
            <p>{record.destination.label}. Approved comments are public.</p>
          </div>
        )}
        {record.deliveryProblem && (
          <Banner severity="warning">
            Check delivery before replying again.
          </Banner>
        )}
      </header>
      <Conversation record={record} />
      <CaseComposer record={record} actions={actions} />
    </>
  );
}

export function CaseDetail({
  id,
  scope,
  queueHref,
  opened,
}: {
  readonly id: string;
  readonly scope: string;
  readonly queueHref: string;
  readonly opened: boolean;
}): React.JSX.Element {
  const client = useTRPCClient();
  const detail = useQuery({
    queryKey: ["support", scope, "detail", id],
    queryFn: ({ signal }) =>
      protectedResult(() => client.get.query({ id }, { signal })),
    refetchInterval: ({ state: { data } }) =>
      data?.kind === "data" && hasPendingModeration(data.value)
        ? 20_000
        : false,
  });

  return (
    <section
      className="support-detail"
      aria-label={`Case ${id}`}
      data-opened={opened ? "" : undefined}
    >
      {opened && (
        <div className="support-detail-back">
          <RouterLink
            href={queueHref}
            className="support-back"
            id="support-case-start"
          >
            <ArrowLeftIcon aria-hidden="true" /> Cases
          </RouterLink>
        </div>
      )}
      <LoadingBlock
        values={{ record: Loaded.fromQueryOutcome(detail) }}
        fallback={<State kind="loading">Loading case…</State>}
        renderError={(errors) => (
          <State
            kind="error"
            action={
              <Button
                onClick={() => {
                  void detail.refetch();
                }}
              >
                Retry
              </Button>
            }
          >
            {loadFailed(errors[0].error, `Case ${id}`)}
          </State>
        )}
      >
        {({ record }, meta) => (
          <CaseRecordView
            key={record.id}
            record={record}
            scope={scope}
            stale={meta.errors.length > 0}
          />
        )}
      </LoadingBlock>
    </section>
  );
}
