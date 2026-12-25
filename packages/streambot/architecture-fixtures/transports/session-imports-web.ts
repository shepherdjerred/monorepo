// Deliberate violation of session-does-not-depend-on-the-web.
import "@shepherdjerred/streambot/web/server/session-store.ts";

export const illegalSessionDependency = true;
