// Deliberate violation of handlers-only-route.
import "#src/subcommand-handlers.ts";

export const illegalHandlersImportsTheCommandTable = true;
