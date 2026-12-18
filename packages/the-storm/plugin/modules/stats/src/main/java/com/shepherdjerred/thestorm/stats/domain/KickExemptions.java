package com.shepherdjerred.thestorm.stats.domain;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Decides which vanilla kicks The Storm forgives. Each exemption is narrow:
 *
 * <ul>
 *   <li>A Bedrock player's floating-too-long kick, only within {@link
 *       KickExemptionConfig#bedrockExplosionWindow()} of an explosion hitting them. Geyser can
 *       leave the client floating after explosion knockback.
 *   <li>A spam kick in the creative world, up to {@link KickExemptionConfig#creativeSpamCeiling()}
 *       per burst. A schematic paste sends many commands at once.
 *   <li>The kick for setting beacon effects the pyramid cannot power. The server already ignores
 *       those effects; the player keeps their payment item.
 * </ul>
 *
 * <p>Any other kick, and these kicks outside their limits, go through unchanged. State is per
 * player and safe from any thread.
 */
public final class KickExemptions {

  /** Why a kick was forgiven. */
  public enum Reason {
    BEDROCK_EXPLOSION_FLOATING("bedrock_explosion_floating"),
    CREATIVE_SPAM("creative_spam"),
    INVALID_BEACON_EFFECT("invalid_beacon_effect");

    private final String wire;

    Reason(String wire) {
      this.wire = wire;
    }

    public String wire() {
      return wire;
    }
  }

  /**
   * A forgiven kick. {@code firstOfIncident} is true for the first kick forgiven for one explosion
   * or one spam burst, so callers can log each incident once while counting every kick.
   */
  public record Decision(Reason reason, boolean firstOfIncident, String detail) {}

  private record SpamBurst(int forgiven, Instant last) {}

  private final KickExemptionConfig config;
  private final Map<UUID, Instant> explosions = new ConcurrentHashMap<>();
  private final Map<UUID, Instant> forgivenExplosions = new ConcurrentHashMap<>();
  private final Map<UUID, SpamBurst> spamBursts = new ConcurrentHashMap<>();

  public KickExemptions(KickExemptionConfig config) {
    this.config = config;
  }

  /** Records that an explosion damaged or knocked back a Bedrock player. */
  public void explosionHit(UUID player, Instant at) {
    explosions.merge(player, at, (old, latest) -> latest.isAfter(old) ? latest : old);
  }

  /** A floating-too-long kick: forgiven only for Bedrock players inside the explosion window. */
  public Optional<Decision> floating(UUID player, Platform platform, Instant now) {
    if (platform != Platform.BEDROCK) {
      return Optional.empty();
    }
    var hit = explosions.get(player);
    if (hit == null || now.isBefore(hit)) {
      return Optional.empty();
    }
    var since = Duration.between(hit, now);
    if (since.compareTo(config.bedrockExplosionWindow()) > 0) {
      return Optional.empty();
    }
    var previous = forgivenExplosions.put(player, hit);
    return Optional.of(
        new Decision(
            Reason.BEDROCK_EXPLOSION_FLOATING,
            !hit.equals(previous),
            "explosion " + since.toMillis() + "ms ago"));
  }

  /**
   * A spam kick: forgiven in the creative world until the burst passes the ceiling. A burst ends
   * once {@link KickExemptionConfig#creativeSpamBurstGap()} passes without a spam kick.
   */
  public Optional<Decision> spam(UUID player, WorldBucket world, Instant now) {
    if (world != WorldBucket.CREATIVE) {
      return Optional.empty();
    }
    var burst =
        spamBursts.compute(
            player,
            (ignored, current) -> {
              if (current == null
                  || now.isBefore(current.last())
                  || Duration.between(current.last(), now).compareTo(config.creativeSpamBurstGap())
                      > 0) {
                return new SpamBurst(1, now);
              }
              return new SpamBurst(current.forgiven() + 1, now);
            });
    if (burst.forgiven() > config.creativeSpamCeiling()) {
      return Optional.empty();
    }
    return Optional.of(
        new Decision(
            Reason.CREATIVE_SPAM,
            burst.forgiven() == 1,
            "burst " + burst.forgiven() + "/" + config.creativeSpamCeiling()));
  }

  /** The invalid-beacon-effect kick, which is always forgiven. */
  public static Decision invalidBeaconEffect(int tier) {
    return new Decision(Reason.INVALID_BEACON_EFFECT, true, "pyramid tier " + tier);
  }

  /** Drops a player's state when they leave. */
  public void forget(UUID player) {
    explosions.remove(player);
    forgivenExplosions.remove(player);
    spamBursts.remove(player);
  }
}
