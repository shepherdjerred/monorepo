package com.shepherdjerred.thestorm.messages.config;

import static com.fasterxml.jackson.annotation.JsonCreator.Mode.DELEGATING;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.shepherdjerred.thestorm.messages.domain.CommandBlocklist;
import com.shepherdjerred.thestorm.messages.domain.DeathCatalog;
import com.shepherdjerred.thestorm.messages.domain.DeathCause;
import com.shepherdjerred.thestorm.messages.domain.DeathSpamLimiter;
import com.shepherdjerred.thestorm.messages.domain.TemplatePool;
import java.net.URI;
import java.time.Duration;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * {@code plugins/TheStorm/messages.yml}. Text shown in chat, the tab list and the server list is
 * MiniMessage, except death messages, which are plain text with {@code {player}}, {@code {killer}}
 * and {@code {weapon}} placeholders that the plugin styles.
 *
 * @param deaths death messages and death-spam limits
 * @param motd server-list messages, shown in rotation, one per ping
 * @param firstJoinMessage MiniMessage broadcast on a player's first join ({@code <player>})
 * @param joinMotd chat lines shown to human players on join and on {@code /motd}
 * @param serverLinks Pause-menu server links shown to Java 1.21+ clients
 * @param announcements periodic tips and ads
 * @param tab the tab list header and footer
 * @param commands commands hidden from players
 */
public record MessagesConfig(
    Deaths deaths,
    List<Motd> motd,
    String firstJoinMessage,
    List<String> joinMotd,
    List<ServerLink> serverLinks,
    Announcements announcements,
    Tab tab,
    Commands commands) {

  public MessagesConfig {
    motd = List.copyOf(motd);
    if (motd.isEmpty()) {
      throw new IllegalArgumentException("motd must list at least one message");
    }
    requireText(firstJoinMessage, "firstJoinMessage");
    if (!firstJoinMessage.contains("<player>")) {
      throw new IllegalArgumentException(
          "firstJoinMessage must contain the <player> placeholder: " + firstJoinMessage);
    }
    joinMotd = List.copyOf(joinMotd);
    if (joinMotd.isEmpty()) {
      throw new IllegalArgumentException("joinMotd must list at least one line");
    }
    joinMotd.forEach(line -> requireText(line, "joinMotd"));
    serverLinks = List.copyOf(serverLinks);
    var seenLinkCommands = new HashSet<String>();
    for (var link : serverLinks) {
      for (var command : link.commands()) {
        if ("links".equals(command)) {
          throw new IllegalArgumentException(
              "serverLinks.commands cannot reserve 'links' (registered automatically)");
        }
        if (!seenLinkCommands.add(command)) {
          throw new IllegalArgumentException(
              "serverLinks.commands lists a command twice: " + command);
        }
      }
    }
  }

  /** Death messages and their validated catalog. */
  public static final class Deaths {

    /** Raw YAML shape, converted to one validated catalog by {@link Deaths}. */
    public record Raw(
        Spam spam,
        String unarmed,
        Map<String, List<String>> causes,
        MobDeaths mobs,
        PlayerDeaths players) {}

    private final Spam spam;
    private final String unarmed;
    private final Map<String, List<String>> causes;
    private final MobDeaths mobs;
    private final PlayerDeaths players;
    private final DeathCatalog catalog;

    /**
     * @param raw the death-message fields from YAML
     */
    @JsonCreator(mode = DELEGATING)
    public Deaths(Raw raw) {
      requireText(raw.unarmed(), "deaths.unarmed");
      this.spam = raw.spam();
      this.unarmed = raw.unarmed();
      this.causes = Map.copyOf(raw.causes());
      this.mobs = raw.mobs();
      this.players = raw.players();
      this.catalog = catalog(this.causes, mobs, players);
    }

    public Spam spam() {
      return spam;
    }

    public String unarmed() {
      return unarmed;
    }

    public Map<String, List<String>> causes() {
      return causes;
    }

    public MobDeaths mobs() {
      return mobs;
    }

    public PlayerDeaths players() {
      return players;
    }

    /** The validated catalog built when YAML was loaded. */
    public DeathCatalog catalog() {
      return catalog;
    }

    private static DeathCatalog catalog(
        Map<String, List<String>> causes, MobDeaths mobs, PlayerDeaths players) {
      var byCause = new EnumMap<DeathCause, TemplatePool>(DeathCause.class);
      causes.forEach((key, lines) -> byCause.put(cause(key), TemplatePool.parse(lines)));
      return new DeathCatalog(byCause, mobs.toDomain(), players.toDomain());
    }
  }

  /**
   * Death-spam limits: a player's deaths stop being broadcast after {@code maxDeaths} within {@code
   * window}, until they go a full window without dying.
   *
   * @param maxDeaths broadcast deaths allowed per window
   * @param window an ISO-8601 duration such as {@code PT5M}
   */
  public record Spam(int maxDeaths, Duration window) {

    public Spam {
      // Validates the invariants.
      DeathSpamLimiter.of(maxDeaths, window);
    }

    /** A limiter that has seen no deaths. */
    public DeathSpamLimiter limiter() {
      return DeathSpamLimiter.of(maxDeaths, window);
    }
  }

  /**
   * Deaths to mobs.
   *
   * @param any the general list
   * @param groups lists for particular mobs
   */
  public record MobDeaths(List<String> any, List<MobGroup> groups) {

    public MobDeaths {
      any = List.copyOf(any);
      groups = List.copyOf(groups);
    }

    DeathCatalog.Mobs toDomain() {
      return toDomain(any, groups);
    }

    private static DeathCatalog.Mobs toDomain(List<String> any, List<MobGroup> groups) {
      var byType = new HashMap<String, TemplatePool>();
      for (var group : groups) {
        var pool = TemplatePool.parse(group.messages());
        for (var type : group.types()) {
          if (byType.put(type, pool) != null) {
            throw new IllegalArgumentException("mob " + type + " is in more than one group");
          }
        }
      }
      return new DeathCatalog.Mobs(TemplatePool.parse(any), byType);
    }
  }

  /**
   * Messages shared by a group of related mobs, such as every kind of zombie.
   *
   * @param types entity type keys without namespace, such as {@code zombie_villager}
   * @param messages the templates
   */
  public record MobGroup(List<String> types, List<String> messages) {

    public MobGroup {
      types = List.copyOf(types);
      messages = List.copyOf(messages);
      if (types.isEmpty()) {
        throw new IllegalArgumentException("a mob group must name at least one type");
      }
      if (new HashSet<>(types).size() != types.size()) {
        throw new IllegalArgumentException("a mob group lists a type twice: " + types);
      }
    }
  }

  /**
   * Deaths to other players.
   *
   * @param any the general list
   * @param byCause lists for particular causes, keyed like {@link Deaths#causes()}
   */
  public record PlayerDeaths(List<String> any, Map<String, List<String>> byCause) {

    public PlayerDeaths {
      any = List.copyOf(any);
      byCause = Map.copyOf(byCause);
    }

    DeathCatalog.Players toDomain() {
      return toDomain(any, byCause);
    }

    private static DeathCatalog.Players toDomain(
        List<String> any, Map<String, List<String>> byCause) {
      var pools = new EnumMap<DeathCause, TemplatePool>(DeathCause.class);
      byCause.forEach((key, lines) -> pools.put(cause(key), TemplatePool.parse(lines)));
      return new DeathCatalog.Players(TemplatePool.parse(any), pools);
    }
  }

  /**
   * One server-list message.
   *
   * @param top the first line
   * @param bottom the second line
   */
  public record Motd(String top, String bottom) {

    public Motd {
      requireText(top, "motd top");
      requireText(bottom, "motd bottom");
    }
  }

  /**
   * One Pause-menu server link and optional in-game command shortcuts.
   *
   * @param label the display label (MiniMessage)
   * @param url the {@code http} or {@code https} destination URL
   * @param commands primary command followed by aliases (empty if another module owns the command)
   */
  public record ServerLink(String label, String url, List<String> commands) {

    public ServerLink {
      requireText(label, "serverLinks.label");
      requireText(url, "serverLinks.url");
      commands = List.copyOf(commands);
      var parsed = URI.create(url);
      var scheme = parsed.getScheme();
      if (scheme == null
          || (!"http".equals(scheme.toLowerCase(Locale.ROOT))
              && !"https".equals(scheme.toLowerCase(Locale.ROOT)))
          || parsed.getHost() == null
          || parsed.getHost().isBlank()) {
        throw new IllegalArgumentException("serverLinks.url must be an http(s) URL: " + url);
      }
      var seen = new HashSet<String>();
      for (var command : commands) {
        if (command.isEmpty()
            || !command.equals(command.toLowerCase(Locale.ROOT))
            || command.startsWith("/")
            || command.contains(":")
            || command.chars().anyMatch(Character::isWhitespace)) {
          throw new IllegalArgumentException(
              "serverLinks.commands must be bare lowercase labels: '" + command + "'");
        }
        if (!seen.add(command)) {
          throw new IllegalArgumentException(
              "serverLinks.commands lists a command twice: " + command);
        }
      }
    }

    /** The validated destination URI. */
    public URI uri() {
      return URI.create(url);
    }
  }

  /**
   * Periodic announcements.
   *
   * @param tips gameplay tips; at least one
   * @param ads advertisements; may be empty, which turns the ad announcer off
   */
  public record Announcements(Announcer tips, Announcer ads) {

    public Announcements {
      if (tips.messages().isEmpty()) {
        throw new IllegalArgumentException("announcements.tips must list at least one tip");
      }
    }
  }

  /**
   * One announcer.
   *
   * @param interval how often to announce, as an ISO-8601 duration such as {@code PT10M}
   * @param messages the messages, announced in shuffled rounds
   */
  public record Announcer(Duration interval, List<String> messages) {

    public Announcer {
      messages = List.copyOf(messages);
      if (interval.compareTo(Duration.ofSeconds(1)) < 0) {
        throw new IllegalArgumentException("interval must be at least one second: " + interval);
      }
      messages.forEach(message -> requireText(message, "announcement"));
    }
  }

  /**
   * The tab list.
   *
   * @param header shown above the player list
   * @param footer shown below it
   */
  public record Tab(String header, String footer) {

    public Tab {
      requireText(header, "tab.header");
      requireText(footer, "tab.footer");
    }
  }

  /**
   * One custom branded reply for commands that would otherwise expose server internals.
   *
   * @param labels bare lowercase command labels (also matched when namespaced)
   * @param lines MiniMessage lines sent in reply
   */
  public record CustomReply(List<String> labels, List<String> lines) {

    public CustomReply {
      labels = List.copyOf(labels);
      lines = List.copyOf(lines);
      if (labels.isEmpty()) {
        throw new IllegalArgumentException("commands.customReplies.labels must not be empty");
      }
      if (lines.isEmpty()) {
        throw new IllegalArgumentException("commands.customReplies.lines must not be empty");
      }
      lines.forEach(line -> requireText(line, "commands.customReplies.lines"));
    }
  }

  /**
   * Commands hidden from players or answered with branded custom replies.
   *
   * @param blocked labels, such as {@code plugins}; namespaced forms are blocked too
   * @param blockedNamespaced labels blocked only when invoked with a namespace (e.g. {@code
   *     bukkit:?})
   * @param customReplies branded replies returned to non-staff instead of Paper/Bukkit internals
   * @param staffBypassPermission the permission that lifts the block and custom replies
   * @param blockedMessage the reply to a blocked command
   */
  public record Commands(
      List<String> blocked,
      List<String> blockedNamespaced,
      List<CustomReply> customReplies,
      String staffBypassPermission,
      String blockedMessage) {

    public Commands {
      blocked = List.copyOf(blocked);
      blockedNamespaced = List.copyOf(blockedNamespaced);
      customReplies = List.copyOf(customReplies);
      if (new HashSet<>(blocked).size() != blocked.size()) {
        throw new IllegalArgumentException("commands.blocked lists a command twice: " + blocked);
      }
      if (new HashSet<>(blockedNamespaced).size() != blockedNamespaced.size()) {
        throw new IllegalArgumentException(
            "commands.blockedNamespaced lists a command twice: " + blockedNamespaced);
      }
      var replyLabels = new HashMap<String, String>();
      for (int index = 0; index < customReplies.size(); index++) {
        var key = "reply-" + index;
        for (var label : customReplies.get(index).labels()) {
          if (replyLabels.put(label, key) != null) {
            throw new IllegalArgumentException(
                "commands.customReplies lists a command twice: " + label);
          }
        }
      }
      new CommandBlocklist(new HashSet<>(blocked), new HashSet<>(blockedNamespaced), replyLabels)
          .labels();
      requireText(blockedMessage, "commands.blockedMessage");
      if (staffBypassPermission.isBlank() || staffBypassPermission.contains(" ")) {
        throw new IllegalArgumentException(
            "commands.staffBypassPermission must be a permission node: " + staffBypassPermission);
      }
    }

    /** The validated blocklist including namespaced-only blocks and custom-reply keys. */
    public CommandBlocklist blocklist() {
      var replyLabels = new HashMap<String, String>();
      for (int index = 0; index < customReplies.size(); index++) {
        var key = "reply-" + index;
        for (var label : customReplies.get(index).labels()) {
          replyLabels.put(label, key);
        }
      }
      return new CommandBlocklist(
          new HashSet<>(blocked), new HashSet<>(blockedNamespaced), replyLabels);
    }

    /** Raw MiniMessage lines keyed by the same reply keys returned by {@link #blocklist()}. */
    public Map<String, List<String>> customReplyLines() {
      var byKey = new HashMap<String, List<String>>();
      for (int index = 0; index < customReplies.size(); index++) {
        byKey.put("reply-" + index, customReplies.get(index).lines());
      }
      return Map.copyOf(byKey);
    }
  }

  private static DeathCause cause(String key) {
    return DeathCause.fromKey(key)
        .orElseThrow(() -> new IllegalArgumentException("unknown death cause: " + key));
  }

  private static void requireText(String text, String where) {
    if (text.isBlank()) {
      throw new IllegalArgumentException(where + " must not be blank");
    }
  }
}
