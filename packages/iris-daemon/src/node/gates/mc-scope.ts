import { classifyCommand } from "@shepherdjerred/mc-build/core/console-command.ts";

export type McScope = {
  readonly scopeKey: string;
  readonly scopeLabel: string;
  readonly onceOnly: boolean;
};

const MODERATION: McScope = {
  scopeKey: "mc:moderation",
  scopeLabel: "TSMC moderation: ban, mute, kick, warn, and undoing those",
  onceOnly: false,
};
const MESSAGES: McScope = {
  scopeKey: "mc:messages",
  scopeLabel: "TSMC messages to players",
  onceOnly: false,
};
const EVERYDAY: McScope = {
  scopeKey: "mc:everyday",
  scopeLabel:
    "Everyday TSMC commands: teleport, give, game mode, time, weather",
  onceOnly: false,
};

const SCOPE_BY_HEAD: ReadonlyMap<string, McScope> = new Map([
  ...[
    "ban",
    "ban-ip",
    "banip",
    "tempban",
    "pardon",
    "pardon-ip",
    "unban",
    "unbanip",
    "kick",
    "mute",
    "tempmute",
    "unmute",
    "warn",
    "unwarn",
    "jail",
    "unjail",
    "freeze",
    "unfreeze",
  ].map((head): [string, McScope] => [head, MODERATION]),
  ...[
    "say",
    "broadcast",
    "bc",
    "tell",
    "msg",
    "w",
    "tellraw",
    "title",
    "mail",
  ].map((head): [string, McScope] => [head, MESSAGES]),
  ...[
    "tp",
    "teleport",
    "give",
    "gamemode",
    "effect",
    "enchant",
    "xp",
    "experience",
    "time",
    "weather",
    "heal",
    "feed",
    "crystals",
  ].map((head): [string, McScope] => [head, EVERYDAY]),
]);

/** `@a` and friends turn a command about one player into one about everyone. */
const PLAYER_SELECTOR = /(?:^|\s)@[a-z]/iu;

/**
 * What a longer approval of a live command would cover. Only commands named
 * above get one. The rest can stop the server, change ranks, edit the world or
 * do something this list doesn't know, so each of them is approved by itself.
 */
export function scopeForMcCommand(options: {
  readonly isConsole: boolean;
  readonly head: string;
  readonly subcommand: string;
  readonly commandText: string;
  readonly hasOverride: boolean;
}): McScope {
  const { isConsole, head, commandText } = options;
  const single: McScope = {
    scopeKey: `mc:once:${isConsole ? head || "unknown" : options.subcommand}`,
    scopeLabel: `TSMC ${isConsole ? head : options.subcommand}`,
    onceOnly: true,
  };
  const scope = isConsole ? SCOPE_BY_HEAD.get(head) : undefined;
  if (
    scope === undefined ||
    options.hasOverride ||
    /[\n\r]/u.test(commandText)
  ) {
    return single;
  }
  if (scope !== MESSAGES && PLAYER_SELECTOR.test(commandText)) return single;
  // A ban is "dangerous" to the server's own guard, and is still moderation.
  return scope === MODERATION || classifyCommand(commandText) === "write"
    ? scope
    : single;
}
