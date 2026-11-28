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
import { useMemo, useState } from "react";
import { useParams } from "react-router";

import {
  MailApiError,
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
import { routerLink } from "./router-link.tsx";

function describeDetailError(error: unknown): {
  readonly isNotFound: boolean;
  readonly message: string;
} {
  if (error instanceof MailApiError) {
    return {
      isNotFound: error.status === 404,
      message: error.message,
    };
  }
  if (error instanceof Error) {
    return {
      isNotFound: false,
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

export function MessageDetailPage(): React.JSX.Element {
  const { id = "" } = useParams();
  const detailQuery = useAdminMessageDetail(id);
  const retryMutation = useRetryMessageMutation(id);
  const [retryNotice, setRetryNotice] = useState<string | null>(null);

  const pageTitle = detailDocumentTitle(detailQuery.data?.subject);
  syncDocumentTitle(pageTitle);

  const handleRetry = (): void => {
    setRetryNotice(null);
    retryMutation.mutate(undefined, {
      onSuccess: (response) => {
        setRetryNotice(
          `Queued message ${response.message.id} for immediate delivery retry.`,
        );
      },
    });
  };

  const retryError =
    retryMutation.error instanceof Error
      ? retryMutation.error.message
      : retryMutation.isError
        ? "Unable to retry message delivery."
        : null;

  const backLead = <BackLink href="/" label="Outbox" renderLink={routerLink} />;

  if (detailQuery.isError) {
    const described = describeDetailError(detailQuery.error);
    return (
      <main id="main">
        <title>{pageTitle}</title>
        <HeaderBar
          lead={backLead}
          title={
            described.isNotFound ? "Message not found" : "Message unavailable"
          }
        />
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
      </main>
    );
  }

  if (detailQuery.data === undefined) {
    return (
      <main id="main">
        <title>{pageTitle}</title>
        <HeaderBar lead={backLead} title="Loading message…" />
        <State kind="loading">Loading message details…</State>
      </main>
    );
  }

  return (
    <main id="main">
      <title>{pageTitle}</title>
      <MessageDetailView
        key={detailQuery.data.id}
        detail={detailQuery.data}
        isRetrying={retryMutation.isPending}
        retryNotice={retryNotice}
        retryError={retryError}
        onRetry={handleRetry}
      />
    </main>
  );
}
