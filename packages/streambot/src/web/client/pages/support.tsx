import { useRef, useState, type SubmitEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import {
  ReportHistorySchema,
  ReportReceiptSchema,
  ReportSchema,
  type Report,
  type ReportHistory,
} from "@shepherdjerred/streambot/web/shared/support.ts";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useRemote } from "@shepherdjerred/streambot/web/client/remote.tsx";
import {
  apiRequest,
  postJson,
} from "@shepherdjerred/streambot/web/client/api.ts";
import { FailureNotice } from "@shepherdjerred/streambot/web/client/failure-notice.tsx";
import { PageHeading } from "@shepherdjerred/streambot/web/client/library/page-heading.tsx";
import { playbackPosition } from "@shepherdjerred/streambot/web/client/room/position.ts";
import {
  RequestFailure,
  requestFailure,
  useLoad,
} from "@shepherdjerred/streambot/web/client/use-load.ts";
import "@shepherdjerred/streambot/web/client/styles/support.css";

const endpoint = "/api/support";

function ReportForm({ onCreated }: { onCreated: () => void }) {
  const { me, view } = useRemote();
  const attempt = useRef<Report | null>(null);
  const [validation, setValidation] = useState("");
  const [receipt, setReceipt] = useState("");
  const players =
    view?.room.players.filter(
      (player) => player.current?.token !== undefined,
    ) ?? [];
  const submit = useMutation({
    mutationFn: async (report: Report) => {
      const result = await apiRequest(
        endpoint,
        ReportReceiptSchema,
        postJson(report, me.csrfToken),
      );
      if (!result.ok) throw new RequestFailure(result.failure);
      return result.data;
    },
  });
  function fileReport(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submit.isPending) return;
    const form = event.currentTarget;
    if (attempt.current === null) {
      const data = new FormData(form);
      const player = players.find(
        ({ current }) => current?.token === data.get("playback"),
      );
      const token = player?.current?.token;
      const position =
        player === undefined || view === null
          ? null
          : playbackPosition(player, view.clock, Date.now());
      const result = ReportSchema.safeParse({
        requestId: crypto.randomUUID(),
        title: data.get("title"),
        kind: data.get("kind"),
        body: data.get("body"),
        ...(token === undefined
          ? {}
          : {
              playback: {
                session: token,
                ...(position === null
                  ? {}
                  : { position: Math.floor(position) }),
              },
            }),
      });
      if (!result.success) {
        setValidation("Enter a subject and describe what happened.");
        form.querySelector<HTMLTextAreaElement>(":invalid, textarea")?.focus();
        return;
      }
      attempt.current = result.data;
    }
    setReceipt("");
    submit.mutate(attempt.current, {
      onSuccess: ({ id }) => {
        attempt.current = null;
        form.reset();
        setReceipt(`Report ${id} was sent.`);
        onCreated();
      },
    });
  }
  return (
    <form
      className="support-form"
      aria-labelledby="support-report"
      method="post"
      action={endpoint}
      onSubmit={fileReport}
      onInput={() => {
        attempt.current = null;
        setValidation("");
        if (submit.error !== null) submit.reset();
      }}
    >
      <h2 id="support-report">Send feedback</h2>
      <fieldset disabled={submit.isPending}>
        <legend className="visually-hidden">Report details</legend>
        <label className="support-field">
          Subject
          <input name="title" required maxLength={120} />
        </label>
        <label className="support-field">
          Category
          <select name="kind" defaultValue="bug">
            <option value="bug">Problem</option>
            <option value="question">Question</option>
            <option value="idea">Suggestion</option>
          </select>
        </label>
        <label className="support-field">
          What happened?
          <textarea name="body" required maxLength={8000} rows={5} />
        </label>
        {players.length > 0 && (
          <label className="support-field">
            Attach playback reference and position
            <select name="playback" defaultValue="">
              <option value="">Do not attach</option>
              {players.map((player) => (
                <option key={player.slot} value={player.current?.token}>
                  Channel {player.slot} ·{" "}
                  {player.transport === "listen" ? "Listen" : "Watch"}
                </option>
              ))}
            </select>
          </label>
        )}
        <button className="btn" type="submit">
          {submit.isPending ? "Sending…" : "Send report"}
        </button>
      </fieldset>
      <p role="status">{receipt}</p>
      {validation !== "" && <p role="alert">{validation}</p>}
      {submit.error instanceof RequestFailure && (
        <p role="alert">
          <FailureNotice failure={submit.error.failure} />
        </p>
      )}
    </form>
  );
}

const stateLabels = {
  "needs-reply": "Received",
  investigating: "Investigating",
  "waiting-on-customer": "Replied",
  resolved: "Resolved",
};

function ReportList({ history }: { history: ReportHistory }) {
  if (history.length === 0) return <p className="muted">No reports yet.</p>;
  return (
    <ul className="support-cases">
      {history.map((report) => (
        <li key={report.id}>
          <details>
            <summary>
              <strong>{report.title}</strong>{" "}
              <span>
                {report.id} · {stateLabels[report.state]}
              </span>
            </summary>
            <ol>
              {report.messages.map((message) => (
                <li key={message.id}>
                  <strong>
                    {message.kind === "inbound" ? "You" : "Support"}
                  </strong>
                  <p>{message.body}</p>
                </li>
              ))}
            </ol>
          </details>
        </li>
      ))}
    </ul>
  );
}

export function SupportPage() {
  const { me } = useRemote();
  const history = useLoad(endpoint, ReportHistorySchema, me.user.userId);
  return (
    <div className="page support-page">
      <PageHeading title="Support" />
      <p className="muted">
        OpenAI may check your report for harmful content before support staff
        view it.
      </p>
      <ReportForm onCreated={history.retry} />
      <section aria-labelledby="support-history">
        <h2 id="support-history">Your reports</h2>
        <LoadingBlock
          values={{ history: history.state }}
          fallback={<p aria-busy="true">Loading reports…</p>}
          renderError={(errors) => (
            <FailureNotice
              failure={requestFailure(errors)}
              onRetry={history.retry}
            />
          )}
        >
          {({ history: reports }) => (
            <>
              {history.state.status === "degraded" && (
                <p role="status">
                  Showing prior reports.{" "}
                  <FailureNotice
                    failure={requestFailure(history.state.errors)}
                    onRetry={history.retry}
                  />
                </p>
              )}
              <ReportList history={reports} />
            </>
          )}
        </LoadingBlock>
      </section>
    </div>
  );
}
