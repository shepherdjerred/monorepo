import type { Hono } from "hono";
import { html } from "hono/html";
import type { Shell } from "#account/server/pages.ts";

const SUBMIT_ONCE = "/oauth/submit-once.js";

/**
 * Pressing "Continue" twice would send the second form with a session that the
 * first one replaced, and could sign the person out. Without this script the page
 * still works. Coming back to the page makes the button work again.
 *
 * Only the page that asks about the forum may load it. Other pages the server
 * writes run no script, because their address can hold a sign-in link that still
 * works. This one's address never does, and the script reads and sends nothing.
 */
export function addSubmitOnce(app: Hono): void {
  app.get(SUBMIT_ONCE, (c) => {
    c.header("Content-Type", "text/javascript; charset=utf-8");
    return c.body(`"use strict";
let sent = false;
addEventListener("submit", (event) => {
  if (sent) event.preventDefault();
  sent = true;
});
addEventListener("pageshow", () => {
  sent = false;
});
`);
  });
}

const accountList = (account: string[]) =>
  html`<ul>
    ${account.map((name) => html`<li><bdi>${name}</bdi></li>`)}
  </ul>`;

const hidden = (fields: Record<string, string>) =>
  Object.entries(fields).map(
    ([name, value]) =>
      html`<input type="hidden" name="${name}" value="${value}" />`,
  );

/** Asked before this browser's account is told to the forum. */
export function continuePage(
  shell: Shell,
  { account, fields }: { account: string[]; fields: Record<string, string> },
) {
  return shell({
    title: "Continue to the forum",
    body: html`<script src="${SUBMIT_ONCE}" defer></script>
      <h1>Continue to The Storm Forum?</h1>
      <div class="notice">
        <p>This browser is signed in to the Storm account with:</p>
        ${accountList(account)}
        <p>
          The forum signs you in with this account, or asks you to join. It gets
          your Minecraft name and no Discord details.
        </p>
        <p>
          Only continue if this is your account and you chose to sign in on the
          forum just now.
        </p>
      </div>
      <div class="choices">
        <form method="post" action="/oauth/authorize">
          ${hidden(fields)}
          <button type="submit" class="accountButton accountPrimary">
            Continue to the forum
          </button>
        </form>
        <form action="/settings">
          <button type="submit" class="quiet accountButton">
            Do not continue
          </button>
        </form>
      </div>`,
  });
}

/**
 * For a browser without a session that will do. Signing in happens in another
 * tab, so that no address to return to has to be kept or trusted.
 */
export function signInFirstPage(
  shell: Shell,
  { usedForum, again }: { usedForum: boolean; again: string },
) {
  return shell({
    title: "Sign in first",
    body: html`<h1>Sign in to your Storm account first</h1>
      ${
        usedForum
          ? html`<p class="notice">
              This browser signed in to Storm with the forum, which can't be
              used to sign in to the forum again. Use Minecraft or Discord, or
              log in on the forum with your forum password.
            </p>`
          : ""
      }
      <ol>
        <li>
          In Minecraft, type <code>/settings web</code> and open the link in
          this browser. You can also
          <a href="/settings" target="_blank" rel="noopener"
            >sign in another way in a new tab</a
          >.
        </li>
        <li>Come back to this page and <a href="${again}">continue</a>.</li>
      </ol>`,
  });
}

/**
 * Before an account gets its first forum user. That person can then sign in to
 * it, so being signed in is not enough, as for every other way to sign in.
 */
export function provePage(
  shell: Shell,
  {
    account,
    fields,
    again,
  }: {
    account: string[];
    /** Null once the change is open and only the proof is missing. */
    fields: Record<string, string> | null;
    again: string;
  },
) {
  return shell({
    title: "Show that this account is yours",
    body: html`<h1>Show that this Storm account is yours</h1>
      <div class="notice">
        <p>This browser is signed in to the Storm account with:</p>
        ${accountList(account)}
        <p>
          No forum account is connected to it yet. The one you use next will be
          connected to it, so this is asked once. Stop here if you did not
          choose to sign in on the forum.
        </p>
      </div>
      ${
        fields === null
          ? html`<ol>
              <li>
                In Minecraft, type <code>/connect</code> and open the link in
                this browser. On Bedrock Edition,
                <a href="/connect/code" target="_blank" rel="noopener"
                  >enter the code</a
                >
                instead. To use Discord, open
                <a href="/accounts" target="_blank" rel="noopener"
                  >connected accounts</a
                >.
              </li>
              <li>
                Come back to this page and <a href="${again}">continue</a>.
              </li>
            </ol>`
          : html`<form method="post" action="/oauth/authorize/prove">
              ${hidden(fields)}
              <button type="submit" class="accountButton accountPrimary">
                Start
              </button>
            </form>`
      }`,
  });
}

/** Nothing can be sent back, because the address to send it to is not trusted. */
export function badRequestPage(shell: Shell) {
  return shell({
    title: "This link doesn't work",
    body: html`<h1>This link doesn't work</h1>
      <p>Go back to the forum and try signing in again.</p>`,
  });
}
