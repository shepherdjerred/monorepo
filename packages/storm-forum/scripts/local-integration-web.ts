import path from "node:path";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { ACCOUNT_ORIGIN, type Docker } from "./local-integration-account.ts";

/**
 * Starts PHP and nginx for the disposable forum. Returns the directory holding a
 * changed nginx.conf, if it needed one, for the caller to delete.
 */
export async function startWeb(
  run: Docker,
  {
    app,
    web,
    accountSignIn,
  }: { app: string; web: string; accountSignIn: boolean },
) {
  let scratch: string | undefined;
  let nginx = path.resolve(import.meta.dirname, "../runtime/nginx.conf");
  if (accountSignIn) {
    // Chrome and Safari apply form-action to the redirects after a form post, so
    // the forum has to name the account site. Production does not do so yet.
    const source = await Bun.file(nginx).text();
    const allowed = source.replace(
      "form-action 'self'",
      `form-action 'self' ${ACCOUNT_ORIGIN}`,
    );
    if (allowed === source) {
      throw new Error("nginx.conf no longer sets form-action 'self'");
    }
    scratch = await mkdtemp(path.join(tmpdir(), "storm-forum-nginx-"));
    nginx = path.join(scratch, "nginx.conf");
    await Bun.write(nginx, allowed);
  }
  await run([
    "exec",
    "-d",
    app,
    "php-fpm",
    "--fpm-config",
    "/opt/storm-forum/runtime/fpm.conf",
  ]);
  await run([
    "run",
    "-d",
    "--rm",
    "--name",
    web,
    "--network",
    `container:${app}`,
    "--volumes-from",
    app,
    "-v",
    `${nginx}:/etc/nginx/nginx.conf:ro`,
    "--user",
    "1000:1000",
    "--entrypoint",
    "nginx",
    "nginx:1.31.6-alpine@sha256:df221db836e1754089190208cee7eeda94f233197056426eda74a43ab1abeac2",
    "-g",
    "daemon off;",
  ]);
  return scratch;
}

/** A signal handler alone does not keep Bun running, so this holds a timer too. */
export async function untilInterrupted() {
  const interrupted = Promise.withResolvers<undefined>();
  const hold = setInterval(() => {
    process.stdout.write("");
  }, 60_000);
  process.once("SIGINT", () => {
    interrupted.resolve(undefined);
  });
  await interrupted.promise;
  clearInterval(hold);
}
