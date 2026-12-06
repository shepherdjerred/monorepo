package com.shepherdjerred.thestorm.discord.app;

import com.shepherdjerred.thestorm.chat.app.ChatAuthor;
import com.shepherdjerred.thestorm.chat.app.ChatChannel;
import com.shepherdjerred.thestorm.chat.app.ChatLine;
import com.shepherdjerred.thestorm.chat.app.GlobalChat;
import com.shepherdjerred.thestorm.core.players.HostPresence;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.discord.domain.DiscordText;
import com.shepherdjerred.thestorm.discord.domain.HostSchedule;
import com.shepherdjerred.thestorm.discord.domain.HostWatchPolicy;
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
import java.util.concurrent.atomic.AtomicReference;
import java.util.random.RandomGenerator;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;

/**
 * Orchestrates waking-hours virtual host presence, LLM-generated first-session Global welcomes,
 * Global/DM forwarding to the host's Discord DMs, and DM-to-Global replies rendered as the host.
 */
public final class HostPresenceService {

  private static final Duration SCHEDULE_CHECK_INTERVAL = Duration.ofSeconds(60);
  private static final Duration QUIT_RESYNC_DELAY = Duration.ofMillis(50);
  private static final int RECENT_WELCOME_LIMIT = 5;
  private static final String DELIVERED_EMOJI = "\u2705";

  /** Game server boundary kept free of Bukkit types for unit testing. */
  public interface Game {
    boolean isPlayerOnline(UUID playerId);

    List<String> visibleHumanNames();

    Scheduler scheduler();

    InstantSource time();

    RandomGenerator random();

    CompletableFuture<Boolean> flagEnabled(UUID actor);
  }

  /** External ports wired into {@link HostPresenceService}. */
  public record Ports(
      HostPresence hostPresence,
      HostWelcomeStore store,
      WelcomeClient welcomeClient,
      DiscordGateway gateway,
      GlobalChat chat,
      Logger logger) {}

  private record JoinContext(
      UUID playerId,
      String playerName,
      boolean hasPlayedBefore,
      long playtimeMinutes,
      Instant at) {}

  private final HostPresenceConfig config;
  private final HostSchedule schedule;
  private final HostPresence hostPresence;
  private final HostWelcomeStore store;
  private final WelcomeClient welcomeClient;
  private final DiscordGateway gateway;
  private final GlobalChat chat;
  private final Game game;
  private final Logger logger;

  private final AtomicReference<HostSchedule.Mode> override =
      new AtomicReference<>(HostSchedule.Mode.AUTO);
  private final AtomicReference<Optional<HostPresence.SkinTexture>> skin =
      new AtomicReference<>(Optional.empty());
  private final Map<UUID, Instant> activeWatches = new ConcurrentHashMap<>();
  private final Map<UUID, String> watchedNames = new ConcurrentHashMap<>();
  private final Set<UUID> welcomeInFlight = ConcurrentHashMap.newKeySet();
  private final AtomicReference<@Nullable String> lastWatchedLeave = new AtomicReference<>();

  private volatile boolean flagAllows = true;
  private volatile boolean stopping;
  private @Nullable Cancellable scheduleTask;

  public HostPresenceService(HostPresenceConfig config, Ports ports, Game game) {
    this.config = config;
    this.schedule = config.schedule();
    this.hostPresence = ports.hostPresence();
    this.store = ports.store();
    this.welcomeClient = ports.welcomeClient();
    this.gateway = ports.gateway();
    this.chat = ports.chat();
    this.game = game;
    this.logger = ports.logger();
  }

  /** Starts periodic schedule checks and loads currently active first-session watch windows. */
  public void start() {
    if (!config.enabled()) {
      return;
    }
    hostPresence.onPrivateMessage(this::onPrivateMessage);
    var _ =
        store
            .activeWatches(game.time().instant())
            .whenComplete((records, failure) -> {
              if (failure != null) {
                logger.error("Could not load active host watch windows", failure);
                return;
              }
              for (var record : records) {
                activeWatches.put(record.player(), record.watchUntil());
                watchedNames.put(record.player(), record.playerName());
              }
            });
    refreshFlagAndSync();
    scheduleTask =
        game.scheduler()
            .repeatOnMainThread(
                SCHEDULE_CHECK_INTERVAL, SCHEDULE_CHECK_INTERVAL, this::refreshFlagAndSync);
  }

  /** Stops scheduling, clears private-message routing, and deactivates virtual presence. */
  public void stop() {
    stopping = true;
    var task = scheduleTask;
    scheduleTask = null;
    if (task != null) {
      task.cancel();
    }
    hostPresence.onPrivateMessage(null);
    hostPresence.deactivate();
  }

  /** Updates the cached Mojang skin texture for the virtual host tab-list entry. */
  public void updateSkin(HostPresence.SkinTexture texture) {
    skin.set(Optional.of(texture));
    game.scheduler().runOnMainThread(this::syncPresence);
  }

  /**
   * Evaluates the live feature flag asynchronously, then reconciles presence on the main thread.
   */
  public void refreshFlagAndSync() {
    if (stopping || !config.enabled()) {
      return;
    }
    var _ =
        game.flagEnabled(config.hostUuid())
            .whenCompleteAsync(
                (enabled, failure) -> {
                  if (failure != null) {
                    logger.warn("Host presence feature flag evaluation failed", failure);
                  } else {
                    flagAllows = Boolean.TRUE.equals(enabled);
                  }
                  syncPresence();
                },
                game.scheduler().mainThread());
  }

  /** Reconciles {@link HostPresence} against config, feature flag, schedule, and real login. */
  public void syncPresence() {
    if (stopping || !config.enabled()) {
      hostPresence.deactivate();
      return;
    }
    var shouldActivate =
        flagAllows
            && schedule.isActive(game.time().instant(), override.get())
            && !game.isPlayerOnline(config.hostUuid());
    if (shouldActivate) {
      hostPresence.activate(
          new HostPresence.Identity(
              config.hostUuid(),
              config.playerName(),
              skin.get(),
              config.latencyMs(),
              config.includeInServerListPing()));
    } else {
      hostPresence.deactivate();
    }
  }

  /** Handles a human player joining on the main thread. */
  public void onPlayerJoin(
      UUID playerId, String playerName, boolean hasPlayedBefore, long playtimeMinutes) {
    if (stopping || !config.enabled()) {
      return;
    }
    if (playerId.equals(config.hostUuid())) {
      hostPresence.deactivate();
      return;
    }
    var join =
        new JoinContext(
            playerId, playerName, hasPlayedBefore, playtimeMinutes, game.time().instant());
    var _ =
        store
            .find(playerId)
            .whenCompleteAsync(
                (existing, failure) -> {
                  if (failure != null) {
                    logger.error("Could not check host welcome state for {}", playerName, failure);
                    return;
                  }
                  if (stopping || !game.isPlayerOnline(playerId)) {
                    return;
                  }
                  handleLoadedJoin(join, existing);
                },
                game.scheduler().mainThread());
  }

  private void handleLoadedJoin(JoinContext join, Optional<HostWelcomeRecord> existing) {
    var firstSeen = existing.map(HostWelcomeRecord::firstSeen);
    var welcomedAt = existing.flatMap(HostWelcomeRecord::welcomedAt);
    var shouldWelcome =
        HostWatchPolicy.shouldWelcome(
            new HostWatchPolicy.JoinEligibility(
                join.hasPlayedBefore(), firstSeen, welcomedAt, join.playtimeMinutes(), join.at()),
            new HostWatchPolicy.WelcomeRules(
                config.unwelcomedRejoinWindow(), config.unwelcomedMaxPlaytimeMinutes()));
    if (shouldWelcome) {
      var watchUntil = join.at().plus(config.watchWindow());
      var baseFirstSeen = firstSeen.orElseGet(join::at);
      trackWatch(join.playerId(), join.playerName(), watchUntil);
      var _ =
          store
              .save(
                  new HostWelcomeRecord(
                      join.playerId(),
                      join.playerName(),
                      baseFirstSeen,
                      Optional.empty(),
                      Optional.empty(),
                      watchUntil))
              .exceptionally(error -> {
                logger.error("Could not persist first-seen state for {}", join.playerName(), error);
                return null;
              });
      if (hostPresence.isActiveFor(config.hostUuid())) {
        startWelcome(
            join.playerId(),
            join.playerName(),
            baseFirstSeen,
            join.hasPlayedBefore() || existing.isPresent());
      }
      return;
    }
    var existingWatch = existing.map(HostWelcomeRecord::watchUntil);
    if (HostWatchPolicy.isWatched(existingWatch, join.at())) {
      trackWatch(join.playerId(), join.playerName(), existingWatch.orElseThrow());
      if (hostPresence.isActiveFor(config.hostUuid())) {
        gateway.dm(
            config.discordUserIdLong(),
            "_" + DiscordText.forDiscord(join.playerName()) + " rejoined the server_");
      }
    }
  }

  private void startWelcome(UUID playerId, String playerName, Instant firstSeen, boolean isRejoin) {
    if (!welcomeInFlight.add(playerId)) {
      return;
    }
    var delaySeconds = randomWelcomeDelaySeconds();
    var earliestDelivery = game.time().instant().plusSeconds(delaySeconds);
    var otherOnline =
        game.visibleHumanNames().stream()
            .filter(name -> !name.equalsIgnoreCase(playerName))
            .filter(name -> !name.equalsIgnoreCase(config.playerName()))
            .toList();
    var _ =
        store
            .recentWelcomes(RECENT_WELCOME_LIMIT)
            .exceptionally(error -> {
              logger.warn("Could not read recent welcomes; continuing without history", error);
              return List.of();
            })
            .thenCompose(recent ->
                welcomeClient.generate(
                    new WelcomeClient.Request(playerId, playerName, otherOnline, isRejoin, recent)))
            .whenCompleteAsync(
                (response, failure) -> {
                  if (failure != null) {
                    welcomeInFlight.remove(playerId);
                    logger.error("Generating LLM welcome failed for {}", playerName, failure);
                    if (!stopping
                        && game.isPlayerOnline(playerId)
                        && hostPresence.isActiveFor(config.hostUuid())) {
                      gateway.dmNotify(
                          config.discordUserIdLong(),
                          "**"
                              + DiscordText.forDiscord(playerName)
                              + "** just joined The Storm (auto-welcome failed — reply here to"
                              + " welcome them in Global as "
                              + config.playerName()
                              + ").");
                    }
                    return;
                  }
                  var remaining = Duration.between(game.time().instant(), earliestDelivery);
                  if (remaining.isPositive()) {
                    game.scheduler()
                        .runOnMainThreadLater(
                            remaining,
                            () ->
                                deliverWelcome(
                                    playerId, playerName, firstSeen, response.message()));
                  } else {
                    deliverWelcome(playerId, playerName, firstSeen, response.message());
                  }
                },
                game.scheduler().mainThread());
  }

  private void deliverWelcome(
      UUID playerId, String playerName, Instant firstSeen, String rawMessage) {
    welcomeInFlight.remove(playerId);
    if (stopping
        || !game.isPlayerOnline(playerId)
        || !hostPresence.isActiveFor(config.hostUuid())) {
      return;
    }
    var cleaned =
        DiscordText.truncate(DiscordText.clean(rawMessage), DiscordConfig.MAX_GAME_MESSAGE);
    if (cleaned.isEmpty()) {
      logger.error("storm-brain welcome became empty after cleaning for {}", playerName);
      return;
    }
    var now = game.time().instant();
    var watchUntil = now.plus(config.watchWindow());
    chat.broadcastAsPlayer(config.hostUuid(), config.playerName(), cleaned);
    trackWatch(playerId, playerName, watchUntil);
    var _ =
        store
            .save(
                new HostWelcomeRecord(
                    playerId,
                    playerName,
                    firstSeen,
                    Optional.of(now),
                    Optional.of(cleaned),
                    watchUntil))
            .exceptionally(error -> {
              logger.error("Could not persist sent welcome for {}", playerName, error);
              return null;
            });
    gateway.dmNotify(
        config.discordUserIdLong(),
        "**"
            + DiscordText.forDiscord(playerName)
            + "** just joined The Storm! Welcomed in Global as "
            + config.playerName()
            + ":\n> "
            + DiscordText.forDiscord(cleaned)
            + "\n_Reply here to chat in Global (`!away` / `!back` / `!auto` / `!status`)._");
  }

  /** Handles a human player quitting on the main thread. */
  public void onPlayerQuit(UUID playerId, String playerName) {
    if (stopping || !config.enabled()) {
      return;
    }
    if (playerId.equals(config.hostUuid())) {
      game.scheduler().runOnMainThreadLater(QUIT_RESYNC_DELAY, this::syncPresence);
      return;
    }
    var now = game.time().instant();
    if (hostPresence.isActiveFor(config.hostUuid())
        && HostWatchPolicy.isWatched(Optional.ofNullable(activeWatches.get(playerId)), now)) {
      lastWatchedLeave.set(playerName);
      gateway.dm(
          config.discordUserIdLong(),
          "_" + DiscordText.forDiscord(playerName) + " left the server_");
    }
  }

  /**
   * Watches Global chat lines (thread-safe; may run off the main thread) and forwards watched
   * first-session players and host mentions to the host's Discord DM.
   */
  public void onChatLine(ChatLine line) {
    if (stopping
        || !config.enabled()
        || line.channel() != ChatChannel.GLOBAL
        || !hostPresence.isActiveFor(config.hostUuid())) {
      return;
    }
    if (!(line.author() instanceof ChatAuthor.InGame(var playerId, var playerName))) {
      return;
    }
    if (playerId.equals(config.hostUuid())) {
      return;
    }
    var now = game.time().instant();
    var watched = HostWatchPolicy.isWatched(Optional.ofNullable(activeWatches.get(playerId)), now);
    var mentioned = HostWatchPolicy.mentionsHost(line.text(), config.mentionKeywords());
    if (!watched && !mentioned) {
      return;
    }
    extendWatch(playerId, playerName, now, watched);
    gateway.dmNotify(
        config.discordUserIdLong(),
        "**[Global] "
            + DiscordText.forDiscord(playerName)
            + "**: "
            + DiscordText.forDiscord(line.text()));
  }

  /** Handles in-game {@code /msg XiguaJerred} while virtual presence is active. */
  public void onPrivateMessage(HostPresence.PrivateMessage message) {
    if (stopping || !config.enabled() || !hostPresence.isActiveFor(config.hostUuid())) {
      return;
    }
    var now = game.time().instant();
    var watched =
        HostWatchPolicy.isWatched(Optional.ofNullable(activeWatches.get(message.senderId())), now);
    extendWatch(message.senderId(), message.senderName(), now, watched);
    gateway.dmNotify(
        config.discordUserIdLong(),
        "**[DM -> "
            + config.playerName()
            + "] "
            + DiscordText.forDiscord(message.senderName())
            + "**: "
            + DiscordText.forDiscord(message.text()));
  }

  /** Handles a private DM sent to the Discord bot. Only the configured host user is accepted. */
  public void onOwnerDm(long authorId, long channelId, long messageId, String rawContent) {
    if (stopping || !config.enabled() || authorId != config.discordUserIdLong()) {
      return;
    }
    var parsed = HostWatchPolicy.parseDm(rawContent);
    if (parsed.isEmpty()) {
      return;
    }
    switch (parsed.orElseThrow()) {
      case HostWatchPolicy.DmAction.Away _ -> {
        override.set(HostSchedule.Mode.FORCE_OFF);
        game.scheduler().runOnMainThread(this::syncPresence);
        gateway.dm(
            config.discordUserIdLong(),
            "Host presence forced **OFF** (`!back` to force on, `!auto` for "
                + config.startTime()
                + "-"
                + config.endTime()
                + " "
                + config.timezone()
                + ").");
      }
      case HostWatchPolicy.DmAction.Back _ -> {
        override.set(HostSchedule.Mode.FORCE_ON);
        game.scheduler().runOnMainThread(this::syncPresence);
        gateway.dm(
            config.discordUserIdLong(),
            "Host presence forced **ON** (`!auto` to return to schedule, `!away` to hide).");
      }
      case HostWatchPolicy.DmAction.Auto _ -> {
        override.set(HostSchedule.Mode.AUTO);
        game.scheduler()
            .runOnMainThread(() -> {
              syncPresence();
              gateway.dm(
                  config.discordUserIdLong(),
                  "Host presence returned to **AUTO** ("
                      + config.startTime()
                      + "-"
                      + config.endTime()
                      + " "
                      + config.timezone()
                      + "; currently "
                      + (hostPresence.isActiveFor(config.hostUuid()) ? "ON" : "OFF")
                      + ").");
            });
      }
      case HostWatchPolicy.DmAction.Status _ -> game.scheduler().runOnMainThread(this::replyStatus);
      case HostWatchPolicy.DmAction.Say(var text) ->
          game.scheduler().runOnMainThread(() -> deliverOwnerReply(channelId, messageId, text));
    }
  }

  private void replyStatus() {
    var now = game.time().instant();
    var online = game.visibleHumanNames();
    var watched =
        activeWatches.entrySet().stream()
            .filter(entry -> now.isBefore(entry.getValue()))
            .map(entry -> watchedNames.getOrDefault(entry.getKey(), entry.getKey().toString()))
            .sorted(String.CASE_INSENSITIVE_ORDER)
            .toList();
    var state =
        game.isPlayerOnline(config.hostUuid())
            ? "REAL LOGIN ONLINE (virtual suppressed)"
            : hostPresence.isActiveFor(config.hostUuid()) ? "ACTIVE" : "INACTIVE";
    gateway.dm(
        config.discordUserIdLong(),
        "Host presence: **"
            + state
            + "** | mode: `"
            + override.get()
            + "` | flag: `"
            + flagAllows
            + "` | schedule: `"
            + config.startTime()
            + "-"
            + config.endTime()
            + " "
            + config.timezone()
            + "`\nOnline humans ("
            + online.size()
            + "): "
            + (online.isEmpty() ? "none" : String.join(", ", online))
            + "\nWatched players ("
            + watched.size()
            + "): "
            + (watched.isEmpty() ? "none" : String.join(", ", watched)));
  }

  private void deliverOwnerReply(long channelId, long messageId, String rawText) {
    if (stopping) {
      return;
    }
    var othersOnline =
        game.visibleHumanNames().stream()
            .filter(name -> !name.equalsIgnoreCase(config.playerName()))
            .toList();
    if (othersOnline.isEmpty()) {
      var recentLeave = lastWatchedLeave.get();
      var note =
          recentLeave != null ? " (" + DiscordText.forDiscord(recentLeave) + " left recently)" : "";
      gateway.dm(
          config.discordUserIdLong(),
          "Nobody is online right now"
              + note
              + " — message not sent. Use `/mail` in Discord if you want to leave them a note.");
      return;
    }
    var clipped = DiscordText.truncate(rawText, DiscordConfig.MAX_GAME_MESSAGE);
    if (clipped.isEmpty()) {
      return;
    }
    chat.broadcastAsPlayer(config.hostUuid(), config.playerName(), clipped);
    var now = game.time().instant();
    var extendedUntil = now.plus(config.watchExtend());
    activeWatches.forEach((playerId, until) -> {
      if (now.isBefore(until) && extendedUntil.isAfter(until)) {
        activeWatches.put(playerId, extendedUntil);
        var _ = store.extendWatch(playerId, extendedUntil);
      }
    });
    gateway.react(channelId, messageId, DELIVERED_EMOJI);
  }

  /** Clears in-memory watch tracking when a player's account is reset. */
  public void forget(UUID playerId) {
    activeWatches.remove(playerId);
    watchedNames.remove(playerId);
    welcomeInFlight.remove(playerId);
  }

  private void trackWatch(UUID playerId, String playerName, Instant until) {
    watchedNames.put(playerId, playerName);
    activeWatches.merge(
        playerId, until, (oldUntil, newUntil) -> newUntil.isAfter(oldUntil) ? newUntil : oldUntil);
  }

  private void extendWatch(UUID playerId, String playerName, Instant now, boolean alreadyWatched) {
    var extendedUntil = now.plus(config.watchExtend());
    trackWatch(playerId, playerName, extendedUntil);
    if (alreadyWatched) {
      var _ =
          store
              .extendWatch(playerId, extendedUntil)
              .exceptionally(error -> {
                logger.warn("Could not extend host watch window for {}", playerName, error);
                return null;
              });
      return;
    }
    // Non-new player mentioned or messaged the host: persist a watch row (marked already welcomed)
    // so follow-up messages reach Jerred without triggering a first-time welcome later.
    var _ =
        store
            .find(playerId)
            .thenCompose(existing -> {
              if (existing.isPresent()) {
                return store.extendWatch(playerId, extendedUntil);
              }
              return store.save(
                  new HostWelcomeRecord(
                      playerId,
                      playerName,
                      now,
                      Optional.of(now),
                      Optional.empty(),
                      extendedUntil));
            })
            .exceptionally(error -> {
              logger.warn("Could not persist mention watch window for {}", playerName, error);
              return null;
            });
  }

  private int randomWelcomeDelaySeconds() {
    var min = config.welcomeDelayMinSeconds();
    var max = config.welcomeDelayMaxSeconds();
    if (min >= max) {
      return min;
    }
    return game.random().nextInt(min, max + 1);
  }
}
