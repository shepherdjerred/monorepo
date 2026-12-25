// Deliberate violation of commands-do-not-depend-on-the-dispatcher.
import "#handlers/analytics/index.ts";

export const illegalCommandsImportsAHandler = true;
