package com.shepherdjerred.thestorm.spells.domain.control;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Predicate;

/**
 * The mobs spells control right now: at most one control per mob, each with its caster and end.
 * Every way a control can end (expiry, release, the caster leaving, shutdown) returns the controls
 * it removed, so the adapter restores each mob exactly once. Main thread only; time is passed in.
 */
public final class MobControls {

  private final Map<UUID, Control> byMob = new LinkedHashMap<>();

  /**
   * One controlled mob.
   *
   * @param mob the mob's entity id
   * @param kind how it is controlled
   * @param caster who controls it
   * @param until when the control ends
   */
  public record Control(UUID mob, ControlKind kind, UUID caster, Instant until) {}

  /**
   * Starts {@code control}, replacing any control on the same mob. Returns the replaced control,
   * which the adapter must restore before applying the new one.
   */
  public Optional<Control> start(Control control) {
    return Optional.ofNullable(byMob.put(control.mob(), control));
  }

  /** The control on {@code mob} still running at {@code now}. */
  public Optional<Control> of(UUID mob, Instant now) {
    return Optional.ofNullable(byMob.get(mob)).filter(control -> control.until().isAfter(now));
  }

  /** True when any mob is controlled (so listeners can return early). */
  public boolean isEmpty() {
    return byMob.isEmpty();
  }

  /** Ends the control on {@code mob}, returning it. */
  public Optional<Control> release(UUID mob) {
    return Optional.ofNullable(byMob.remove(mob));
  }

  /** Ends every control {@code caster} holds, returning them. */
  public List<Control> releaseCaster(UUID caster) {
    return removeIf(control -> control.caster().equals(caster));
  }

  /** Ends every control that has run out by {@code now}, returning them. */
  public List<Control> expire(Instant now) {
    return removeIf(control -> !control.until().isAfter(now));
  }

  /** Ends every control, returning them (shutdown). */
  public List<Control> releaseAll() {
    return removeIf(control -> true);
  }

  /** Every control still tracked. */
  public List<Control> all() {
    return List.copyOf(byMob.values());
  }

  private List<Control> removeIf(Predicate<Control> ends) {
    var ended = new ArrayList<Control>();
    var entries = byMob.values().iterator();
    while (entries.hasNext()) {
      var control = entries.next();
      if (ends.test(control)) {
        ended.add(control);
        entries.remove();
      }
    }
    return ended;
  }
}
