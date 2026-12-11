package com.shepherdjerred.thestorm.essentials.adapter.paper;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import org.bukkit.command.CommandSender;
import org.jspecify.annotations.Nullable;

/** Curated, permission-aware command catalog for {@code /help} and {@code /?}. */
final class HelpCatalog {

  static final String DOCS_URL = "https://docs.ts-mc.net/";
  static final String STAFF_CATEGORY = "staff";

  record Entry(
      String name,
      String usage,
      List<String> aliases,
      String description,
      @Nullable String permission,
      boolean requiresIdentity) {

    Entry requires(String requiredPermission) {
      return new Entry(name, usage, aliases, description, requiredPermission, requiresIdentity);
    }

    boolean visibleTo(CommandSender sender, boolean identity) {
      if (requiresIdentity && !identity) {
        return false;
      }
      return permission == null || sender.hasPermission(permission);
    }

    boolean matches(String query) {
      if (name.equalsIgnoreCase(query)) {
        return true;
      }
      for (var alias : aliases) {
        if (alias.equalsIgnoreCase(query)) {
          return true;
        }
      }
      return false;
    }
  }

  record Category(String id, String title, String summary, List<Entry> entries) {}

  private static final List<Category> CATEGORIES =
      List.of(
          new Category(
              "start",
              "Getting Started & Info",
              "Guide, rules, server links, live map & tickets",
              List.of(
                  entry(
                          "guide",
                          "guide",
                          List.of("tutorial", "gettingstarted"),
                          "Open the first-session welcome book.")
                      .requires(EssentialsPermissions.GUIDE),
                  entry("rules", "rules", List.of("rule"), "Read the server rules book.")
                      .requires(EssentialsPermissions.RULES),
                  entry(
                          "kit",
                          "kit",
                          List.of("kits"),
                          "See what the first-join starter kit holds and where minigame kits are.")
                      .requires(EssentialsPermissions.KIT),
                  entry("motd", "motd", List.of(), "Show the join message and server links."),
                  entry("links", "links", List.of(), "Show all official Storm links."),
                  entry(
                      "version",
                      "version",
                      List.of("ver", "about"),
                      "Show which Java and Bedrock versions can join."),
                  entry("plugins", "plugins", List.of("pl"), "List the server's plugins."),
                  entry(
                      "website",
                      "website",
                      List.of("site", "web"),
                      "Open The Storm website (ts-mc.net)."),
                  entry(
                      "wiki",
                      "wiki",
                      List.of("docs"),
                      "Open the player documentation (docs.ts-mc.net)."),
                  entry(
                      "map",
                      "map",
                      List.of("livemap", "bluemap", "dynmap"),
                      "Open the live 3D BlueMap (bluemap.ts-mc.net)."),
                  entry(
                      "discord",
                      "discord [link <code>|unlink|dms <on|off>]",
                      List.of(),
                      "Get the Discord invite or link your account."),
                  entry(
                      "ticket",
                      "ticket <message>",
                      List.of("report", "modreq", "helpop", "tickets"),
                      "Open a support ticket or view your tickets."))),
          new Category(
              "travel",
              "Travel & Worlds",
              "Worlds, random teleport, homes, warps & TPA",
              List.of(
                  entry(
                      "worlds",
                      "worlds [world]",
                      List.of("travel", "worldlist", "mv", "mvtp", "mvl", "mvlist"),
                      "Open the world travel hub or travel directly to a world."),
                  entry(
                      "rtp",
                      "rtp [world|biome]",
                      List.of("wild", "wilderness", "randomtp", "tpr"),
                      "Teleport to a random safe location in the wild."),
                  entry(
                      "travelcompass",
                      "travelcompass",
                      List.of(),
                      "Get your Travel Compass back after dropping it to put it away."),
                  entry("spawn", "spawn", List.of("hub", "lobby"), "Return to spawn.")
                      .requires(EssentialsPermissions.SPAWN),
                  entry(
                          "back",
                          "back",
                          List.of("return"),
                          "Return to your previous teleport or death location.")
                      .requires(EssentialsPermissions.BACK),
                  entry("home", "home [name]", List.of(), "Teleport to a saved home.")
                      .requires(EssentialsPermissions.HOME),
                  entry(
                          "sethome",
                          "sethome [name]",
                          List.of("createhome"),
                          "Save your current spot as a home.")
                      .requires(EssentialsPermissions.HOME),
                  entry(
                          "delhome",
                          "delhome <name>",
                          List.of("remhome", "rmhome", "deletehome"),
                          "Delete a saved home.")
                      .requires(EssentialsPermissions.HOME),
                  entry("homes", "homes", List.of(), "List all of your saved homes.")
                      .requires(EssentialsPermissions.HOME),
                  entry("warp", "warp [name]", List.of("warps"), "List warps or travel to one.")
                      .requires(EssentialsPermissions.WARP),
                  entry(
                          "tpa",
                          "tpa <player>",
                          List.of("call", "tpask"),
                          "Ask to teleport to another player.")
                      .requires(EssentialsPermissions.TPA),
                  entry(
                          "tpahere",
                          "tpahere <player>",
                          List.of(),
                          "Ask another player to teleport to you.")
                      .requires(EssentialsPermissions.TPA),
                  entry(
                          "tpaccept",
                          "tpaccept [player]",
                          List.of("tpyes"),
                          "Accept a pending teleport request.")
                      .requires(EssentialsPermissions.TPA),
                  entry(
                          "tpdeny",
                          "tpdeny [player]",
                          List.of("tpno"),
                          "Decline a pending teleport request.")
                      .requires(EssentialsPermissions.TPA),
                  entry(
                          "tpacancel",
                          "tpacancel",
                          List.of("tpcancel"),
                          "Withdraw the teleport requests you sent.")
                      .requires(EssentialsPermissions.TPA),
                  entry(
                          "tptoggle",
                          "tptoggle",
                          List.of("tpatoggle"),
                          "Toggle incoming teleport requests.")
                      .requires(EssentialsPermissions.TPA),
                  entry(
                      "tpinfo",
                      "tpinfo [category]",
                      List.of(),
                      "Inspect teleport costs, cooldowns & rules."))),
          new Category(
              "land",
              "Camps, Towns, Claims & Locks",
              "Land protection, containers, PvP & market plots",
              List.of(
                  entry(
                      "camp",
                      "camp <create|info|invite|join|leave|delete>",
                      List.of(),
                      "Start or manage a personal camp before founding a town."),
                  entry(
                      "town",
                      "town [create|info|list|invite|join|bank|...]",
                      List.of("towns", "towny"),
                      "Found, join, and manage towns."),
                  entry(
                      "claim",
                      "claim",
                      List.of("claimchunk"),
                      "Claim the current chunk for your camp or town."),
                  entry(
                      "unclaim",
                      "unclaim",
                      List.of("abandonclaim", "unclaimchunk"),
                      "Release the current chunk claim."),
                  entry(
                      "lock",
                      "lock [info|trust|untrust|share|redstone|password]",
                      List.of("lwc", "cprivate", "cinfo", "cmodify"),
                      "Protect chests, doors, and containers."),
                  entry(
                      "unlock",
                      "unlock",
                      List.of("cunlock", "cremove"),
                      "Remove a lock from the block you are looking at."),
                  entry(
                      "cpublic",
                      "cpublic",
                      List.of("cdonation", "cpassword", "cpersist"),
                      "Quick LWC-style public, donation, password, or persist lock modes."),
                  entry(
                      "pvp", "pvp [on|off|status]", List.of(), "Toggle your survival PvP opt-in."),
                  entry(
                      "areamessages",
                      "areamessages [chat|title|actionbar|off]",
                      List.of(),
                      "Choose how entering Spawn, towns and claims is shown."),
                  entry(
                      "plot",
                      "plot [list|rent|info|extend|unrent]",
                      List.of(),
                      "Rent and manage survival market shop plots."))),
          new Category(
              "economy",
              "Economy, Shops, Sorting & Banks",
              "Crystals, trading, chest sorting, banks & trash",
              List.of(
                  entry(
                      "balance",
                      "balance [player]",
                      List.of("bal", "money", "wallet", "crystals"),
                      "Check your crystal balance."),
                  entry(
                      "pay",
                      "pay <player> <amount>",
                      List.of(),
                      "Send crystals to another player."),
                  entry(
                      "baltop",
                      "baltop [page]",
                      List.of("balancetop", "moneytop", "richest", "btop"),
                      "View the richest players leaderboard."),
                  entry(
                      "shop",
                      "shop [catalog]",
                      List.of("shops", "chestshop"),
                      "Browse NPC shops or manage chest shops."),
                  entry(
                      "iteminfo",
                      "iteminfo [item]",
                      List.of("ii", "itemdb"),
                      "Show an item's shop ID and details."),
                  entry(
                      "sort",
                      "sort [settings]",
                      List.of(),
                      "Sort your inventory or configure auto-sorting."),
                  entry(
                      "bank",
                      "bank [create|add|find|trust|...]",
                      List.of(),
                      "Create and search linked deposit banks."),
                  entry(
                          "trash",
                          "trash",
                          List.of("disposal", "bin"),
                          "Open a portable disposal chest (items deleted on close).")
                      .requires(EssentialsPermissions.TRASH))),
          new Category(
              "games",
              "Minigames & Creative",
              "Mob Arena, Search and Destroy & Creative plots",
              List.of(
                  entry(
                      "arena",
                      "arena <join|leave|class|ready|spec|list|top> [arena]",
                      List.of("ma", "mobarena"),
                      "Join or spectate Mob Arena (defaults to colosseum: /ma j)."),
                  entry(
                      "survival",
                      "survival <guide|classes|upgrades|ability|status|tips>",
                      List.of(),
                      "Survival Arena classes, upgrades, abilities & tips."),
                  entry(
                      "rwf",
                      "rwf <join|leave|kits|kit|buy|vote|spectate|stats|top>",
                      List.of("snd", "sd", "searchanddestroy", "redwarfare"),
                      "Play or spectate Search and Destroy."),
                  entry(
                      "creative",
                      "creative <leave|auto|claim|home|visit|trust|flag|clear|...>",
                      List.of("plots", "plotme", "p", "p2"),
                      "Claim and build on Creative plots. /creative leave or /spawn takes you"
                          + " back."))),
          new Category(
              "progression",
              "Quests, Skills, Spells & Perks",
              "Quests, mcMMO-style skills, spells, tracks & graves",
              List.of(
                  entry(
                      "quests",
                      "quests",
                      List.of("q", "quest", "journal"),
                      "Open your quest journal and track progress."),
                  entry(
                      "skills",
                      "skills [skill]",
                      List.of("mcmmo", "skill", "mcstats"),
                      "View your skill levels and bonuses."),
                  entry("mctop", "mctop [skill]", List.of(), "View skill leaderboards."),
                  entry(
                      "spells",
                      "spells",
                      List.of("spell", "magic"),
                      "Browse and manage your spells."),
                  entry(
                      "perks",
                      "perks [buy <track>|info <track>]",
                      List.of("ranks", "tracks"),
                      "View or buy progression track levels."),
                  entry("shards", "shards", List.of(), "Check Storm Shard upgrades and guide."),
                  entry(
                      "stargate",
                      "stargate <network|info|...>",
                      List.of(),
                      "Manage Stargate teleport networks."),
                  entry(
                      "graves",
                      "graves",
                      List.of("grave", "deathchest", "corpse"),
                      "List your active death graves and coordinates."),
                  entry(
                      "beginnersluck",
                      "beginnersluck",
                      List.of(),
                      "Check your newcomer mob-protection status."))),
          new Category(
              "social",
              "Chat, Mail & Utilities",
              "Messages, channels, online players, ping, playtime & coords",
              List.of(
                  entry(
                      "msg",
                      "msg <player> <message>",
                      List.of("m", "pm", "dm", "tell", "w", "whisper", "message"),
                      "Send a private message."),
                  entry(
                      "r", "r <message>", List.of("reply"), "Reply to your last private message."),
                  entry(
                      "ignore",
                      "ignore [player]",
                      List.of("block"),
                      "Hide a player's chat, messages, teleport requests and payment notices."),
                  entry(
                      "unignore",
                      "unignore <player>",
                      List.of("unblock"),
                      "Stop ignoring a player."),
                  entry("ignorelist", "ignorelist", List.of(), "List the players you ignore."),
                  entry(
                      "mail",
                      "mail [send <player> <text>|read <id>|reply <id> <text>|delete <id>]",
                      List.of("letter", "letters", "inbox"),
                      "Send and read offline mail."),
                  entry(
                      "channels",
                      "channels",
                      List.of("ch", "channel", "chat"),
                      "List and switch chat channels."),
                  entry(
                      "g", "g [message]", List.of("global"), "Switch to or speak in Global chat."),
                  entry(
                      "tc",
                      "tc [message]",
                      List.of("townchat"),
                      "Switch to or speak in Town chat."),
                  entry(
                      "me",
                      "me <action>",
                      List.of("action", "emote"),
                      "Send a third-person action message."),
                  entry("afk", "afk", List.of("away"), "Mark yourself away or back.")
                      .requires(EssentialsPermissions.AFK),
                  entry(
                      "list",
                      "list",
                      List.of("who", "online", "players"),
                      "See who is currently online."),
                  entry("ping", "ping [player]", List.of(), "Check your connection latency.")
                      .requires(EssentialsPermissions.PING),
                  entry("playtime", "playtime [player]", List.of(), "Check your total playtime.")
                      .requires(EssentialsPermissions.PLAYTIME),
                  entry(
                      "seen",
                      "seen [player]",
                      List.of(),
                      "Check when a player was last online and their playtime."),
                  entry(
                      "stats",
                      "stats [player]",
                      List.of(),
                      "View server or player analytics and web profile."),
                  entry(
                          "getpos",
                          "getpos [player]",
                          List.of("coords", "whereami"),
                          "Show your current world and coordinates.")
                      .requires(EssentialsPermissions.GETPOS),
                  entry(
                          "compass",
                          "compass",
                          List.of(),
                          "Show your current facing direction and yaw.")
                      .requires(EssentialsPermissions.COMPASS),
                  entry(
                          "depth",
                          "depth",
                          List.of(),
                          "Show your current elevation relative to sea level.")
                      .requires(EssentialsPermissions.DEPTH),
                  entry(
                      "toggle-tips",
                      "toggle-tips",
                      List.of(),
                      "Turn periodic chat tips on or off."),
                  identityEntry(
                      "nick", "nick <name|off>", List.of("nickname"), "Set your nickname."),
                  identityEntry(
                      "realname",
                      "realname <nickname>",
                      List.of("rn"),
                      "Find the username behind a nickname."),
                  identityEntry(
                      "msgtoggle", "msgtoggle", List.of(), "Toggle incoming private messages."),
                  identityEntry(
                      "rtoggle", "rtoggle", List.of(), "Toggle reply target locking for /r."))));

  private HelpCatalog() {}

  static List<Category> categories() {
    return CATEGORIES;
  }

  static Optional<Category> category(String id) {
    for (var category : CATEGORIES) {
      if (category.id().equalsIgnoreCase(id)) {
        return Optional.of(category);
      }
    }
    return Optional.empty();
  }

  static List<Entry> visibleEntries(CommandSender sender, Category category, boolean identity) {
    return category.entries().stream().filter(entry -> entry.visibleTo(sender, identity)).toList();
  }

  static Optional<Entry> findEntry(CommandSender sender, String query, boolean identity) {
    var normalized = stripSlash(query);
    for (var category : CATEGORIES) {
      for (var entry : category.entries()) {
        if (entry.visibleTo(sender, identity) && entry.matches(normalized)) {
          return Optional.of(entry);
        }
      }
    }
    return Optional.empty();
  }

  private record ModerationItem(String name, String usage, String permission) {}

  private static final List<ModerationItem> MODERATION_ITEMS =
      List.of(
          new ModerationItem("setwarp", "setwarp <name>", EssentialsPermissions.SET_WARP),
          new ModerationItem("delwarp", "delwarp <name>", EssentialsPermissions.DEL_WARP),
          new ModerationItem("kick", "kick <player> [reason]", EssentialsPermissions.KICK),
          new ModerationItem("ban", "ban <player> [reason]", EssentialsPermissions.BAN),
          new ModerationItem(
              "tempban", "tempban <player> <duration> [reason]", EssentialsPermissions.BAN),
          new ModerationItem("unban", "unban <player>", EssentialsPermissions.BAN),
          new ModerationItem("banlist", "banlist", EssentialsPermissions.BAN),
          new ModerationItem("history", "history <player>", EssentialsPermissions.HISTORY),
          new ModerationItem("socialspy", "socialspy", EssentialsPermissions.PREFIX + "socialspy"));

  static Map<String, String> moderationCommands(CommandSender sender) {
    var visible = new TreeMap<String, String>();
    for (var item : MODERATION_ITEMS) {
      if (sender.hasPermission(item.permission())) {
        visible.put(item.name(), item.usage());
      }
    }
    return visible;
  }

  static List<String> suggestTopics(
      CommandSender sender, boolean identity, Map<String, String> staffCommands) {
    var topics = new ArrayList<String>();
    for (var category : CATEGORIES) {
      var entries = visibleEntries(sender, category, identity);
      if (!entries.isEmpty()) {
        topics.add(category.id());
        entries.forEach(entry -> topics.add(entry.name()));
      }
    }
    if (!staffCommands.isEmpty()) {
      topics.add(STAFF_CATEGORY);
      topics.addAll(staffCommands.keySet());
    }
    return topics;
  }

  static String stripSlash(String input) {
    var trimmed = input.strip();
    return trimmed.startsWith("/")
        ? trimmed.substring(1).toLowerCase(Locale.ROOT)
        : trimmed.toLowerCase(Locale.ROOT);
  }

  private static Entry entry(String name, String usage, List<String> aliases, String description) {
    return new Entry(name, usage, aliases, description, null, false);
  }

  private static Entry identityEntry(
      String name, String usage, List<String> aliases, String description) {
    return new Entry(name, usage, aliases, description, EssentialsPermissions.PREFIX + name, true);
  }
}
