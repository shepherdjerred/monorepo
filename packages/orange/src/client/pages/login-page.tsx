import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ViewerState } from "@shepherdjerred/orange/shared/types.ts";
import { trackOrangeEvent } from "@shepherdjerred/orange/client/lib/analytics.ts";
import { TextTabs } from "@shepherdjerred/orange/client/components/text-tabs.tsx";
import { PageTitle } from "@shepherdjerred/orange/client/lib/page-title.tsx";
import { useTRPC } from "@shepherdjerred/orange/client/lib/trpc.ts";

export default function LoginPage(props: {
  readonly viewer: ViewerState | undefined;
}) {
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
    <section className="hn-block">
      <PageTitle name="Sign in" />
      <h1>Sign in with Hacker News</h1>
      <p>
        Orange sends your password once to <code>news.ycombinator.com</code> and
        never stores it. It keeps the session cookie Hacker News returns,
        encrypted, to vote, favorite, reply, and submit as you. Orange is not
        affiliated with Y Combinator.
      </p>

      {loginDisabled && (
        <div className="hn-banner hn-banner-warn" role="status">
          Signing in is switched off right now.
        </div>
      )}

      {errorText !== null && (
        <div className="hn-banner hn-banner-error" role="alert">
          {errorText}
        </div>
      )}

      <TextTabs
        label="How to sign in"
        value={mode}
        options={[
          { value: "password", label: "password" },
          { value: "cookie", label: "session cookie" },
        ]}
        onSelect={(next) => {
          setMode(next);
          setErrorText(null);
        }}
      />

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

          <div className="hn-form-actions">
            <button
              type="submit"
              className="hn-btn"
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
              <code>user</code> cookie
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

          <div className="hn-form-actions">
            <button
              type="submit"
              className="hn-btn"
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
