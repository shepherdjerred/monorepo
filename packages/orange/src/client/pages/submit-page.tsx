import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ViewerState } from "@shepherdjerred/orange/shared/types.ts";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

export default function SubmitPage(props: {
  readonly viewer: ViewerState | undefined;
}) {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const [title, setTitle] = useState("");
  const [url, setUrl] = useState("");
  const [text, setText] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);

  const submitMutation = useMutation(
    trpc.hnActions.submit.mutationOptions({
      onSuccess: (res) => {
        if (res.itemId === null) {
          void navigate({ to: "/new", search: { page: 1 } });
        } else {
          void navigate({
            to: "/item/$id",
            params: { id: String(res.itemId) },
          });
        }
      },
      onError: (err) => {
        setErrorText(err.message);
      },
    }),
  );

  if (props.viewer === undefined) {
    return (
      <div className="hn-loading-box" role="status">
        Loading…
      </div>
    );
  }

  if (!props.viewer.authenticated) {
    return (
      <div className="hn-block">
        <PageTitle name="Submit" />
        <h1>Submit</h1>
        <p>
          <Link to="/login">Sign in with Hacker News</Link> to submit a link or
          Ask HN post.
        </p>
      </div>
    );
  }

  return (
    <section className="hn-block">
      <PageTitle name="Submit" />
      <h1>Submit</h1>

      {!props.viewer.flags.writesEnabled && (
        <div className="hn-banner hn-banner-warn" role="status">
          Submitting from Orange is switched off right now.{" "}
          <a
            href="https://news.ycombinator.com/submit"
            rel="noopener noreferrer"
            target="_blank"
          >
            Submit on news.ycombinator.com
          </a>
        </div>
      )}

      {errorText !== null && (
        <div className="hn-banner hn-banner-error" role="alert">
          {errorText}
        </div>
      )}

      <form
        className="hn-form"
        onSubmit={(event) => {
          event.preventDefault();
          setErrorText(null);
          const trimmedUrl = url.trim();
          const trimmedText = text.trim();
          submitMutation.mutate({
            title: title.trim(),
            ...(trimmedUrl.length > 0 ? { url: trimmedUrl } : {}),
            ...(trimmedText.length > 0 ? { text: trimmedText } : {}),
          });
        }}
      >
        <div className="hn-field">
          <label htmlFor="submit-title">
            Title <span className="hn-hint">({String(title.length)}/80)</span>
          </label>
          <input
            id="submit-title"
            type="text"
            required
            maxLength={80}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
            }}
          />
        </div>

        <div className="hn-field">
          <label htmlFor="submit-url">URL</label>
          <input
            id="submit-url"
            type="url"
            aria-describedby="submit-url-hint"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
            }}
          />
          <span id="submit-url-hint" className="hn-hint">
            Leave blank to ask a question.
          </span>
        </div>

        <div className="hn-field">
          <label htmlFor="submit-text">Text</label>
          <textarea
            id="submit-text"
            rows={6}
            maxLength={16_000}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
            }}
          />
        </div>

        <div className="hn-form-actions">
          <button
            type="submit"
            className="hn-btn"
            disabled={
              submitMutation.isPending ||
              !props.viewer.flags.writesEnabled ||
              title.trim().length === 0
            }
          >
            {submitMutation.isPending ? "Submitting…" : "Submit"}
          </button>
        </div>
      </form>
    </section>
  );
}
