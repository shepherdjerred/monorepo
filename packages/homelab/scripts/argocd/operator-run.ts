import path from "node:path";

const USAGE =
  "Usage: operator-run.ts <assert-apply-safe|set-revision|sync-managed> <app> <revision> [request-id]";
const TOKEN_NAME = "ARGOCD_OPERATOR_RUN_TOKEN";

function operatorArgs(args: readonly string[]) {
  const [action, app = "", revision = "", requestId = ""] = args;
  if (
    !/^[a-z0-9][a-z0-9.-]*$/.test(app) ||
    !/^[a-z0-9][\w./-]*$/i.test(revision) ||
    (action !== "assert-apply-safe" &&
      action !== "set-revision" &&
      action !== "sync-managed")
  ) {
    throw new Error(USAGE);
  }
  if (action === "sync-managed") {
    if (
      args.length !== 4 ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)
    ) {
      throw new Error("sync-managed requires an exact request UUID. " + USAGE);
    }
  } else if (args.length !== 3) {
    throw new Error(USAGE);
  }
  return { action, app, revision, requestId };
}

export function operatorInvocation(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
) {
  const { action, app, revision, requestId } = operatorArgs(args);
  const token = env[TOKEN_NAME];
  if (token === undefined || token.trim().length === 0) {
    throw new Error(
      "Run with toolkit run --env ARGOCD_OPERATOR_RUN_TOKEN and enroll the operator credential first.",
    );
  }

  const childEnv = { ...env };
  delete childEnv.ARGOCD_OPERATOR_RUN_TOKEN;
  delete childEnv.ARGOCD_AUTH_TOKEN;
  delete childEnv.ARGOCD_OPTS;
  delete childEnv.ARGOCD_TOKEN;
  delete childEnv.OP_SERVICE_ACCOUNT_TOKEN;

  if (action === "set-revision") {
    return {
      argv: ["argocd", "app", "set", app, "--revision", revision, "--grpc-web"],
      env: {
        ...childEnv,
        ARGOCD_SERVER: env.ARGOCD_SERVER ?? "argocd.tailnet-1a49.ts.net",
        ARGOCD_AUTH_TOKEN: token,
      },
    };
  }

  return {
    argv: [
      process.execPath,
      path.join(import.meta.dir, "argocd.ts"),
      action,
      app,
      "--revision",
      revision,
      ...(action === "sync-managed" ? ["--request-id", requestId] : []),
    ],
    env: { ...childEnv, ARGOCD_TOKEN: token },
  };
}

if (import.meta.main) {
  if (Bun.argv.length === 3 && Bun.argv[2] === "--help") {
    console.log(USAGE);
  } else {
    try {
      const invocation = operatorInvocation(Bun.argv.slice(2), Bun.env);
      process.exitCode = await Bun.spawn(invocation.argv, {
        env: invocation.env,
        stdio: ["inherit", "inherit", "inherit"],
        windowsHide: true,
      }).exited;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
  }
}
