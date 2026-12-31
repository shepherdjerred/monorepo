import type { Context } from "hono";
import { html } from "hono/html";

type Html = ReturnType<typeof html>;

/** A small page in the site's own style. It loads no script. */
export function page(
  settingsPage: string,
  { title, body }: { title: string; body: Html },
): Html {
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title} | The Storm</title>
        <link rel="stylesheet" href="${stylesheetOf(settingsPage)}" />
      </head>
      <body>
        <header class="masthead">
          <a href="https://ts-mc.net/">The Storm</a>
        </header>
        <main>${body}</main>
      </body>
    </html>`;
}

/** The built settings page's stylesheet, whose name changes with its content. */
function stylesheetOf(settingsPage: string): string {
  const href = /<link rel="stylesheet"[^>]* href="(?<href>[^"]+)"/u.exec(
    settingsPage,
  )?.groups?.["href"];
  if (href === undefined)
    throw new Error("The settings page links no stylesheet");
  return href;
}

/** One field of a form. Anyone can send one that does not parse. */
export async function formField(
  c: Context,
  name: string,
): Promise<string | undefined> {
  try {
    const form = await c.req.parseBody();
    const value = form[name];
    return typeof value === "string" ? value : undefined;
  } catch {
    return undefined;
  }
}

const TROUBLE = {
  wrong: "That code did not work. Check it, or get a new one in Minecraft.",
  limited: "There have been too many tries. Wait a few minutes and try again.",
} as const;

/** Where people type a code. Both kinds have one, so neither fits the other. */
export function codePage(
  settingsPage: string,
  action: "/code" | "/connect/code",
  trouble?: keyof typeof TROUBLE,
): Html {
  const signingIn = action === "/code";
  return page(settingsPage, {
    title: "Enter your code",
    body: html`<h1>Enter your code</h1>
      ${
        trouble === undefined
          ? ""
          : html`<p class="notice" role="alert">${TROUBLE[trouble]}</p>`
      }
      <form method="post" action="${action}" class="code">
        <label for="code">
          Code from
          <code>${signingIn ? "/settings web" : "/connect"}</code>
        </label>
        <input
          id="code"
          name="code"
          required
          maxlength="20"
          autocomplete="off"
          autocapitalize="characters"
          spellcheck="false"
        />
        <button type="submit">Continue</button>
      </form>
      <p>
        Only type a code that you asked for in Minecraft yourself. Never tell it
        to anyone. Staff will never ask for it.
      </p>`,
  });
}

/** Asked before any code signs someone in. Its answer carries no code. */
export function codeQuestion(
  settingsPage: string,
  { to, from }: { to: string; from: string | null },
): Html {
  return page(settingsPage, {
    title: "Sign in",
    body: html`<h1>Sign in as ${to}?</h1>
      <div class="notice">
        <p>
          ${from === null ? "" : `You are signed in ${from}. `}This code signs
          you in as ${to}.
        </p>
        <p>If you did not ask for this code in Minecraft, do not continue.</p>
      </div>
      <div class="choices">
        <form method="post" action="/code/confirm">
          <button type="submit">Sign in as ${to}</button>
        </form>
        <form method="post" action="/code/cancel">
          <button type="submit" class="quiet">Do not sign in</button>
        </form>
      </div>`,
  });
}
