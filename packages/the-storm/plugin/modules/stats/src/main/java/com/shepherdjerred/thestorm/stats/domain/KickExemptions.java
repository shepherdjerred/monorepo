package com.shepherdjerred.thestorm.stats.domain;

import java.time.Duration;
import java.time.Instant;
import java.util.HashSet;
import java.util.Locale;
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
 *   <li>Any other floating-too-long kick of a player with enough playtime, spending one token of a
 *       {@link FloatingAllowance} whose rate grows with playtime up to {@link
 *       KickExemptionConfig#HOURLY_CEILING} per hour. Laggy connections trip vanilla's check. A
 *       Grim movement finding stops it and empties the bucket for the cooldown.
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
    JOIN_MOVEMENT_GRACE("join_movement_grace"),
    BEDROCK_EXPLOSION_FLOATING("bedrock_explosion_floating"),
    TRUSTED_FLOATING("trusted_floating"),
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

  /** Why a floating kick was not forgiven. */
  public enum Denial {
    BELOW_THRESHOLD("below_threshold"),
    NO_TOKENS("no_tokens"),
    MOVEMENT_FINDING("movement_finding");

    private final String wire;

    Denial(String wire) {
      this.wire = wire;
    }

    public String wire() {
      return wire;
    }
  }

  /** The answer for one floating-too-long kick. */
  public sealed interface FloatingVerdict {
    /** The kick is cancelled. */
    record Forgiven(Decision decision) implements FloatingVerdict {}

    /** The kick goes through, for this reason. */
    record Denied(Denial denial) implements FloatingVerdict {}
  }

  private record SpamBurst(int forgiven, Instant last) {}

  private final KickExemptionConfig config;
  private final KickExemptionConfig.TrustedFloating trusted;
  private final Map<UUID, Instant> explosions = new ConcurrentHashMap<>();
  private final Map<UUID, Instant> forgivenExplosions = new ConcurrentHashMap<>();
  private final Map<UUID, SpamBurst> spamBursts = new ConcurrentHashMap<>();
  private final Map<UUID, FloatingAllowance> allowances = new ConcurrentHashMap<>();
  private final Map<UUID, Instant> findingCooldowns = new ConcurrentHashMap<>();
  private final Map<UUID, Instant> incidents = new ConcurrentHashMap<>();

  public KickExemptions(KickExemptionConfig config) {
    this.config = config;
    this.trusted = config.trustedFloating();
  }

  /** The trusted-floating limits these decisions use. */
  public KickExemptionConfig.TrustedFloating trustedFloating() {
    return trusted;
  }

  /** Records that an explosion damaged or knocked back a Bedrock player. */
  public void explosionHit(UUID player, Instant at) {
    explosions.merge(player, at, (old, latest) -> latest.isAfter(old) ? latest : old);
  }

  /**
   * Records a Grim movement finding; safe from any thread. For the cooldown no floating kick of the
   * player is forgiven, and the bucket stays empty until the cooldown ends.
   *
   * @return whether this finding started a cooldown, rather than extending one
   */
  public boolean movementFinding(UUID player, Instant at) {
    var until = at.plus(trusted.movementFindingCooldown());
    var previous = findingCooldowns.get(player);
    var cooldownEnd =
        findingCooldowns.merge(player, until, (old, latest) -> latest.isAfter(old) ? latest : old);
    var started = previous == null || !at.isBefore(previous);
    allowances.compute(
        player,
        (ignored, current) ->
            (current == null ? new FloatingAllowance(0.0, 0, at) : current)
                .emptyUntil(cooldownEnd));
    incidents.remove(player);
    return started;
  }

  /**
   * A floating-too-long kick. The Bedrock explosion rule comes first and spends nothing; otherwise
   * a player with enough playtime and no recent movement finding spends one token for a new
   * floating episode, and repeats of that episode within the incident window are free.
   */
  public FloatingVerdict floating(UUID player, Platform platform, Duration playtime, Instant now) {
    var explosion = bedrockExplosion(player, platform, now);
    if (explosion.isPresent()) {
      return new FloatingVerdict.Forgiven(explosion.orElseThrow());
    }
    var cooldown = findingCooldowns.get(player);
    if (cooldown != null && now.isBefore(cooldown)) {
      return new FloatingVerdict.Denied(Denial.MOVEMENT_FINDING);
    }
    var rate = trusted.perHour(playtime);
    if (rate == 0) {
      return new FloatingVerdict.Denied(Denial.BELOW_THRESHOLD);
    }
    var hours = playtime.toHours();
    var started = incidents.get(player);
    if (started != null
        && !now.isBefore(started)
        && Duration.between(started, now).compareTo(trusted.incident()) <= 0) {
      return new FloatingVerdict.Forgiven(
          new Decision(
              Reason.TRUSTED_FLOATING,
              false,
              "same episode "
                  + Duration.between(started, now).toMillis()
                  + "ms, playtime "
                  + hours
                  + "h"));
    }
    var bucket = allowances.getOrDefault(player, FloatingAllowance.full(rate, now)).at(rate, now);
    if (!bucket.canSpend()) {
      allowances.put(player, bucket);
      return new FloatingVerdict.Denied(Denial.NO_TOKENS);
    }
    var spent = bucket.spend();
    allowances.put(player, spent);
    incidents.put(player, now);
    return new FloatingVerdict.Forgiven(
        new Decision(
            Reason.TRUSTED_FLOATING,
            true,
            String.format(
                Locale.ROOT,
                "token spent, %.2f/%d left, playtime %dh",
                spent.tokens(),
                rate,
                hours)));
  }

  private Optional<Decision> bedrockExplosion(UUID player, Platform platform, Instant now) {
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
    incidents.remove(player);
  }

  /**
   * Drops state that no longer changes a decision: buckets that have refilled, finished movement
   * cooldowns, and expired explosion windows, spam bursts and episodes. Buckets and cooldowns
   * outlive a quit, so leaving and rejoining refills nothing.
   */
  public void prune(Instant now) {
    findingCooldowns.values().removeIf(until -> !now.isBefore(until));
    allowances
        .entrySet()
        .removeIf(entry ->
            !findingCooldowns.containsKey(entry.getKey()) && entry.getValue().isFullAt(now));
    incidents.values().removeIf(started -> expired(started, trusted.incident(), now));
    explosions.values().removeIf(hit -> expired(hit, config.bedrockExplosionWindow(), now));
    forgivenExplosions.keySet().retainAll(explosions.keySet());
    spamBursts
        .values()
        .removeIf(burst -> expired(burst.last(), config.creativeSpamBurstGap(), now));
  }

  private static boolean expired(Instant at, Duration window, Instant now) {
    return Duration.between(at, now).compareTo(window) > 0;
  }

  /** How many players have a bucket or cooldown kept; for tests and diagnostics. */
  public int trackedFloatingPlayers() {
    var tracked = new HashSet<>(allowances.keySet());
    tracked.addAll(findingCooldowns.keySet());
    return tracked.size();
  }
}
