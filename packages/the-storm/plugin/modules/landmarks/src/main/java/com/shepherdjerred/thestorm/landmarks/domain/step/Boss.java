package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import java.time.Duration;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Defeat one boss that has a few moves, each announced before it lands. */
public record Boss(String id, Ground ground, Foe foe, List<Move> moves) implements Step {
  public Boss {
    moves = List.copyOf(moves);
    Checks.that(!moves.isEmpty(), "a boss needs a move");
  }

  @Override
  public Set<String> spots() {
    var needed = new HashSet<String>();
    needed.add(ground.centre());
    for (var move : moves) needed.addAll(move.spots());
    return Set.copyOf(needed);
  }

  /**
   * What it is.
   *
   * @param name its id in the copy file
   * @param entity its Bukkit entity type
   * @param wears the block on its head, or {@code AIR}
   */
  public record Foe(String name, String entity, String wears, Body body) {}

  /** One thing it does again and again. */
  public sealed interface Move {

    Duration every();

    /** The spots it needs in the building. */
    default Set<String> spots() {
      return Set.of();
    }
  }

  /**
   * Rings under every player, and some more around them. Each is struck a moment later.
   *
   * @param more how many rings besides those under players
   */
  public record Rings(Duration every, Duration warning, int more, Blow blow) implements Move {
    public Rings {
      Checks.positive("warning", warning);
      Checks.that(every.compareTo(warning) > 0, "a ring must be struck before the next is shown");
      Checks.that(more >= 0 && more <= 30, "more must be 0 to 30: " + more);
    }
  }

  /**
   * Throws everybody near it back.
   *
   * @param radius who it reaches
   * @param push speed, in blocks a tick
   */
  public record Shove(Duration every, Duration warning, double radius, double push)
      implements Move {
    public Shove {
      Checks.positive("every", every);
      Checks.positive("warning", warning);
      Checks.positive("radius", radius);
      Checks.that(push > 0 && push <= 2, "push must be above 0 and at most 2: " + push);
    }
  }

  /**
   * Cold that takes a share of the full health of everybody in the room who is not near a shelter.
   * It hurts badly, but never kills somebody who was well.
   *
   * @param share of a player's full health
   * @param shelter the spots where it does nothing
   */
  public record Freeze(Duration every, Duration warning, double share, Near shelter)
      implements Move {
    public Freeze {
      Checks.positive("warning", warning);
      Checks.that(every.compareTo(warning) > 0, "the cold must come before the next is announced");
      Checks.that(share > 0 && share < 1, "the cold must leave a healthy player alive: " + share);
    }

    @Override
    public Set<String> spots() {
      return Set.of(shelter.spot());
    }
  }

  /**
   * Calls its guards. They come at once when the fight begins.
   *
   * @param from the spots they come from
   * @param shields whether nothing hurts the boss while one of them lives
   */
  public record Call(Duration every, String from, boolean shields, Guards guards) implements Move {
    public Call {
      Checks.positive("every", every);
    }

    @Override
    public Set<String> spots() {
      return Set.of(from);
    }
  }
}
