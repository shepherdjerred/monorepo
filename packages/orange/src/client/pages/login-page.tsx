import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ViewerState } from "@shepherdjerred/orange/shared/types.ts";
import { trackOrangeEvent } from "@shepherdjerred/orange/client/lib/analytics.ts";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

export function LoginPage(props: { readonly viewer: ViewerState | undefined }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [mode, setMode] = useState<"password" | "cookie">("password");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [cookieValue, setCookieValue] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);

  const onSuccess = (method: "password" | "cookie") => {
    trackOrangeEvent("orange:login_completed", { method });
    void queryClient.invalidateQueries();
    void navigate({ to: "/" });
  };

  const passwordLogin = useMutation(
    trpc.auth.loginWithPassword.mutationOptions({
      onSuccess: () => {
        onSuccess("password");
      },
      onError: (err) => {
        setErrorText(err.message);
      },
    }),
  );

  const cookieLogin = useMutation(
    trpc.auth.loginWithCookie.mutationOptions({
      onSuccess: () => {
        onSuccess("cookie");
      },
      onError: (err) => {
        setErrorText(err.message);
      },
    }),
  );

  const loginDisabled = props.viewer?.flags.loginEnabled === false;

  return (
    <section className="hn-section-card" style={{ maxWidth: "560px" }}>
      <h1 style={{ margin: "0 0 8px", fontSize: "16px" }}>
        Connect Hacker News Account
      </h1>
      <p
        style={{
          fontSize: "12.5px",
          color: "var(--hn-ink-meta)",
          margin: "0 0 12px",
        }}
      >
        <strong>Orange</strong> is an unofficial third-party client for Hacker
        News (not affiliated with Y Combinator). Connecting your HN account
        syncs your Orange user notes, read history, bookmarks, and mute filters.
        Your password is forwarded once to{" "}
        <code>news.ycombinator.com/login</code> and{" "}
        <strong>never stored or logged</strong>; only the resulting HN session
        cookie is encrypted at rest (AES-256-GCM) to proxy upvotes, favorites,
        replies, and submissions.
      </p>

      {loginDisabled && (
        <div className="hn-banner hn-banner-warn" role="status">
          New logins are temporarily paused by operator configuration.
        </div>
      )}

      {errorText !== null && (
        <div className="hn-banner hn-banner-error" role="alert">
          {errorText}
        </div>
      )}

      <div className="hn-filter-pills" style={{ marginBottom: "12px" }}>
        <button
          type="button"
          className={mode === "password" ? "hn-pill is-active" : "hn-pill"}
          onClick={() => {
            setMode("password");
            setErrorText(null);
          }}
        >
          HN Username &amp; Password
        </button>
        <button
          type="button"
          className={mode === "cookie" ? "hn-pill is-active" : "hn-pill"}
          onClick={() => {
            setMode("cookie");
            setErrorText(null);
          }}
        >
          Paste HN Session Cookie
        </button>
      </div>

      {mode === "password" ? (
        <form
          className="hn-form"
          onSubmit={(event) => {
            event.preventDefault();
            setErrorText(null);
            passwordLogin.mutate({
              username: username.trim(),
              password,
            });
          }}
        >
          <div className="hn-field">
            <label htmlFor="hn-login-user">HN Username</label>
            <input
              id="hn-login-user"
              name="username"
              type="text"
              autoComplete="username"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              required
              value={username}
              onChange={(e) => {
                setUsername(e.target.value);
              }}
            />
          </div>

          <div className="hn-field">
            <label htmlFor="hn-login-pass">HN Password</label>
            <input
              id="hn-login-pass"
              name="password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
          </div>

          <div>
            <button
              type="submit"
              className="hn-btn hn-btn-primary"
              disabled={
                loginDisabled ||
                passwordLogin.isPending ||
                username.trim().length === 0 ||
                password.length === 0
              }
            >
              {passwordLogin.isPending ? "Signing in…" : "Sign in with HN"}
            </button>
          </div>
        </form>
      ) : (
        <form
          className="hn-form"
          onSubmit={(event) => {
            event.preventDefault();
            setErrorText(null);
            cookieLogin.mutate({ cookie: cookieValue.trim() });
          }}
        >
          <div className="hn-field">
            <label htmlFor="hn-login-cookie">
              HN <code>user</code> cookie value (<code>username&amp;token</code>
              )
            </label>
            <input
              id="hn-login-cookie"
              type="password"
              required
              placeholder="pg&amp;..."
              value={cookieValue}
              onChange={(e) => {
                setCookieValue(e.target.value);
              }}
            />
          </div>

          <div>
            <button
              type="submit"
              className="hn-btn hn-btn-primary"
              disabled={
                loginDisabled ||
                cookieLogin.isPending ||
                cookieValue.trim().length === 0
              }
            >
              {cookieLogin.isPending ? "Verifying…" : "Sign in with cookie"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
