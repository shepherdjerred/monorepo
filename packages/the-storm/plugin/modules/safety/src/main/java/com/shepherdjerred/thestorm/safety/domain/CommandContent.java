package com.shepherdjerred.thestorm.safety.domain;

import java.util.Locale;
import java.util.Set;

/** Separates authored prose from recipient names and command identifiers. */
public record CommandContent(String surface, String text, boolean screen, boolean secret) {
  private static final Set<String> PRIVATE =
      Set.of("msg", "tell", "whisper", "w", "m", "pm", "dm", "message");
  private static final Set<String> CHAT =
      Set.of(
          "g",
          "global",
          "war",
          "wc",
          "sc",
          "staffchat",
          "ac",
          "adminchat",
          "tc",
          "townchat",
          "t",
          "teammsg",
          "tm",
          "say",
          "dead",
          "me",
          "action",
          "emote",
          "r",
          "reply");
  private static final Set<String> SECRET =
      Set.of(
          "login",
          "register",
          "changepassword",
          "password",
          "cpassword",
          "auth",
          "discordlink",
          "link");
  private static final Set<String> PROSE =
      Set.of(
          "nick",
          "nickname",
          "sethome",
          "createhome",
          "setwarp",
          "createwarp",
          "renamehome",
          "renamewarp");
  private static final Set<String> MAIL = Set.of("mail", "letter", "letters", "inbox");
  private static final Set<String> TOWN = Set.of("town", "towns", "towny");
  private static final Set<String> TICKET =
      Set.of("ticket", "tickets", "report", "modreq", "helpop", "feedback", "safety");
  private static final Set<String> IDENTIFIERS =
      Set.of(
          "tp",
          "teleport",
          "tpa",
          "call",
          "tpask",
          "tpahere",
          "tpaccept",
          "tpyes",
          "tpdeny",
          "tpno",
          "tptoggle",
          "tpatoggle",
          "tpinfo",
          "arena",
          "ma",
          "mobarena",
          "rwf",
          "snd",
          "sd",
          "searchanddestroy",
          "redwarfare",
          "survival",
          "rtp",
          "wild",
          "wilderness",
          "randomtp",
          "tpr",
          "worlds",
          "travel",
          "worldlist",
          "mv",
          "mvtp",
          "mvl",
          "mvlist",
          "kit",
          "kits",
          "suicide",
          "unmute",
          "unban",
          "pardon",
          "tban",
          "bans",
          "ipban",
          "pardonip",
          "op",
          "deop",
          "gamemode",
          "gm",
          "gms",
          "gmc",
          "gma",
          "gmsp",
          "fly",
          "speed",
          "vanish",
          "v",
          "enderchest",
          "ec",
          "echest",
          "endersee",
          "invsee",
          "inv",
          "who",
          "online",
          "players",
          "lag",
          "mem",
          "memory",
          "coords",
          "whereami",
          "eat",
          "pt",
          "mob",
          "s",
          "day",
          "night",
          "sun",
          "rain",
          "home",
          "homes",
          "delhome",
          "remhome",
          "rmhome",
          "deletehome",
          "warp",
          "warps",
          "delwarp",
          "remwarp",
          "rmwarp",
          "deletewarp",
          "spawn",
          "hub",
          "lobby",
          "back",
          "return",
          "guide",
          "tutorial",
          "gettingstarted",
          "rules",
          "rule",
          "afk",
          "away",
          "clear",
          "heal",
          "feed",
          "time",
          "weather",
          "difficulty",
          "kill",
          "experience",
          "xp",
          "agent",
          "escalations",
          "channels",
          "ch",
          "channel",
          "chat",
          "ignore",
          "unignore",
          "realname",
          "rn",
          "baltop",
          "balancetop",
          "moneytop",
          "richest",
          "btop",
          "balance",
          "bal",
          "money",
          "wallet",
          "crystals",
          "crystal",
          "cr",
          "pay",
          "eco",
          "economy",
          "claim",
          "claimchunk",
          "unclaim",
          "abandonclaim",
          "unclaimchunk",
          "lock",
          "unlock",
          "cunlock",
          "cprivate",
          "cpublic",
          "cdonation",
          "cpersist",
          "cinfo",
          "cremove",
          "cmodify",
          "quests",
          "q",
          "quest",
          "journal",
          "skills",
          "skill",
          "mcmmo",
          "mcstats",
          "mctop",
          "spells",
          "spell",
          "magic",
          "graves",
          "grave",
          "deathchest",
          "corpse",
          "shop",
          "shops",
          "chestshop",
          "shopinfo",
          "iteminfo",
          "ii",
          "itemdb",
          "help",
          "?",
          "pl",
          "plugins",
          "ver",
          "version",
          "about",
          "icanhasbukkit",
          "motd",
          "links",
          "website",
          "site",
          "web",
          "wiki",
          "docs",
          "map",
          "livemap",
          "bluemap",
          "dynmap",
          "perks",
          "ranks",
          "tracks",
          "trash",
          "disposal",
          "bin",
          "list",
          "ping",
          "playtime",
          "seen",
          "stats",
          "getpos",
          "compass",
          "depth");

  public static CommandContent parse(String raw) {
    var pieces = raw.strip().split("\\s+", 2);
    var label =
        pieces[0].replaceFirst("^/", "").toLowerCase(Locale.ROOT).replaceFirst("^[^:]+:", "");
    var arguments = pieces.length == 2 ? pieces[1] : "";
    if (SECRET.contains(label)
        || (label.equals("discord") && arguments.toLowerCase(Locale.ROOT).startsWith("link")))
      return new CommandContent("command", "/" + label + " [redacted]", false, true);
    if (PRIVATE.contains(label)) return addressed(arguments);
    if (CHAT.contains(label))
      return new CommandContent("chat", arguments, !arguments.isBlank(), false);
    if (MAIL.contains(label)) return mail(arguments);
    if (TOWN.contains(label)) return town(arguments);
    if (TICKET.contains(label)) {
      return ticket(label, arguments);
    }
    if (IDENTIFIERS.contains(label) || arguments.isBlank())
      return new CommandContent("command", arguments, false, false);
    return new CommandContent(
        PROSE.contains(label) ? label : "command-content", arguments, true, false);
  }

  private static CommandContent addressed(String arguments) {
    var parts = arguments.split("\\s+", 2);
    return new CommandContent(
        "message", parts.length == 2 ? parts[1] : "", parts.length == 2, false);
  }

  private static CommandContent ticket(String label, String arguments) {
    var operation = arguments.split("\\s+", 2)[0].toLowerCase(Locale.ROOT);
    return new CommandContent(
        "ticket",
        arguments,
        !arguments.isBlank()
            && !label.equals("safety")
            && !Set.of("view", "claim", "escalate", "reopen", "list").contains(operation),
        false);
  }

  private static CommandContent mail(String arguments) {
    var parts = arguments.split("\\s+", 3);
    if (parts.length == 3 && Set.of("send", "reply").contains(parts[0].toLowerCase(Locale.ROOT)))
      return new CommandContent("letter", parts[2], true, false);
    return new CommandContent("command", arguments, false, false);
  }

  private static CommandContent town(String arguments) {
    var parts = arguments.split("\\s+", 2);
    if (parts.length == 2
        && Set.of("create", "new", "rename").contains(parts[0].toLowerCase(Locale.ROOT)))
      return new CommandContent("town-name", parts[1], true, false);
    return new CommandContent("command", arguments, false, false);
  }
}
