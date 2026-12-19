package com.shepherdjerred.thestorm.stats.adapter.grim;

import ac.grim.grimac.api.AbstractCheck;
import ac.grim.grimac.api.GrimAPIProvider;
import ac.grim.grimac.api.GrimUser;
import ac.grim.grimac.api.event.events.FlagEvent;
import com.shepherdjerred.thestorm.stats.domain.KickExemptionConfig;
import com.shepherdjerred.thestorm.stats.domain.KickExemptions;
import java.time.InstantSource;
import java.util.UUID;
import java.util.function.Supplier;
import org.bukkit.plugin.Plugin;
import org.slf4j.Logger;

/**
 * Feeds Grim movement findings to {@link KickExemptions}: a flag from one of the configured
 * movement checks stops forgiving that player's floating kicks for the cooldown. Grim calls the
 * handler on its own threads; {@link KickExemptions} is safe from any thread. Flags another handler
 * cancelled are ignored, the way Grim's own punishments ignore them.
 */
public final class MovementFindings implements FlagEvent.SupplierHandler {

  private final KickExemptions exemptions;
  private final KickExemptionConfig.TrustedFloating limits;
  private final InstantSource time;
  private final Logger logger;

  MovementFindings(KickExemptions exemptions, InstantSource time, Logger logger) {
    this.exemptions = exemptions;
    this.limits = exemptions.trustedFloating();
    this.time = time;
    this.logger = logger;
  }

  /** Subscribes to Grim's flag events and returns the matching unsubscribe. */
  public static Runnable register(
      Plugin plugin, KickExemptions exemptions, InstantSource time, Logger logger) {
    var api = GrimAPIProvider.get();
    var channel = api.getEventBus().get(FlagEvent.class);
    var handler = new MovementFindings(exemptions, time, logger);
    channel.onFlagSupplier(api.getGrimPlugin(plugin), handler);
    return () -> channel.unsubscribe(handler);
  }

  @Override
  public boolean onFlag(
      GrimUser user, AbstractCheck check, Supplier<String> verbose, boolean cancelled) {
    if (!cancelled) {
      record(user.getUniqueId(), user.getName(), check.getCheckName());
    }
    return cancelled;
  }

  /** Applies one finding; package-private so tests need no Grim runtime. */
  void record(UUID player, String name, String checkName) {
    if (!limits.isMovementCheck(checkName)) {
      return;
    }
    if (exemptions.movementFinding(player, time.instant())) {
      logger.info(
          "floating-allowance-paused player={} uuid={} check={} cooldownMinutes={}",
          name,
          player,
          checkName,
          limits.movementFindingCooldownMinutes());
    }
  }
}
