// Deliberate violation of config-does-not-depend-on-its-readers.
import "@shepherdjerred/streambot/session/session-types.ts";

export const illegalConfigDependency = true;
