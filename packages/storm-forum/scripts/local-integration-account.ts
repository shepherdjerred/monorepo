import path from "node:path";
import { randomBytes } from "node:crypto";

export type Docker = (args: string[]) => Promise<string>;

/** Where the fake Storm account site answers, for the forum and for a browser. */
export const ACCOUNT_ORIGIN = "http://127.0.0.1:18797";

export const accountSignInEnvironment = () => ({
  STORM_FORUM_ACCOUNT_ORIGIN: ACCOUNT_ORIGIN,
  STORM_FORUM_ACCOUNT_CLIENT_SECRET: randomBytes(32).toString("hex"),
  STORM_FORUM_ACCOUNT_PASS_KEY: randomBytes(32).toString("hex"),
  FIXTURE_PASSWORD: randomBytes(16).toString("hex"),
});

/** Every page needs the release styles and a season; joining needs registration open. */
export async function prepareAccountSignIn(run: Docker, app: string) {
  const command = ["exec", "-w", "/app/forum", app, "php", "cmd.php"];
  await run([...command, "storm:styles"]);
  await run([
    ...command,
    "storm:policy",
    "--registration",
    "enabled",
    "--season",
    "normal",
  ]);
}

export async function runAccountSignInCases(run: Docker, app: string) {
  const tests = path.resolve(import.meta.dirname, "../test");
  await run([
    "exec",
    "-d",
    app,
    "bun",
    "/opt/storm-forum/test/fake-storm-account.ts",
  ]);
  const cases = Bun.spawn(
    ["bun", path.join(tests, "account-signin-http.ts"), app],
    { stdout: "inherit", stderr: "inherit", windowsHide: true },
  );
  if ((await cases.exited) !== 0) {
    throw new Error("The Storm account sign-in cases failed");
  }
}
