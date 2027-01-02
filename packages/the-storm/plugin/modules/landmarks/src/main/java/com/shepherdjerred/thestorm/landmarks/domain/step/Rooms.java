package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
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

  /** With several kinds of room, a building may lack one of them. */
  @Override
  public Set<String> spots() {
    return Set.of(MARK, Guards.SPOT);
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
}
