package com.shepherdjerred.thestorm.discord.app;

import com.shepherdjerred.thestorm.chat.app.ChatAuthor;
import com.shepherdjerred.thestorm.chat.app.ChatChannel;
import com.shepherdjerred.thestorm.chat.app.ChatLine;
import com.shepherdjerred.thestorm.chat.app.GlobalChat;
import com.shepherdjerred.thestorm.core.moderation.StaffWarningAlerts;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.discord.domain.Advancements;
import com.shepherdjerred.thestorm.discord.domain.DiscordText;
import com.shepherdjerred.thestorm.discord.domain.InboundFilter;
import com.shepherdjerred.thestorm.discord.domain.InboundMessage;
import com.shepherdjerred.thestorm.discord.domain.MatchLength;
import com.shepherdjerred.thestorm.discord.domain.PlayerList;
import com.shepherdjerred.thestorm.discord.domain.PresenceLine;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.Consumer;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * The bridge's use cases. Game events become Discord posts; Discord messages become Global chat.
 * Methods called from JDA's threads never touch the game directly: they hop to the main thread
 * through the {@link Scheduler}.
 */
public final class DiscordRelay {

  /** Longest triage evidence a ticket DM carries, so the report text and hint still fit. */
  static final int MAX_TICKET_EVIDENCE = 800;

  private final DiscordConfig config;
  private final DiscordGateway gateway;
  private final Game game;
  private final LinkedAccounts accounts;
  private final Map<String, Instant> lastPing = new ConcurrentHashMap<>();
  private final Set<String> postedTownMilestones = ConcurrentHashMap.newKeySet();
  private final List<Supplier<List<SeasonalEvent>>> seasonalEvents = new CopyOnWriteArrayList<>();
  private final Map<String, DiscordCommand> commands = new ConcurrentHashMap<>();
  private final Map<String, Instant> lastUse = new ConcurrentHashMap<>();
  private final Map<String, UUID> pendingContent = new ConcurrentHashMap<>();
  private final Map<String, String> activities = new java.util.HashMap<>();
  private volatile Runnable commandsChanged = () -> {};
  private boolean presencePending;
  private @Nullable String lastPresence;
  private @Nullable Instant lastPresenceAt;
  private volatile boolean stopping;
  private com.shepherdjerred.thestorm.core.safety.@Nullable ContentSafety safety;

  public void contentSafety(com.shepherdjerred.thestorm.core.safety.ContentSafety value) {
    safety = value;
    value.retractions(this::retractChatLine);
  }

  public DiscordRelay(
      DiscordConfig config, DiscordGateway gateway, Game game, LinkedAccounts accounts) {
    this.config = config;
    this.gateway = gateway;
    this.game = game;
    this.accounts = accounts;
  }

  /**
   * Posts a relayed chat line to Discord, unless it came from outside the game (such as Discord).
   */
  public void onChatLine(ChatLine line) {
    switch (line.author()) {
      case ChatAuthor.InGame(var _, var name) -> {
        var rendered = DiscordText.truncate(renderChatLine(line, name), DiscordText.DISCORD_LIMIT);
        if (line.submissionId().isPresent()) {
          gateway.postTracked(line.submissionId().orElseThrow(), rendered);
        } else {
          gateway.post(rendered);
        }
      }
      case ChatAuthor.External _ -> {
        // Relayed lines are already visible where they came from.
      }
    }
  }

  private String renderChatLine(ChatLine line, String name) {
    var player = DiscordText.forDiscord(name);
    var message = DiscordText.forDiscord(line.text());
    if (line.channel() == ChatChannel.GLOBAL) {
      return config.messages().chatTemplate().render(Map.of("player", player, "message", message));
    }
    return config
        .messages()
        .channelChatTemplate()
        .render(
            Map.of(
                "channel",
                DiscordText.forDiscord(line.channel().displayName()),
                "player",
                player,
                "message",
                message));
  }

  /** Retracts a relayed Global chat message from Discord if tracked or still in flight. */
  public void retractChatLine(UUID submissionId) {
    gateway.retract(submissionId);
  }

  /**
   * Stops relaying Discord into the game. Called first on disable, so a message JDA delivers while
   * the module shuts down never reaches chat or the scheduler of a disabled plugin.
   */
  public void stopRelaying() {
    stopping = true;
  }

  /** Whether the bridge is shutting down and should refuse new query work. */
  public boolean isStopping() {
    return stopping;
  }

  /** Relays a Discord message into Global chat. Called on a JDA thread; dropped once stopping. */
  public void onDiscordMessage(InboundMessage message) {
    if (stopping) {
      return;
    }
    var screening = safety;
    if (screening != null && !message.automated()) {
      var id =
          UUID.nameUUIDFromBytes(
              ("discord-message:"
                      + message.channelId()
                      + ":"
                      + message.messageId()
                      + ":"
                      + message.revision())
                  .getBytes(java.nio.charset.StandardCharsets.UTF_8));
      var actor =
          UUID.nameUUIDFromBytes(
              ("discord-user:" + message.authorId())
                  .getBytes(java.nio.charset.StandardCharsets.UTF_8));
      pendingContent.put(discordKey(message), id);
      var submission =
          new com.shepherdjerred.thestorm.core.safety.ContentSubmission(
              id,
              actor,
              message.author(),
              "discord",
              "global",
              message.content(),
              message.attachmentNames().toString(),
              "discord:" + message.channelId() + ":" + message.messageId());
      var _ =
          screening
              .check(submission)
              .whenComplete((review, failure) -> {
                if (failure != null || !review.allowed()) {
                  pendingContent.remove(discordKey(message), id);
                  finishEvidence(
                      screening,
                      id,
                      failure != null ? "discord-unavailable" : "discord-" + review.decision());
                  return;
                }
                relayApproved(message, screening, id);
              });
      return;
    }
    relayApproved(message, screening, new UUID(0, 0));
  }

  private void relayApproved(
      InboundMessage message,
      com.shepherdjerred.thestorm.core.safety.@Nullable ContentSafety screening,
      UUID id) {
    switch (InboundFilter.accept(message, config.maxInboundLength())) {
      case Result.Ok<InboundFilter.Relayed, InboundFilter.Skip>(var relayed) ->
          game.scheduler().runOnMainThread(() -> deliverRevision(message, screening, id, relayed));
      case Result.Err<InboundFilter.Relayed, InboundFilter.Skip> _ -> {
        pendingContent.remove(discordKey(message), id);
        if (screening != null && !message.automated())
          finishEvidence(screening, id, "discord-filtered");
        // Bots (including this bridge), empty and nameless messages stay in Discord.
      }
    }
  }

  private void deliverRevision(
      InboundMessage message,
      com.shepherdjerred.thestorm.core.safety.@Nullable ContentSafety screening,
      UUID id,
      InboundFilter.Relayed relayed) {
    if (screening != null && !pendingContent.remove(discordKey(message), id)) {
      finishEvidence(screening, id, "discord-stale-revision");
      return;
    }
    if (!stopping) {
      game.chat().broadcastExternal(config.source(), relayed.author(), relayed.text());
      if (screening != null) finishEvidence(screening, id, "discord-delivered");
    } else if (screening != null) finishEvidence(screening, id, "discord-stopped");
  }

  private static String discordKey(InboundMessage message) {
    return message.channelId() + ":" + message.messageId();
  }

  /**
   * Deletions invalidate an outstanding revision; already delivered chat is historical evidence.
   */
  public void onDiscordDelete(String channel, String message) {
    var screening = safety;
    pendingContent.remove(channel + ":" + message);
    if (screening == null || stopping) return;
    var id =
        UUID.nameUUIDFromBytes(
            ("discord-delete:" + channel + ":" + message)
                .getBytes(java.nio.charset.StandardCharsets.UTF_8));
    var submission =
        new com.shepherdjerred.thestorm.core.safety.ContentSubmission(
            id,
            new UUID(0, 0),
            "Discord",
            "discord-delete",
            "staff",
            "Message deleted",
            "",
            "discord:" + channel + ":" + message);
    var _ =
        screening
            .observe(submission, "discord-deleted")
            .exceptionally(failure -> {
              System.getLogger(DiscordRelay.class.getName())
                  .log(System.Logger.Level.ERROR, "Discord deletion evidence failed", failure);
              return null;
            });
  }

  private void finishEvidence(
      com.shepherdjerred.thestorm.core.safety.ContentSafety screening, UUID id, String outcome) {
    var _ =
        screening
            .finish(id, outcome)
            .exceptionally(failure -> {
              System.getLogger(DiscordRelay.class.getName())
                  .log(System.Logger.Level.ERROR, "Discord evidence write failed", failure);
              return null;
            });
  }

  /** Posts that {@code player} joined. Main thread. */
  public void onJoin(String player) {
    post(config.messages().joinTemplate().render(Map.of("player", DiscordText.forDiscord(player))));
    refreshPresence();
  }

  /** Posts that {@code player} joined for the first time. Main thread. */
  public void onFirstJoin(String player) {
    post(
        config
            .messages()
            .firstJoinTemplate()
            .render(Map.of("player", DiscordText.forDiscord(player))));
    refreshPresence();
  }

  /** Posts that {@code player} left. Main thread. */
  public void onLeave(String player) {
    post(
        config.messages().leaveTemplate().render(Map.of("player", DiscordText.forDiscord(player))));
    refreshPresence();
  }

  /** Posts a death, given the game's final plain death message. */
  public void onDeath(String deathMessage, UUID player, String name) {
    var text = DiscordText.forDiscord(deathMessage);
    if (!text.isEmpty()) {
      postWithLinks(
          config.messages().deathTemplate().render(Map.of("message", text)),
          PublicLinks.playerOnMap(name),
          PublicLinks.profile(player));
    }
  }

  /**
   * Posts an advancement if it is a real, announced one.
   *
   * @param key the advancement key's path, such as {@code story/mine_stone}
   * @param title the advancement's plain title, or empty when it has no display
   * @param announced whether it has a display and the game announces it in chat
   */
  public void onAdvancement(String player, String key, String title, boolean announced) {
    if (!Advancements.shouldPost(key, !title.isEmpty(), announced)) {
      return;
    }
    post(
        config
            .messages()
            .advancementTemplate()
            .render(
                Map.of(
                    "player",
                    DiscordText.forDiscord(player),
                    "advancement",
                    DiscordText.forDiscord(title))));
  }

  /** Posts that the server woke up, then each seasonal event running now. Called on connect. */
  public void onServerStarted() {
    post(config.messages().start());
    for (var source : seasonalEvents) {
      for (var event : source.get()) {
        post(
            config
                .messages()
                .seasonalActiveTemplate()
                .render(
                    Map.of(
                        "event", DiscordText.forDiscord(event.title()),
                        "until", DiscordText.forDiscord(event.until()))));
      }
    }
  }

  /**
   * Adds the seasonal events running now to every wake post. {@code events} is called on a JDA
   * thread and must be thread-safe. A module that registers after the bot has connected misses the
   * current wake post.
   */
  public void addSeasonalEvents(Supplier<List<SeasonalEvent>> events) {
    seasonalEvents.add(events);
  }

  /** Posts a saved community-goal milestone to the existing game relay. Main thread. */
  public void onSeasonalGoalMilestone(String event, String milestone) {
    post("**" + DiscordText.forDiscord(event) + "** · " + DiscordText.forDiscord(milestone));
  }

  /**
   * Sends {@code text} (Discord markdown, already escaped) to the server owner by direct message
   * with push notifications on. Independent of host presence and its waking hours; mentions stay
   * disabled. Cut to Discord's message limit.
   */
  public void notifyOwner(String text) {
    gateway.dmNotify(
        config.owner().discordUserIdLong(), DiscordText.truncate(text, DiscordText.DISCORD_LIMIT));
  }

  /**
   * Tells the owner that staff warned a player, by notifying direct message. Completes once Discord
   * accepts it, exceptionally when it cannot be sent. A notification only.
   */
  public CompletableFuture<Void> onStaffWarning(StaffWarningAlerts.Alert alert) {
    var text =
        config
            .messages()
            .staffWarningTemplate()
            .render(
                Map.of(
                    "target", DiscordText.forDiscord(alert.target()),
                    "issuer", DiscordText.forDiscord(alert.issuer()),
                    "reason", DiscordText.forDiscord(alert.reason()),
                    "delivery",
                        alert.deliveredNow()
                            ? "shown to them now"
                            : "offline; shown when they next join"));
    return gateway.dmNotifyConfirmed(
        config.owner().discordUserIdLong(), DiscordText.truncate(text, DiscordText.DISCORD_LIMIT));
  }

  /** Tells the owner about a newly filed ticket. */
  public void onTicketOpened(TicketDetails ticket) {
    notifyOwner(config.messages().ticketOpenedTemplate().render(ticketValues(ticket)));
  }

  /** Tells the owner a ticket needs human review. */
  public void onTicketEscalated(TicketDetails ticket) {
    notifyOwner(config.messages().ticketEscalatedTemplate().render(ticketValues(ticket)));
  }

  /** Tells the owner a ticket was reopened. */
  public void onTicketReopened(TicketDetails ticket) {
    notifyOwner(config.messages().ticketReopenedTemplate().render(ticketValues(ticket)));
  }

  /** Tells the owner how the agent triaged a ticket, with its {@code evidence} summary. */
  public void onTicketTriaged(TicketDetails ticket, String evidence) {
    var values = new java.util.HashMap<>(ticketValues(ticket));
    values.put(
        "evidence", DiscordText.forDiscord(DiscordText.truncate(evidence, MAX_TICKET_EVIDENCE)));
    notifyOwner(config.messages().ticketTriagedTemplate().render(values));
  }

  private static Map<String, String> ticketValues(TicketDetails ticket) {
    return Map.of(
        "id", Long.toString(ticket.id()),
        "server", DiscordText.forDiscord(ticket.server()),
        "category", DiscordText.forDiscord(ticket.category()),
        "priority", DiscordText.forDiscord(ticket.priority()),
        "reporter", DiscordText.forDiscord(ticket.reporter()),
        "location", ticket.location().map(DiscordRelay::place).orElse("no location"),
        "text", DiscordText.forDiscord(ticket.text()));
  }

  private static String place(TicketDetails.Location location) {
    return DiscordText.forDiscord(location.world())
        + " "
        + location.x()
        + ", "
        + location.y()
        + ", "
        + location.z();
  }

  /** Posts that {@code player} opened an empty Search and Destroy lobby. Main thread. */
  public void onRwfLobbyOpened(String player) {
    announceLobby(
        "rwf",
        config
            .messages()
            .rwfLobbyOpenedTemplate()
            .render(Map.of("player", DiscordText.forDiscord(player))));
  }

  /** Posts that {@code player} opened an empty lobby in {@code arena}. Main thread. */
  public void onArenaLobbyOpened(String arena, String player) {
    announceLobby(
        "arena:" + arena,
        config
            .messages()
            .arenaLobbyOpenedTemplate()
            .render(
                Map.of(
                    "arena",
                    DiscordText.forDiscord(arena),
                    "player",
                    DiscordText.forDiscord(player))));
  }

  /** Posts that a rewarding boss wave began in {@code arena}. */
  public void onArenaBossWave(String arena, int wave, String boss) {
    post(
        config
            .messages()
            .arenaBossWaveTemplate()
            .render(
                Map.of(
                    "arena", DiscordText.forDiscord(arena),
                    "wave", Integer.toString(wave),
                    "boss", DiscordText.forDiscord(boss))));
  }

  /** Posts a finished arena run, as a record when it beat the arena's best. */
  public void onArenaRunEnded(ArenaRunResult run) {
    var template =
        run.arenaRecord()
            ? config.messages().arenaRecordTemplate()
            : config.messages().arenaRunEndedTemplate();
    var players =
        run.players().stream()
            .sorted(
                java.util.Comparator.comparingInt(ArenaRunResult.Player::wave)
                    .reversed()
                    .thenComparing(ArenaRunResult.Player::name, String.CASE_INSENSITIVE_ORDER))
            .map(player -> DiscordText.forDiscord(player.name()) + " (" + player.wave() + ")")
            .toList();
    var text =
        template.render(
            Map.of(
                "arena", DiscordText.forDiscord(run.arena()),
                "tier", DiscordText.forDiscord(run.tier()),
                "wave", Integer.toString(run.furthest()),
                "players", String.join(", ", players)));
    postWithLinks(text, PublicLinks.MAP, PublicLinks.STATS);
    directMessage(run.players().stream().map(ArenaRunResult.Player::id).toList(), text);
  }

  /** Posts a newly founded town. Main thread. */
  public void onTownFounded(String town, UUID founder, String founderName, String map) {
    postWithLinks(
        config
            .messages()
            .townFoundedTemplate()
            .render(
                Map.of(
                    "town", DiscordText.forDiscord(town),
                    "player", DiscordText.forDiscord(founderName))),
        map,
        PublicLinks.profile(founder));
  }

  /**
   * Posts a town reaching a claim milestone, once per town and milestone while the server is up.
   * Main thread.
   */
  public void onTownGrew(UUID townId, String town, int claims, String map) {
    if (!config.milestones().townClaims().contains(claims)
        || !postedTownMilestones.add(townId + ":" + claims)) {
      return;
    }
    postWithLinks(
        config
            .messages()
            .townGrewTemplate()
            .render(
                Map.of("town", DiscordText.forDiscord(town), "claims", Integer.toString(claims))),
        map,
        PublicLinks.STATS);
  }

  /** Posts a completed story or questline quest. */
  public void onQuestMilestone(UUID player, String name, String quest) {
    postWithLinks(
        config
            .messages()
            .questMilestoneTemplate()
            .render(
                Map.of(
                    "player", DiscordText.forDiscord(name),
                    "quest", DiscordText.forDiscord(quest))),
        PublicLinks.playerOnMap(name),
        PublicLinks.profile(player));
  }

  /** Posts a skill level up that crossed a configured milestone; other level ups are dropped. */
  public void onSkillLevelUp(String player, String skill, int from, int to) {
    var milestone = config.milestones().skillMilestone(from, to);
    if (milestone == 0) {
      return;
    }
    post(
        config
            .messages()
            .skillMilestoneTemplate()
            .render(
                Map.of(
                    "player", DiscordText.forDiscord(player),
                    "skill", DiscordText.forDiscord(skill),
                    "level", Integer.toString(milestone))));
  }

  /**
   * Posts a lobby announcement, pinging the configured roles unless {@code game} pinged within the
   * cooldown.
   */
  private void announceLobby(String game, String text) {
    var ping = config.lobbyPing();
    if (ping.roles().isEmpty()) {
      post(text);
      return;
    }
    var now = this.game.time().instant();
    var last = lastPing.get(game);
    if (last != null && now.isBefore(last.plus(ping.cooldown()))) {
      post(text);
      return;
    }
    lastPing.put(game, now);
    var mentions = String.join(" ", ping.roles().stream().map(role -> "<@&" + role + ">").toList());
    gateway.ping(
        DiscordText.truncate(mentions + " " + text, DiscordText.DISCORD_LIMIT), ping.roles());
  }

  private static final Pattern DEATH_TOKEN = Pattern.compile("%Killed%|%Killer%");

  /** Posts that a Search and Destroy match with humans began on {@code map}. */
  public void onRwfMatchStarted(String map, List<String> players) {
    post(
        config
            .messages()
            .rwfStartedTemplate()
            .render(Map.of("map", DiscordText.forDiscord(map), "players", names(players))));
  }

  /** Posts a human-involved Search and Destroy kill or death. */
  public void onRwfDeath(SndDeathEvent death) {
    post(config.messages().rwfDeathTemplate().render(Map.of("message", formatRwfDeath(death))));
  }

  /** Posts a human Search and Destroy killstreak of 3+. */
  public void onRwfKillstreak(String player, int kills, Optional<String> reward) {
    var escapedPlayer = DiscordText.forDiscord(player);
    var count = Integer.toString(kills);
    var rendered =
        reward
            .map(title ->
                config
                    .messages()
                    .rwfKillstreakRewardTemplate()
                    .render(
                        Map.of(
                            "player",
                            escapedPlayer,
                            "kills",
                            count,
                            "reward",
                            DiscordText.forDiscord(title))))
            .orElseGet(() ->
                config
                    .messages()
                    .rwfKillstreakTemplate()
                    .render(Map.of("player", escapedPlayer, "kills", count)));
    post(rendered);
  }

  /** Posts that one or more humans armed a Search and Destroy bomb or nuke. */
  public void onRwfBombArmed(List<String> players, String target) {
    post(
        config
            .messages()
            .rwfBombArmedTemplate()
            .render(Map.of("players", names(players), "target", DiscordText.forDiscord(target))));
  }

  /** Posts that one or more humans defused a Search and Destroy bomb or nuke. */
  public void onRwfBombDefused(List<String> players, String target) {
    post(
        config
            .messages()
            .rwfBombDefusedTemplate()
            .render(Map.of("players", names(players), "target", DiscordText.forDiscord(target))));
  }

  /** Posts that a human-involved Search and Destroy bomb or nuke exploded. */
  public void onRwfBombExploded(String team, boolean nuke) {
    post(
        config
            .messages()
            .rwfBombExplodedTemplate()
            .render(Map.of("team", DiscordText.forDiscord(team), "bomb", nuke ? "nuke" : "bomb")));
  }

  /** Posts that a human is the last combatant standing for their team. */
  public void onRwfLastManStanding(String player, String team) {
    post(
        config
            .messages()
            .rwfLastManStandingTemplate()
            .render(
                Map.of(
                    "player", DiscordText.forDiscord(player),
                    "team", DiscordText.forDiscord(team))));
  }

  private static String formatRwfDeath(SndDeathEvent death) {
    var out = new StringBuilder();
    var matcher = DEATH_TOKEN.matcher(death.template());
    var cursor = 0;
    var killerMentioned = false;
    while (matcher.find()) {
      appendEscapedSegment(out, death.template().substring(cursor, matcher.start()));
      if ("%Killed%".equals(matcher.group())) {
        out.append("**").append(DiscordText.forDiscord(death.victim())).append("**");
      } else {
        killerMentioned = true;
        out.append("**").append(DiscordText.forDiscord(death.killer().orElse("?"))).append("**");
      }
      cursor = matcher.end();
    }
    appendEscapedSegment(out, death.template().substring(cursor));
    if (death.killer().isPresent() && !killerMentioned) {
      out.append(" (by **")
          .append(DiscordText.forDiscord(death.killer().orElseThrow()))
          .append("**)");
    }
    return out.toString();
  }

  private static void appendEscapedSegment(StringBuilder out, String segment) {
    if (segment.isEmpty()) {
      return;
    }
    var leadingSpace = Character.isWhitespace(segment.charAt(0));
    var trailingSpace = Character.isWhitespace(segment.charAt(segment.length() - 1));
    var escaped = DiscordText.forDiscord(segment);
    if (escaped.isEmpty()) {
      out.append(' ');
      return;
    }
    if (leadingSpace) {
      out.append(' ');
    }
    out.append(escaped);
    if (trailingSpace) {
      out.append(' ');
    }
  }

  /** Posts a Search and Destroy result. */
  public void onRwfMatchEnded(SndMatchResult result) {
    var map = DiscordText.forDiscord(result.map());
    var length = MatchLength.format(result.length());
    var text =
        result
            .winningTeam()
            .map(team ->
                config
                    .messages()
                    .rwfWonTemplate()
                    .render(
                        Map.of(
                            "map",
                            map,
                            "team",
                            DiscordText.forDiscord(team),
                            "winners",
                            names(result.winners()),
                            "duration",
                            length)))
            .orElseGet(() ->
                config
                    .messages()
                    .rwfDrawTemplate()
                    .render(
                        Map.of(
                            "map", map, "players", names(result.players()), "duration", length)));
    postWithLinks(text, PublicLinks.MAP, PublicLinks.STATS);
    directMessage(result.humans(), text);
  }

  /** Sends {@code text} to each of {@code players} who asked for their results by DM. */
  private void directMessage(List<UUID> players, String text) {
    players.forEach(player -> notifyPlayer(player, DmCategory.MATCH_RESULTS, text));
  }

  /** Sends the player's own notification if they enabled this category. */
  public void notifyPlayer(UUID player, DmCategory category, String text) {
    var truncated = DiscordText.truncate(text, DiscordText.DISCORD_LIMIT);
    accounts.dmTarget(player, category).ifPresent(user -> gateway.dm(user, truncated));
  }

  private static String names(List<String> players) {
    return String.join(
        ", ",
        players.stream()
            .sorted(String.CASE_INSENSITIVE_ORDER)
            .map(DiscordText::forDiscord)
            .toList());
  }

  /** Built-in commands; a module may not add one with these names. */
  private static final Set<String> BUILT_IN =
      Set.of("list", "status", "baltop", "towns", "link", "unlink");

  /** The shortest gap between two presence updates, well inside Discord's rate limit. */
  static final Duration PRESENCE_INTERVAL = Duration.ofSeconds(20);

  /** Escapes player or game text for a {@link DiscordCommand} reply. */
  public static String escape(String gameText) {
    return DiscordText.forDiscord(gameText);
  }

  /**
   * Adds a module's read-only slash command. If the bot is already connected, the guild's commands
   * are registered again.
   */
  public void addCommand(DiscordCommand command) {
    if (BUILT_IN.contains(command.name())
        || commands.putIfAbsent(command.name(), command) != null) {
      throw new IllegalArgumentException("a slash command is already named " + command.name());
    }
    commandsChanged.run();
  }

  /** Every module command, by name. */
  public List<DiscordCommand> commands() {
    return commands.values().stream()
        .sorted(java.util.Comparator.comparing(DiscordCommand::name))
        .toList();
  }

  /** The module command named {@code name}, if any. */
  public java.util.Optional<DiscordCommand> command(String name) {
    return java.util.Optional.ofNullable(commands.get(name));
  }

  /**
   * Answers a module command for {@code discordUser}, unless they used it within its cooldown.
   * Called on a JDA thread.
   */
  public void answer(
      DiscordCommand command,
      Map<String, String> options,
      long discordUser,
      Consumer<String> reply) {
    if (!command.cooldown().isZero()) {
      var now = game.time().instant();
      var key = command.name() + ":" + discordUser;
      var last = lastUse.get(key);
      if (last != null && now.isBefore(last.plus(command.cooldown()))) {
        reply.accept(
            "Wait "
                + MatchLength.format(Duration.between(now, last.plus(command.cooldown())))
                + " before using /"
                + command.name()
                + " again.");
        return;
      }
      lastUse.put(key, now);
    }
    var request = new DiscordCommand.Request(options, discordUser, accounts.playerOf(discordUser));
    var screening = safety;
    if (screening == null) {
      command.handler().answer(request, reply);
      return;
    }
    var actor =
        request
            .player()
            .orElseGet(() ->
                UUID.nameUUIDFromBytes(
                    ("discord-user:" + discordUser)
                        .getBytes(java.nio.charset.StandardCharsets.UTF_8)));
    var id =
        UUID.nameUUIDFromBytes(
            ("discord-command:"
                    + discordUser
                    + ":"
                    + game.time().instant()
                    + ":"
                    + command.name()
                    + ":"
                    + new java.util.TreeMap<>(options))
                .getBytes(java.nio.charset.StandardCharsets.UTF_8));
    var submission =
        new com.shepherdjerred.thestorm.core.safety.ContentSubmission(
            id,
            actor,
            "Discord:" + discordUser,
            command.name().equals("ticket") ? "ticket" : "command",
            "staff",
            new java.util.TreeMap<>(options).toString(),
            "",
            "discord-command:" + command.name());
    var _ =
        screening
            .check(submission)
            .whenComplete((review, failure) -> {
              if (failure != null || !review.allowed()) {
                reply.accept("This was not submitted. Reference " + id);
                if (failure == null)
                  finishEvidence(screening, id, "discord-command-" + review.decision());
                return;
              }
              command
                  .handler()
                  .answer(
                      request,
                      text -> {
                        finishEvidence(screening, id, "discord-command-completed");
                        reply.accept(text);
                      });
            });
  }

  /** Called by the bridge once connected, to register commands added later. */
  public void onCommandsChanged(Runnable listener) {
    commandsChanged = listener;
  }

  /**
   * Sets what {@code game} is doing for the bot's status, such as {@code S&D: 6 playing}; empty
   * when it is idle. Main thread.
   */
  public void onActivity(String game, java.util.Optional<String> summary) {
    var changed =
        summary.isPresent()
            ? !summary.orElseThrow().equals(activities.put(game, summary.orElseThrow()))
            : activities.remove(game) != null;
    if (changed) {
      refreshPresence();
    }
  }

  /**
   * Updates the bot's status soon, at most once per {@link #PRESENCE_INTERVAL}. Main thread; the
   * update itself runs on a later tick, after joins and quits have settled.
   */
  public void refreshPresence() {
    if (presencePending || stopping) {
      return;
    }
    presencePending = true;
    var now = game.time().instant();
    var wait =
        lastPresenceAt == null
            ? Duration.ZERO
            : Duration.between(now, lastPresenceAt.plus(PRESENCE_INTERVAL));
    game.scheduler()
        .runOnMainThreadLater(wait.isNegative() ? Duration.ZERO : wait, this::flushPresence);
  }

  private void flushPresence() {
    presencePending = false;
    if (stopping) {
      return;
    }
    var text = presenceText();
    if (!text.equals(lastPresence)) {
      lastPresence = text;
      lastPresenceAt = game.time().instant();
      gateway.presence(text);
    }
  }

  private String presenceText() {
    return PresenceLine.format(
        game.players().names().size(),
        List.copyOf(new java.util.TreeMap<>(activities).values()),
        config.status());
  }

  /**
   * Answers {@code /status}: who is online and what is running, read on the main thread. Called on
   * a JDA thread.
   */
  public void status(Consumer<String> reply) {
    if (stopping) {
      reply.accept(config.messages().stop());
      return;
    }
    game.scheduler()
        .runOnMainThread(() -> {
          var lines = new java.util.ArrayList<String>();
          lines.add(
              PlayerList.format(
                  game.players().names(),
                  config.messages().listTemplate(),
                  config.messages().listEmptyTemplate()));
          new java.util.TreeMap<>(activities)
              .values()
              .forEach(activity -> lines.add("• " + DiscordText.forDiscord(activity)));
          reply.accept(DiscordText.truncate(String.join("\n", lines), DiscordText.DISCORD_LIMIT));
        });
  }

  /** The message to post as the server goes to sleep. */
  public String stopMessage() {
    return config.messages().stop();
  }

  /** The bot's custom status. */
  public String status() {
    return config.status();
  }

  /**
   * Answers {@code /list}: reads the online players on the main thread, then hands the reply to
   * {@code reply} there. Called on a JDA thread; {@code reply} must be safe to call from the main
   * thread (JDA's request queue is).
   */
  public void listPlayers(Consumer<String> reply) {
    if (stopping) {
      reply.accept(config.messages().stop());
      return;
    }
    game.scheduler()
        .runOnMainThread(() ->
            reply.accept(
                PlayerList.format(
                    game.players().names(),
                    config.messages().listTemplate(),
                    config.messages().listEmptyTemplate())));
  }

  private void post(String text) {
    gateway.post(DiscordText.truncate(text, DiscordText.DISCORD_LIMIT));
  }

  private void postWithLinks(String text, String map, String stats) {
    var links = "\n[LiveMap](" + map + ") · [Stats](" + stats + ")";
    gateway.post(DiscordText.truncate(text, DiscordText.DISCORD_LIMIT - links.length()) + links);
  }

  /**
   * The game side of the bridge.
   *
   * @param chat Global chat
   * @param scheduler the main-thread scheduler
   * @param players who is online
   * @param time the clock lobby pings cool down by
   */
  public record Game(
      GlobalChat chat, Scheduler scheduler, OnlinePlayers players, InstantSource time) {}
}
