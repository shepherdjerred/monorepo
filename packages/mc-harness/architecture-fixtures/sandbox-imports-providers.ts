// Deliberate violation of sandbox-describes-a-disposable-server.
import "#providers/docker/provider.ts";

export const illegalSandboxImportsProviders = true;
