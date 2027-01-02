package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Finish the task of every room, in any order.
 *
 * @param tasks which rooms of the building belong to this step
 * @param reach how far each room reaches from its middle
 */
public record Rooms(String id, List<Task> tasks, Reach reach, Rules rules) implements Step {
  /** Spots that answer a riddle or ring a note when somebody stands on them. */
  public static final String MARK = "mark";

  /** Spots where the guards of a room appear. */
  public static final String GUARD = "guard";

  /** What has to be done in a room. */
  public enum Task {
    /** Stand on the right one of four answers. */
    RIDDLE("riddle"),
    /** Repeat the notes that the marks play. */
    ECHO("echo");

    private final String spot;

    Task(String spot) {
      this.spot = spot;
    }

    /** The spot in the middle of such a room. */
    public String spot() {
      return spot;
    }
  }

  public Rooms {
    tasks = List.copyOf(tasks);
    Checks.that(!tasks.isEmpty(), "rooms need a task");
    Checks.that(new HashSet<>(tasks).size() == tasks.size(), "a task is listed twice");
  }

  /** Every building has a guard and a mark, but not every one has each kind of room. */
  @Override
  public Set<String> spots() {
    return Set.of(MARK, GUARD);
  }

  public record Rules(Puzzle puzzle, Guards guards) {}

  /**
   * How a player answers.
   *
   * @param stand how long somebody must stand on a mark before it counts
   * @param note how long each note of an echo lights up
   * @param notes how many notes each round of an echo has
   */
  public record Puzzle(Duration stand, Duration note, List<Integer> notes) {
    public Puzzle {
      notes = List.copyOf(notes);
      Checks.positive("stand", stand);
      Checks.positive("note", note);
      Checks.that(!notes.isEmpty(), "an echo needs a round");
      for (var count : notes) {
        Checks.that(count >= 2 && count <= 8, "a round has 2 to 8 notes: " + count);
      }
    }
  }

  /**
   * Who comes when an answer is wrong.
   *
   * @param wake how many of each, for one player
   */
  public record Guards(Map<String, MobSpec> mobs, Map<String, Integer> wake) {
    public Guards {
      mobs = Map.copyOf(mobs);
      wake = Map.copyOf(wake);
      Checks.that(!wake.isEmpty(), "somebody has to guard the rooms");
      for (var one : wake.entrySet()) {
        Checks.that(mobs.containsKey(one.getKey()), "no mob is called " + one.getKey());
        var count = one.getValue();
        Checks.that(count >= 1 && count <= 8, "count must be 1 to 8: " + count);
      }
    }
  }
}
