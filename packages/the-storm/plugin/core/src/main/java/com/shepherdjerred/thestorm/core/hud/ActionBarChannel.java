package com.shepherdjerred.thestorm.core.hud;

import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Predicate;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** The single action bar per player. Main thread only. */
public final class ActionBarChannel {
  private static final Duration MESSAGE_HOLD = Duration.ofSeconds(3);
  private static final Duration REFRESH = Duration.ofSeconds(1);

  /** Cues at the same priority replace each other in arrival order. */
  public enum Source {
    AREA(10),
    SKILL_XP(10),
    BOT(20),
    INVENTORY(20),
    QUEST(30),
    TRAVEL(40),
    ARENA(50),
    RWF(50),
    LANDMARK(50),
    ARENA_HINT(55),
    COMBAT(60),
    SPELL(70),
    ABILITY(70),
    BORDER(80);

    private final int priority;

    Source(int priority) {
      this.priority = priority;
    }
  }

  private record Cue(Component text, Instant expires, long order) {}

  private static final Comparator<Map.Entry<Source, Cue>> PRECEDENCE =
      Comparator.<Map.Entry<Source, Cue>>comparingInt(entry -> entry.getKey().priority)
          .thenComparingLong(entry -> entry.getValue().order());

  private static final class Bar {
    private final Player player;
    private final Map<Source, Cue> cues = new EnumMap<>(Source.class);
    private @Nullable Component sent;
    private Instant nextRefresh = Instant.MIN;

    private Bar(Player player) {
      this.player = player;
    }
  }

  private final InstantSource clock;
  private final Predicate<UUID> combatVisible;
  private final Map<UUID, Bar> bars = new HashMap<>();
  private long order;

  public ActionBarChannel(InstantSource clock, Predicate<UUID> combatVisible) {
    this.clock = clock;
    this.combatVisible = combatVisible;
  }

  /** Shows a transient cue for the normal action-bar hold. */
  public void show(Player player, Source source, Component text) {
    show(player, source, text, MESSAGE_HOLD);
  }

  /** Replaces this source's cue, preserving other cues until their own expiry. */
  public void show(Player player, Source source, Component text, Duration hold) {
    if (hold.isNegative() || hold.isZero()) {
      throw new IllegalArgumentException("Action bar hold must be positive");
    }
    var now = clock.instant();
    var bar = bars.computeIfAbsent(player.getUniqueId(), ignored -> new Bar(player));
    bar.cues.put(source, new Cue(text, now.plus(hold), order++));
    render(bar, now);
  }

  /** Ends only this source's cue. */
  public void clear(UUID player, Source source) {
    var bar = bars.get(player);
    if (bar != null && bar.cues.remove(source) != null) {
      render(bar, clock.instant());
      if (bar.cues.isEmpty()) bars.remove(player);
    }
  }

  void refresh(UUID player) {
    var bar = bars.get(player);
    if (bar != null) render(bar, clock.instant());
  }

  void tick() {
    var now = clock.instant();
    var current = bars.values().iterator();
    while (current.hasNext()) {
      var bar = current.next();
      render(bar, now);
      if (bar.cues.isEmpty()) current.remove();
    }
  }

  void forget(UUID player) {
    bars.remove(player);
  }

  void close() {
    for (var bar : bars.values()) {
      if (bar.sent != null) bar.player.sendActionBar(Component.empty());
    }
    bars.clear();
  }

  private void render(Bar bar, Instant now) {
    bar.cues.values().removeIf(cue -> !cue.expires().isAfter(now));
    var visible =
        bar.cues.entrySet().stream()
            .filter(entry ->
                entry.getKey() != Source.COMBAT || combatVisible.test(bar.player.getUniqueId()))
            .max(PRECEDENCE)
            .map(entry -> entry.getValue().text())
            .orElse(null);
    if (visible == null) {
      if (bar.sent != null) bar.player.sendActionBar(Component.empty());
    } else if (!visible.equals(bar.sent) || !now.isBefore(bar.nextRefresh)) {
      bar.player.sendActionBar(visible);
      bar.nextRefresh = now.plus(REFRESH);
    }
    bar.sent = visible;
  }
}
