import {
  BackLink,
  Banner,
  Button,
  CodeBlock,
  EmailPreview,
  HeaderBar,
  State,
  Tabs,
  formatBytes,
  type TabOption,
} from "@shepherdjerred/console-ui";
import {
  formatMailClientLabel,
  type AdminMessageDetail,
} from "@shepherdjerred/mail/shared/contract.ts";
import { useMemo, useState, type ReactNode } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";

import {
  isNotFoundError,
  useAdminMessageDetail,
  useRetryMessageMutation,
} from "./api.ts";
import {
  defaultDetailTab,
  detailDocumentTitle,
  syncDocumentTitle,
  type DetailTab,
} from "./format.ts";
import {
  AttemptsTable,
  HeadersTable,
  MessageMetaGrid,
} from "./message-detail-parts.tsx";
import { MailCliStrip } from "./mail-cli-strip.tsx";
import { routerLink } from "./router-link.tsx";

function describeDetailError(error: unknown): {
  readonly isNotFound: boolean;
  readonly message: string;
} {
  if (error instanceof Error) {
    return {
      isNotFound: isNotFoundError(error),
      message: error.message,
    };
  }
  return {
    isNotFound: false,
    message: "Unable to load message details.",
  };
}

export function MessageDetailView({
  detail,
  isRetrying,
  retryNotice,
  retryError,
  initialTab,
  onRetry,
}: {
  readonly detail: AdminMessageDetail;
  readonly isRetrying: boolean;
  readonly retryNotice: string | null;
  readonly retryError: string | null;
  readonly initialTab?: DetailTab;
  readonly onRetry: () => void;
}): React.JSX.Element {
  const fallbackTab = defaultDetailTab(detail);
  const [selectedTab, setSelectedTab] = useState<DetailTab | undefined>(
    initialTab,
  );
  const activeTab = selectedTab ?? fallbackTab;

  const canRetry = detail.status === "failed" || detail.status === "retrying";
  const headerMeta = `${formatMailClientLabel(detail.clientId)} · ${detail.protocol.toUpperCase()} · ${formatBytes(detail.sizeBytes)}`;
  const subjectText =
    detail.subject.length > 0 ? detail.subject : "(no subject)";

  const tabOptions: readonly TabOption<DetailTab>[] = useMemo(
    () => [
      { value: "plain", label: "Plain text" },
      { value: "html", label: "HTML preview" },
      {
        value: "diagnostics",
        label: "Headers & attempts",
        count: detail.attempts.length,
      },
    ],
    [detail.attempts.length],
  );

  return (
    <>
      <HeaderBar
        lead={<BackLink href="/" label="Outbox" renderLink={routerLink} />}
        title={subjectText}
        titleId="main-heading"
        meta={headerMeta}
        actions={
          canRetry ? (
            <Button variant="primary" disabled={isRetrying} onClick={onRetry}>
              {isRetrying ? "Queueing retry…" : "Retry delivery"}
            </Button>
          ) : undefined
        }
      />

      <p role="status" aria-live="polite" className="ui-sr-only">
        {retryNotice ?? ""}
      </p>
      {retryNotice === null ? null : (
        <div aria-hidden="true">
          <Banner severity="ok">{retryNotice}</Banner>
        </div>
      )}

      {retryError === null ? null : (
        <Banner severity="error" role="alert">
          {retryError}
        </Banner>
      )}

      <MailCliStrip id={detail.id} canRetry={canRetry} />

      <MessageMetaGrid detail={detail} />

      <section aria-label="Message payload and diagnostics">
        <div className="ui-toolbar">
          <Tabs
            label="Message payload and diagnostics"
            options={tabOptions}
            value={activeTab}
            onChange={setSelectedTab}
          />
        </div>

        <div
          role="tabpanel"
          aria-label="Plain text"
          hidden={activeTab !== "plain"}
        >
          {detail.plainBody !== null && detail.plainBody.length > 0 ? (
            <CodeBlock code={detail.plainBody} label="Plain text body" wrap />
          ) : (
            <State kind="empty">
              No plain-text body was submitted for this message.
            </State>
          )}
        </div>

        <div
          role="tabpanel"
          aria-label="HTML preview"
          hidden={activeTab !== "html"}
        >
          {detail.htmlBody !== null && detail.htmlBody.length > 0 ? (
            <EmailPreview
              html={detail.htmlBody}
              title={`HTML email preview: ${subjectText}`}
            />
          ) : (
            <State kind="empty">
              No HTML body was submitted for this message.
            </State>
          )}
        </div>

        <div
          role="tabpanel"
          aria-label="Headers & attempts"
          hidden={activeTab !== "diagnostics"}
        >
          <AttemptsTable attempts={detail.attempts} />
          <HeadersTable headers={detail.headers} />
        </div>
      </section>
    </>
  );
}

export function MessageDetailPage({
  id,
}: {
  readonly id: string;
}): React.JSX.Element {
  const detailQuery = useAdminMessageDetail(id);
  const retryMutation = useRetryMessageMutation(id);
  const [retryNotice, setRetryNotice] = useState<string | null>(null);

  const detail = Loaded.fromQuery(detailQuery);
  const pageTitle = detailDocumentTitle(
    Loaded.getOrElse(detail, null)?.subject,
  );
  syncDocumentTitle(pageTitle);

  const handleRetry = (): void => {
    setRetryNotice(null);
    retryMutation.mutate(
      { id },
      {
        onSuccess: (response) => {
          setRetryNotice(
            `Queued message ${response.message.id} for immediate delivery retry.`,
          );
        },
      },
    );
  };

  const retryError =
    retryMutation.error instanceof Error
      ? retryMutation.error.message
      : retryMutation.isError
        ? "Unable to retry message delivery."
        : null;

  return (
    <main id="main">
      <title>{pageTitle}</title>
      <LoadingBlock
        values={{ detail }}
        fallback={
          <UnavailableMessage title="Loading message…">
            <State kind="loading">Loading message details…</State>
          </UnavailableMessage>
        }
        renderError={([failure]) => {
          const described = describeDetailError(failure.error);
          return (
            <UnavailableMessage
              title={
                described.isNotFound
                  ? "Message not found"
                  : "Message unavailable"
              }
            >
              <Banner
                severity="error"
                role="alert"
                actions={
                  described.isNotFound ? undefined : (
                    <Button
                      onClick={() => {
                        void detailQuery.refetch();
                      }}
                    >
                      Retry
                    </Button>
                  )
                }
              >
                {described.message}
              </Banner>
            </UnavailableMessage>
          );
        }}
      >
        {({ detail: data }, { errors }) => (
          <>
            {errors.length > 0 && (
              <Banner severity="warning" role="status">
                Showing the last known message details. Refresh failed.
              </Banner>
            )}
            <MessageDetailView
              key={data.id}
              detail={data}
              isRetrying={retryMutation.isPending}
              retryNotice={retryNotice}
              retryError={retryError}
              onRetry={handleRetry}
            />
          </>
        )}
      </LoadingBlock>
    </main>
  );
}

function UnavailableMessage({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <>
      <HeaderBar
        lead={<BackLink href="/" label="Outbox" renderLink={routerLink} />}
        title={title}
        titleId="main-heading"
      />
      {children}
    </>
  );
}
