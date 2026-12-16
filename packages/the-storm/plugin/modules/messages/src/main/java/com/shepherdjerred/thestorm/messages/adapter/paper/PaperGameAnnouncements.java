package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncementRollout;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements;
import com.shepherdjerred.thestorm.messages.domain.AnnouncementCadence;
import com.shepherdjerred.thestorm.messages.domain.Channel;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import java.time.Duration;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Server;
import org.bukkit.entity.Player;

/**
 * Sends {@link GameAnnouncements} as {@code [Games]: ...} to every online person who hears the
 * games channel. The cadence and the listener list are taken on the main thread when the
 * announcement is made; the rollout and each listener's eligibility are then evaluated
 * asynchronously, and the message is delivered back on the main thread to those still online and
 * still listening. Citizens NPCs never receive it.
 */
public final class PaperGameAnnouncements implements GameAnnouncements {

  /** The label, which is also the channel's {@code /toggle-games} name. */
  static final String LABEL = MessagesCopy.labelGames();

  /** The shortest time between two announcements of one game and kind. */
  static final Duration GAP = Duration.ofSeconds(60);

  private final Server server;
  private final PreferenceStore preferences;
  private final Scheduler scheduler;
  private final InstantSource time;
  private final GameAnnouncementRollout rollout;
  private final ComponentLogger logger;
  private AnnouncementCadence cadence = AnnouncementCadence.of(GAP);

  /**
   * Where announcements go and when.
   *
   * @param server the online players
   * @param preferences each player's muted channels
   * @param scheduler returns deliveries to the main thread
   * @param time the cadence's clock
   */
  public record Audience(
      Server server, PreferenceStore preferences, Scheduler scheduler, InstantSource time) {}

  /**
   * @param audience where announcements go and when
   * @param rollout the feature flag
   * @param logger reports failed rollout reads
   */
  public PaperGameAnnouncements(
      Audience audience, GameAnnouncementRollout rollout, ComponentLogger logger) {
    this.server = audience.server();
    this.preferences = audience.preferences();
    this.scheduler = audience.scheduler();
    this.time = audience.time();
    this.rollout = rollout;
    this.logger = logger;
  }

  @Override
  public void announce(String game, Kind kind, Component message, Eligibility eligible) {
    var admitted = cadence.admit(new AnnouncementCadence.Moment(game, kind.name()), time.instant());
    if (admitted.isEmpty()) {
      return;
    }
    cadence = admitted.orElseThrow();
    var listeners =
        server.getOnlinePlayers().stream()
            .filter(this::listening)
            .map(Player::getUniqueId)
            .toList();
    if (listeners.isEmpty()) {
      return;
    }
    var rendered = HouseStyle.info(LABEL, message);
    var _ =
        rollout
            .enabled()
            .thenCompose(on ->
                on
                    ? eligibleAmong(listeners, eligible)
                    : CompletableFuture.completedFuture(List.<UUID>of()))
            .whenCompleteAsync(
                (recipients, failure) -> {
                  if (failure != null) {
                    logger.warn("Could not announce {} for {}", kind, game, failure);
                    return;
                  }
                  deliver(recipients, rendered);
                },
                scheduler.mainThread());
  }

  private void deliver(List<UUID> recipients, Component rendered) {
    for (var id : recipients) {
      var player = server.getPlayer(id);
      if (player != null && listening(player)) {
        player.sendMessage(rendered);
      }
    }
  }

  private boolean listening(Player player) {
    return !player.hasMetadata("NPC") && preferences.read(player).hears(Channel.GAMES);
  }

  /** The players {@code eligible} allows, in order; a failed check leaves that player out. */
  private static CompletableFuture<List<UUID>> eligibleAmong(
      List<UUID> players, Eligibility eligible) {
    CompletableFuture<List<UUID>> allowed = CompletableFuture.completedFuture(List.of());
    for (var player : players) {
      var check = eligible.allows(player).exceptionally(_ -> false);
      allowed =
          allowed.thenCombine(
              check,
              (sofar, ok) -> {
                if (!ok) {
                  return sofar;
                }
                var next = new ArrayList<>(sofar);
                next.add(player);
                return List.copyOf(next);
              });
    }
    return allowed;
  }
}
