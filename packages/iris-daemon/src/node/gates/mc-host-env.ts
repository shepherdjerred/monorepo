import path from "node:path";

/** Read from `~/.iris/secrets/env` for the `mc` tool alone. */
export const MC_SECRET_KEYS = ["MC_BRIDGE_TOKEN"] as const;

/** Where `deploy:jobs` puts the bundled mc daemon, under `~/.iris/app`. */
export const MC_RUNTIME_DIR = "mc-runtime";
/** Written by `issue:mc-kubeconfig`; Seatbelt hides the whole secrets directory. */
export const MC_KUBECONFIG_FILE = "mc-harness.kubeconfig";
export const MC_KUBE_CONTEXT = "mc-harness@torvalds";

/**
 * Bootstrap for `toolkit mc` on the Iris host. The runtime root stops toolkit
 * from taking daemon code from a checkout found through the working directory,
 * which sandboxed Iris can write. The kubeconfig is the scoped mc-harness
 * ServiceAccount's own, so nothing here can reach an admin identity. The names
 * are the mc-harness bootstrap contract (its README and `daemon/config.ts`).
 */
export function mcHostEnv(
  irisHome: string,
  secretsDir: string,
): Record<string, string> {
  return {
    TOOLKIT_MC_RUNTIME_ROOT: path.join(irisHome, "app", MC_RUNTIME_DIR),
    TOOLKIT_MC_INSTANCE: "default",
    MC_KUBE_IDENTITY: "direct",
    MC_KUBE_CONFIG: path.join(secretsDir, MC_KUBECONFIG_FILE),
    MC_KUBE_CONTEXT: MC_KUBE_CONTEXT,
  };
}
