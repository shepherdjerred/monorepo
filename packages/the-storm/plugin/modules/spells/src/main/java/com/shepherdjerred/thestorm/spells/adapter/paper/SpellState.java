package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.spells.domain.Foci;
import com.shepherdjerred.thestorm.spells.domain.Wards;
import com.shepherdjerred.thestorm.spells.domain.cast.CooldownKey;
import com.shepherdjerred.thestorm.spells.domain.cast.Timers;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import com.shepherdjerred.thestorm.spells.domain.temporary.Wisps;
import com.shepherdjerred.thestorm.spells.domain.trail.Trails;
import java.util.UUID;

/**
 * The spells module's in-memory state, shared by spells, listeners and the ticker. Main thread
 * only. Cooldowns survive relogging (they live for the server's uptime), so logging out never
 * resets one.
 */
public final class SpellState {

  /**
   * Samples kept per player: 40 seconds at the ticker's four samples a second, more than Echo's
   * longest reach of 30 seconds.
   */
  private static final int TRAIL_SAMPLES = 160;

  private final Timers<CooldownKey> cooldowns = new Timers<>();
  private final Timers<UUID> silences = new Timers<>();
  private final Timers<UUID> stealth = new Timers<>();
  private final Timers<UUID> featherFall = new Timers<>();
  private final Timers<UUID> timeShifts = new Timers<>();
  private final Wards wards = new Wards();
  private final Foci foci = new Foci();
  private boolean ready;
  // Spells batch 2
  private final Wisps wisps = new Wisps();
  private final Trails trails = new Trails(TRAIL_SAMPLES);
  // Spells batch 3
  private final Buffs buffs = new Buffs();
  // Spells batch 4
  private final Wards sanctuaries = new Wards();

  public Timers<CooldownKey> cooldowns() {
    return cooldowns;
  }

  /** Players who may not cast. */
  public Timers<UUID> silences() {
    return silences;
  }

  /** Players hidden by Stealth; attacking ends it. */
  public Timers<UUID> stealth() {
    return stealth;
  }

  /** Players protected from fall damage after Leap until they land. */
  public Timers<UUID> featherFall() {
    return featherFall;
  }

  /** Players whose sky Dawn or Dusk shifted; reset when the timer ends. */
  public Timers<UUID> timeShifts() {
    return timeShifts;
  }

  public Wards wards() {
    return wards;
  }

  public Foci foci() {
    return foci;
  }

  /** False until Marks and focus bindings have loaded after a start. */
  public boolean ready() {
    return ready;
  }

  void markReady() {
    ready = true;
  }

  // Spells batch 2

  /** Lights following their casters (Glimmer). */
  public Wisps wisps() {
    return wisps;
  }

  /** Where each online player recently stood (Echo), sampled by the ticker. */
  public Trails trails() {
    return trails;
  }

  // Spells batch 3
  /**
   * Timed buffs hooked into damage (Thornskin, Flame Wreath, Hex), applied by {@code BuffListener};
   * grant one with {@link Buffs#grant}.
   */
  public Buffs buffs() {
    return buffs;
  }

  // Spells batch 4

  /**
   * Sanctuary zones: like wards, monsters are pushed out and cannot target anyone inside, and
   * players inside cannot hurt one another ({@code SanctuaryListener}).
   */
  public Wards sanctuaries() {
    return sanctuaries;
  }
}
