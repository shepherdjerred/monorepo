package com.shepherdjerred.thestorm.stats.adapter.paper;

import static java.util.Objects.requireNonNull;

import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.stats.domain.KickEvidence;
import com.shepherdjerred.thestorm.stats.domain.KickExemptions;
import com.shepherdjerred.thestorm.stats.domain.Platform;
import com.shepherdjerred.thestorm.stats.domain.WorldClassifier;
import io.papermc.paper.event.entity.EntityKnockbackEvent;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import net.kyori.adventure.text.TranslatableComponent;
import org.bukkit.Statistic;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.player.PlayerKickEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.view.BeaconView;
import org.slf4j.Logger;

/**
 * Cancels the vanilla kicks {@link KickExemptions} forgives, counts each one on {@value
 * #EXEMPTIONS} by kick cause and exemption, adds it to the player's kick evidence, and logs each
 * incident once with that evidence. A floating kick it does not forgive gets an {@code
 * exemptionDenied} evidence entry saying why. Every other kick is left alone.
 */
public final class KickExemptionListener implements Listener {

  static final String EXEMPTIONS = "thestorm_kick_exemptions_total";

  /** The reason vanilla gives when it rejects a beacon packet; no other ILLEGAL_ACTION uses it. */
  static final String BEACON_KICK_KEY = "multiplayer.disconnect.generic";

  private static final long MILLIS_PER_TICK = 50L;

  private final KickExemptions exemptions;
  private final KickEvidenceTracker evidence;
  private final GameMetrics.Counter counter;
  private final InstantSource time;
  private final Logger logger;

  /** Where forgiven kicks are reported. */
  public record Sinks(GameMetrics metrics, Logger logger) {}

  public KickExemptionListener(
      KickExemptions exemptions, KickEvidenceTracker evidence, InstantSource time, Sinks sinks) {
    this.exemptions = exemptions;
    this.evidence = evidence;
    this.counter =
        sinks
            .metrics()
            .counter(
                EXEMPTIONS,
                "Vanilla kicks of human players the server forgave.",
                List.of("cause", "exemption"));
    this.time = time;
    this.logger = sinks.logger();
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onExplosionDamage(EntityDamageEvent event) {
    var cause = event.getCause();
    if (cause == EntityDamageEvent.DamageCause.BLOCK_EXPLOSION
        || cause == EntityDamageEvent.DamageCause.ENTITY_EXPLOSION) {
      explosionHit(event.getEntity());
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onExplosionKnockback(EntityKnockbackEvent event) {
    if (event.getCause() == EntityKnockbackEvent.Cause.EXPLOSION) {
      explosionHit(event.getEntity());
    }
  }

  private void explosionHit(Entity entity) {
    if (entity instanceof Player player
        && Humans.isHuman(player)
        && platform(player) == Platform.BEDROCK) {
      exemptions.explosionHit(player.getUniqueId(), time.instant());
    }
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onKick(PlayerKickEvent event) {
    var player = event.getPlayer();
    if (!Humans.isHuman(player)) {
      return;
    }
    var now = time.instant();
    Optional<KickExemptions.Decision> decision =
        switch (event.getCause()) {
          case FLYING_PLAYER -> floating(player, now);
          case SPAM ->
              exemptions.spam(
                  player.getUniqueId(),
                  WorldClassifier.classifyWorld(player.getWorld().getName(), false),
                  now);
          case ILLEGAL_ACTION -> beaconKick(event);
          default -> Optional.empty();
        };
    if (decision.isEmpty()) {
      return;
    }
    var forgiven = decision.orElseThrow();
    event.setCancelled(true);
    var cause = event.getCause().name().toLowerCase(Locale.ROOT);
    counter.increment(cause, forgiven.reason().wire());
    if (forgiven.firstOfIncident()) {
      var found = evidence.snapshot(player.getUniqueId());
      logger.info(
          "kick-exempted player={} uuid={} cause={} exemption={} detail={} platform={} at={} evidence={}",
          player.getName(),
          player.getUniqueId(),
          event.getCause().name(),
          forgiven.reason().wire(),
          forgiven.detail(),
          platform(player).wire(),
          KickEvidenceTracker.place(requireNonNull(player.getLocation(), "kicked player location")),
          describe(found, now));
    }
    evidence.recordExemption(
        player.getUniqueId(), forgiven.reason().wire() + " " + forgiven.detail());
  }

  private Optional<KickExemptions.Decision> floating(Player player, Instant now) {
    var verdict =
        exemptions.floating(player.getUniqueId(), platform(player), playtime(player), now);
    return switch (verdict) {
      case KickExemptions.FloatingVerdict.Forgiven forgiven -> Optional.of(forgiven.decision());
      case KickExemptions.FloatingVerdict.Denied denied -> {
        evidence.recordExemptionDenied(player.getUniqueId(), denied.denial().wire());
        yield Optional.empty();
      }
    };
  }

  /** Vanilla's play-time statistic, which counts ticks despite its name. */
  private static Duration playtime(Player player) {
    var ticks = player.getStatistic(Statistic.PLAY_ONE_MINUTE);
    return Duration.ofMillis(ticks * MILLIS_PER_TICK);
  }

  private static Optional<KickExemptions.Decision> beaconKick(PlayerKickEvent event) {
    if (event.reason() instanceof TranslatableComponent reason
        && BEACON_KICK_KEY.equals(reason.key())
        && event.getPlayer().getOpenInventory() instanceof BeaconView beacon) {
      return Optional.of(KickExemptions.invalidBeaconEffect(beacon.getTier()));
    }
    return Optional.empty();
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    exemptions.forget(event.getPlayer().getUniqueId());
  }

  private static Platform platform(Player player) {
    return Platform.detect(player.getUniqueId(), player.getClientBrandName());
  }

  private static String describe(KickEvidence found, Instant now) {
    var summary = found.summary(now);
    return summary == null ? "none" : summary;
  }
}
