package com.shepherdjerred.thestorm.stats.domain;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Locale;
import java.util.TreeSet;
import org.jspecify.annotations.Nullable;

/**
 * The most recent things that happened to a player that can explain a server kick: teleports,
 * respawns, attack attempts, damage, rule-breaking move packets, kicks the server forgave, and the
 * client's mod channels.
 */
public record KickEvidence(
    @Nullable Mark teleport,
    @Nullable Mark respawn,
    @Nullable Mark attack,
    @Nullable Mark damage,
    @Nullable Mark moveAnomaly,
    @Nullable Mark exemption,
    @Nullable Mark exemptionDenied,
    @Nullable String channels) {

  /** Upper bound for the evidence summary stored on a bounce row. */
  public static final int MAX_SUMMARY_LENGTH = 480;

  /** Upper bound for the teleport summary stored on a bounce row. */
  public static final int MAX_TELEPORT_LENGTH = 160;

  private static final int MAX_CHANNEL_NAMESPACES = 24;

  public static final KickEvidence EMPTY =
      new KickEvidence(null, null, null, null, null, null, null, null);

  /** One timestamped observation. */
  public record Mark(Instant at, String detail) {}

  public KickEvidence withTeleport(Instant at, String detail) {
    return new KickEvidence(
        new Mark(at, detail),
        respawn,
        attack,
        damage,
        moveAnomaly,
        exemption,
        exemptionDenied,
        channels);
  }

  public KickEvidence withRespawn(Instant at, String detail) {
    return new KickEvidence(
        teleport,
        new Mark(at, detail),
        attack,
        damage,
        moveAnomaly,
        exemption,
        exemptionDenied,
        channels);
  }

  public KickEvidence withAttack(Instant at, String detail) {
    return new KickEvidence(
        teleport,
        respawn,
        new Mark(at, detail),
        damage,
        moveAnomaly,
        exemption,
        exemptionDenied,
        channels);
  }

  public KickEvidence withDamage(Instant at, String detail) {
    return new KickEvidence(
        teleport,
        respawn,
        attack,
        new Mark(at, detail),
        moveAnomaly,
        exemption,
        exemptionDenied,
        channels);
  }

  public KickEvidence withMoveAnomaly(Instant at, String detail) {
    return new KickEvidence(
        teleport,
        respawn,
        attack,
        damage,
        new Mark(at, detail),
        exemption,
        exemptionDenied,
        channels);
  }

  public KickEvidence withExemption(Instant at, String detail) {
    return new KickEvidence(
        teleport,
        respawn,
        attack,
        damage,
        moveAnomaly,
        new Mark(at, detail),
        exemptionDenied,
        channels);
  }

  /** Records why the server did not forgive a kick it could have, such as {@code no_tokens}. */
  public KickEvidence withExemptionDenied(Instant at, String denial) {
    return new KickEvidence(
        teleport, respawn, attack, damage, moveAnomaly, exemption, new Mark(at, denial), channels);
  }

  public KickEvidence withChannels(Collection<String> registeredChannels) {
    return new KickEvidence(
        teleport,
        respawn,
        attack,
        damage,
        moveAnomaly,
        exemption,
        exemptionDenied,
        channelNamespaces(registeredChannels));
  }

  /**
   * The distinct namespaces of a client's plugin channels, sorted: {@code voicechat:state} and
   * {@code voicechat:secret} become {@code voicechat}. They name the mods a client runs.
   */
  public static @Nullable String channelNamespaces(Collection<String> registeredChannels) {
    var namespaces = new TreeSet<String>();
    for (var channel : registeredChannels) {
      var colon = channel.indexOf(':');
      var namespace = colon < 0 ? channel : channel.substring(0, colon);
      var clean = namespace.strip().toLowerCase(Locale.ROOT);
      if (!clean.isEmpty() && clean.chars().allMatch(KickEvidence::namespaceChar)) {
        namespaces.add(clean);
      }
    }
    if (namespaces.isEmpty()) {
      return null;
    }
    var bounded = namespaces.stream().limit(MAX_CHANNEL_NAMESPACES).toList();
    var joined = String.join(",", bounded);
    return namespaces.size() > MAX_CHANNEL_NAMESPACES ? joined + ",..." : joined;
  }

  /** The last teleport, e.g. {@code PLUGIN world 1 64 2 -> frontier 5 70 9 1200ms ago}. */
  public @Nullable String teleportSummary(Instant now) {
    var mark = teleport;
    return mark == null ? null : bound(describe(mark, now), MAX_TELEPORT_LENGTH);
  }

  /** Everything but the teleport, as {@code key=detail Nms ago} pairs joined by {@code ; }. */
  public @Nullable String summary(Instant now) {
    var parts = new ArrayList<String>(7);
    add(parts, "exemptionDenied", exemptionDenied, now);
    add(parts, "exempted", exemption, now);
    add(parts, "move", moveAnomaly, now);
    add(parts, "attack", attack, now);
    add(parts, "damage", damage, now);
    add(parts, "respawn", respawn, now);
    if (channels != null) {
      parts.add("channels=" + channels);
    }
    return parts.isEmpty() ? null : bound(String.join("; ", parts), MAX_SUMMARY_LENGTH);
  }

  private static void add(ArrayList<String> parts, String key, @Nullable Mark mark, Instant now) {
    if (mark != null) {
      parts.add(key + "=" + describe(mark, now));
    }
  }

  private static String describe(Mark mark, Instant now) {
    var ago = Math.max(0L, Duration.between(mark.at(), now).toMillis());
    return mark.detail() + " " + ago + "ms ago";
  }

  private static String bound(String text, int max) {
    return text.length() <= max ? text : text.substring(0, max - 3) + "...";
  }

  private static boolean namespaceChar(int c) {
    return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '_' || c == '-' || c == '.';
  }
}
