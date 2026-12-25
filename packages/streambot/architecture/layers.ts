/**
 * Every directory under `src/`, with `web/` listed by its three parts because
 * they have different rules. `architecture-boundaries.test.ts` asserts that this
 * list equals the directories on disk, so a new directory fails the suite until
 * it is named here, and naming it makes every rule below forbid it.
 */
export const layers = [
  "commands",
  "config",
  "discord",
  "discovery",
  "history",
  "machine",
  "metadata",
  "moderation",
  "music",
  "observability",
  "pool",
  "session",
  "sources",
  "sports",
  "state",
  "station",
  "streamer",
  "types",
  "util",
  "voice",
  "web/client",
  "web/server",
  "web/shared",
];

/**
 * Every module of `commands/` but `playback-command-errors`. The media layers
 * throw the errors a command shows to a person, and need nothing else from it.
 * The same test asserts that this list equals the files on disk.
 */
export const commandsExceptErrors = [
  "automatic-channel",
  "music-command-handler",
  "numbered-playback",
  "play-mode",
  "play-observation",
  "playback-command-service",
  "playback-command-types",
  "playback-controls",
  "playback-input",
  "playback-recording",
  "playback-request",
  "queue-batch",
].map((name) => `commands/${name}`);

const isWeb = (layer: string) => layer.startsWith("web/");

/**
 * Everything a layer may not import, written as what it may. A directory added
 * to `layers` is then forbidden by each rule that does not name it.
 *
 * A layer that may import no part of `web/` is forbidden all of it.
 */
export function everythingExcept(...allowed: string[]): string[] {
  const forbidden = layers.filter((layer) => !allowed.includes(layer));
  return allowed.some((layer) => isWeb(layer))
    ? forbidden
    : [...forbidden.filter((layer) => !isWeb(layer)), "web"];
}

/** `everythingExcept` for a layer that may throw the errors of `commands/`. */
export function everythingExceptCommandErrors(...allowed: string[]): string[] {
  return [...everythingExcept("commands", ...allowed), ...commandsExceptErrors];
}
