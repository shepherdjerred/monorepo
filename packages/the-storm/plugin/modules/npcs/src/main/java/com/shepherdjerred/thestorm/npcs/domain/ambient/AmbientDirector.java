package com.shepherdjerred.thestorm.npcs.domain.ambient;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.random.RandomGenerator;

/**
 * Pure, deterministic state machine for ambient NPC barks, NPC-to-NPC banter (including delayed
 * replies) and per-player quiet windows.
 */
public final class AmbientDirector {

  /** Delay between the first and second lines of a banter exchange (~2 seconds). */
  public static final long BANTER_REPLY_DELAY_TICKS = 40L;

  /** Ticks per second. */
  public static final long TICKS_PER_SECOND = 20L;

  /** Minecraft ticks per world day. */
  public static final long TICKS_PER_DAY = 24_000L;

  /** A line spoken by an NPC. */
  public record Speech(String npcId, String line) {}

  /** A delayed line and the listeners who heard its opening line. */
  public record Reply(Speech speech, List<UUID> audience) {
    public Reply {
      audience = List.copyOf(audience);
    }
  }

  private record PendingReply(long dueTick, Reply reply) {}

  private final AmbienceConfig config;
  private final RandomGenerator random;
  private final Map<String, Long> npcNextBarkTick = new HashMap<>();
  private final Map<String, Integer> lastBarkIndex = new HashMap<>();
  private final Map<UUID, Long> playerQuietUntilTick = new HashMap<>();
  private final Map<Integer, Long> banterNextTick = new HashMap<>();
  private final List<PendingReply> pendingReplies = new ArrayList<>();

  public AmbientDirector(AmbienceConfig config, RandomGenerator random) {
    this.config = config;
    this.random = random;
  }

  /** Converts world {@code fullTime} into a zero-based world day number. */
  public static long worldDay(long fullTime) {
    return Math.floorDiv(fullTime, TICKS_PER_DAY);
  }

  /** Whether {@code playerId} recently heard ambient chatter and should stay quiet. */
  public boolean isPlayerQuiet(UUID playerId, long nowTick) {
    return nowTick < playerQuietUntilTick.getOrDefault(playerId, Long.MIN_VALUE);
  }

  /** Records a line that actually reached this listener. */
  public void markHeard(UUID playerId, long nowTick) {
    playerQuietUntilTick.merge(
        playerId, nowTick + config.playerQuietSeconds() * TICKS_PER_SECOND, Math::max);
  }

  /** Drains every scheduled banter reply whose due tick has been reached. */
  public List<Reply> pollReplies(long nowTick) {
    if (pendingReplies.isEmpty()) {
      return List.of();
    }
    var due = new ArrayList<Reply>();
    var remaining = new ArrayList<PendingReply>();
    for (var reply : pendingReplies) {
      if (reply.dueTick() <= nowTick) {
        due.add(reply.reply());
      } else {
        remaining.add(reply);
      }
    }
    pendingReplies.clear();
    pendingReplies.addAll(remaining);
    return List.copyOf(due);
  }

  /**
   * Attempts to trigger banter {@code index} at {@code nowTick} for {@code nearbyPlayers}. Returns
   * the opening line and schedules the reply {@value #BANTER_REPLY_DELAY_TICKS} ticks later if the
   * cooldown has elapsed and at least one nearby player is not quiet.
   */
  public Optional<Speech> tryBanter(int index, long nowTick, List<UUID> nearbyPlayers) {
    if (index < 0 || index >= config.banter().size()) {
      return Optional.empty();
    }
    if (nowTick < banterNextTick.getOrDefault(index, Long.MIN_VALUE)) {
      return Optional.empty();
    }
    var audience = unquiet(nearbyPlayers, nowTick);
    if (audience.isEmpty()) {
      return Optional.empty();
    }
    var entry = config.banter().get(index);
    banterNextTick.put(
        index,
        nowTick
            + randomTicks(config.banterCooldownMinSeconds(), config.banterCooldownMaxSeconds()));
    var barkPause =
        nowTick + randomTicks(config.barkCooldownMinSeconds(), config.barkCooldownMaxSeconds());
    npcNextBarkTick.put(entry.first(), barkPause);
    npcNextBarkTick.put(entry.second(), barkPause);
    var quietUntil =
        nowTick + BANTER_REPLY_DELAY_TICKS + config.playerQuietSeconds() * TICKS_PER_SECOND;
    audience.forEach(playerId -> playerQuietUntilTick.put(playerId, quietUntil));
    pendingReplies.add(
        new PendingReply(
            nowTick + BANTER_REPLY_DELAY_TICKS,
            new Reply(new Speech(entry.second(), entry.secondLine()), audience)));
    return Optional.of(new Speech(entry.first(), entry.firstLine()));
  }

  /**
   * Attempts to trigger a solo bark from {@code npcId} at {@code nowTick} for {@code
   * nearbyPlayers}.
   */
  public Optional<Speech> tryBark(String npcId, long nowTick, List<UUID> nearbyPlayers) {
    var profile = config.profiles().get(npcId);
    if (profile == null || profile.barks().isEmpty()) {
      return Optional.empty();
    }
    if (nowTick < npcNextBarkTick.getOrDefault(npcId, Long.MIN_VALUE)) {
      return Optional.empty();
    }
    var audience = unquiet(nearbyPlayers, nowTick);
    if (audience.isEmpty()) {
      return Optional.empty();
    }
    var line = pickBark(npcId, profile.barks());
    npcNextBarkTick.put(
        npcId,
        nowTick + randomTicks(config.barkCooldownMinSeconds(), config.barkCooldownMaxSeconds()));
    audience.forEach(playerId -> markHeard(playerId, nowTick));
    return Optional.of(new Speech(npcId, line));
  }

  /** Drops transient quiet-window state when a player disconnects. */
  public void forgetPlayer(UUID playerId) {
    playerQuietUntilTick.remove(playerId);
  }

  /** Clears transient cooldowns and pending replies on shutdown. */
  public void shutdown() {
    npcNextBarkTick.clear();
    lastBarkIndex.clear();
    playerQuietUntilTick.clear();
    banterNextTick.clear();
    pendingReplies.clear();
  }

  private List<UUID> unquiet(List<UUID> players, long nowTick) {
    return players.stream().filter(id -> !isPlayerQuiet(id, nowTick)).toList();
  }

  private String pickBark(String npcId, List<String> barks) {
    if (barks.size() == 1) {
      return barks.getFirst();
    }
    var previous = lastBarkIndex.get(npcId);
    var chosen = random.nextInt(barks.size());
    if (previous != null && chosen == previous) {
      chosen = (chosen + 1) % barks.size();
    }
    lastBarkIndex.put(npcId, chosen);
    return barks.get(chosen);
  }

  private long randomTicks(int minSeconds, int maxSeconds) {
    var seconds =
        minSeconds == maxSeconds ? minSeconds : random.nextInt(minSeconds, maxSeconds + 1);
    return seconds * TICKS_PER_SECOND;
  }
}
