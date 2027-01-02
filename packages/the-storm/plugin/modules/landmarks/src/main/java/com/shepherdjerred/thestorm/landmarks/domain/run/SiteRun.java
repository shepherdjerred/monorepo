package com.shepherdjerred.thestorm.landmarks.domain.run;

import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.jspecify.annotations.Nullable;

/**
 * The event of one site: start, steps, reward, rest. It starts when a player comes near, takes in
 * everyone who enters until the boss appears, and starts over once nobody who takes part has been
 * inside for a while. Main thread only.
 */
public final class SiteRun {

  public enum Phase {
    /** Waiting for somebody to come. */
    READY,
    RUNNING,
    /** Won a short while ago. */
    RESTING
  }

  private final RunRules rules;
  private final Set<UUID> members = new LinkedHashSet<>();
  private final Set<UUID> fallen = new LinkedHashSet<>();
  private final Set<UUID> late = new LinkedHashSet<>();
  private Phase phase;
  private Instant ready;
  private Set<UUID> inside = Set.of();
  private int step;
  private boolean closed;
  private @Nullable Instant emptySince;

  /**
   * Starts as a site that is waiting for players.
   *
   * @param ready when it can next be played, which is in the past for a site nobody has won lately
   */
  public SiteRun(RunRules rules, Instant ready) {
    this.rules = rules;
    this.ready = ready;
    phase = Phase.RESTING;
  }

  public Phase phase() {
    return phase;
  }

  /** When it can be played again, while it rests. */
  public Instant ready() {
    return ready;
  }

  /** The step in progress; 0 is the first. */
  public int step() {
    return step;
  }

  /** Everyone who takes part, including those who are dead or outside. */
  public Set<UUID> members() {
    return Set.copyOf(members);
  }

  /** Those who take part and are alive inside, as of the last look. */
  public Set<UUID> fighting() {
    return members.stream().filter(inside::contains).collect(Collectors.toUnmodifiableSet());
  }

  /** Takes note of who is where. Call several times a second. */
  public List<Change> look(Presence who, Instant now) {
    inside = who.inside();
    var changes = new ArrayList<Change>();
    if (phase == Phase.RESTING && !now.isBefore(ready)) phase = Phase.READY;
    if (phase == Phase.READY && !who.starting().isEmpty()) {
      begin();
      changes.add(new Change.Started());
      admit(changes);
      changes.add(new Change.StepBegan(0));
      return List.copyOf(changes);
    }
    if (phase != Phase.RUNNING) return List.of();
    admit(changes);
    if (!fighting().isEmpty()) {
      emptySince = null;
    } else if (emptySince == null) {
      emptySince = now;
    } else if (!now.isBefore(emptySince.plus(rules.empty()))) {
      phase = Phase.READY;
      changes.add(new Change.Abandoned());
    }
    return List.copyOf(changes);
  }

  private void begin() {
    phase = Phase.RUNNING;
    step = 0;
    closed = false;
    emptySince = null;
    members.clear();
    fallen.clear();
    late.clear();
  }

  private void admit(List<Change> changes) {
    for (var player : inside) {
      fallen.remove(player);
      if (members.contains(player)) continue;
      if (!closed) {
        members.add(player);
        changes.add(new Change.Joined(player));
      } else if (late.add(player)) {
        changes.add(new Change.TooLate(player));
      }
    }
  }

  /** The boss has appeared: nobody else can take part in this run. */
  public void close() {
    if (phase == Phase.RUNNING) closed = true;
  }

  /** A player died. They still earn the reward if the others win this step. */
  public void fell(UUID player) {
    if (phase == Phase.RUNNING && members.contains(player)) fallen.add(player);
  }

  /** The step in progress is done. */
  public List<Change> stepDone(Instant now) {
    if (phase != Phase.RUNNING) return List.of();
    if (step + 1 < rules.steps()) {
      step++;
      fallen.clear();
      return List.of(new Change.StepBegan(step));
    }
    var winners = new LinkedHashSet<>(fighting());
    winners.addAll(fallen);
    phase = Phase.RESTING;
    ready = now.plus(rules.rest());
    return List.of(new Change.Won(winners, ready));
  }
}
