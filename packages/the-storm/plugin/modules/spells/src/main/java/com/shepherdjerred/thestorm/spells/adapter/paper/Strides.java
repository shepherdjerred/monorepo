package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import com.shepherdjerred.thestorm.spells.domain.cast.Timers;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.bukkit.entity.Player;

/**
 * Movement buffs that act every tick on their caster (Wallcrawl's climbing, Frostwalk's and
 * Emberwalk's footing). One per caster per spell; casting again restarts it. A stride ends when it
 * runs out, or when its caster leaves, dies, is silenced or is in a sealed world. Main thread only.
 */
public final class Strides {

  /** What a stride does each tick. */
  @FunctionalInterface
  public interface Step {

    /** One tick of the stride on {@code walker}, online and free to cast. */
    void step(Player walker);
  }

  private record Key(UUID walker, SpellKind kind) {}

  private final Timers<Key> timers = new Timers<>();
  private final Map<Key, Step> steps = new LinkedHashMap<>();
  private final Lasting.Parts parts;

  Strides(Lasting.Parts parts) {
    this.parts = parts;
  }

  /** Starts (or restarts) {@code kind}'s stride on {@code walker} for {@code lasts}. */
  public void start(Player walker, SpellKind kind, Duration lasts, Step step) {
    var key = new Key(walker.getUniqueId(), kind);
    timers.start(key, lasts, parts.time().instant());
    steps.put(key, step);
  }

  /** True while {@code walker} has {@code kind}'s stride. */
  public boolean running(Player walker, SpellKind kind) {
    return timers.running(new Key(walker.getUniqueId(), kind), parts.time().instant());
  }

  /** Steps every running stride once. */
  void tick(Instant now) {
    timers.expire(now).forEach(steps::remove);
    for (var entry : new LinkedHashMap<>(steps).entrySet()) {
      var walker = parts.server().getPlayer(entry.getKey().walker());
      if (walker == null || !parts.mayKeepCasting(walker, now)) {
        end(entry.getKey(), now);
        continue;
      }
      entry.getValue().step(walker);
    }
  }

  /** Ends every stride on {@code walker}. */
  void endFor(UUID walker) {
    var now = parts.time().instant();
    timers.keys().stream().filter(key -> key.walker().equals(walker)).forEach(key -> end(key, now));
  }

  /** Ends every stride, at shutdown. */
  void endAll() {
    var now = parts.time().instant();
    timers.keys().forEach(key -> end(key, now));
  }

  private void end(Key key, Instant now) {
    timers.stop(key, now);
    steps.remove(key);
  }

  /** How many strides run, for tests. */
  int running() {
    return steps.size();
  }
}
