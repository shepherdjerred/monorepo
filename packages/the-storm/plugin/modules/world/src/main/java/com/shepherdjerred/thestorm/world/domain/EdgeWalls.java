package com.shepherdjerred.thestorm.world.domain;

import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

/**
 * Which vanilla wall each player near a circular edge sees. A player within {@link #SHOW} blocks of
 * the edge gets a {@link CircleEdge#wall corner wall}. It is replaced once it would move by {@link
 * #RESEND} blocks, or by a quarter of the player's distance from the edge when that is more, and
 * cleared past {@link #HIDE}, so players away from the edge cost nothing. A wall left in place is
 * still inside the disc, so replacing it late only stops a player early.
 */
public final class EdgeWalls {

  /** Blocks from the edge at which the wall appears. */
  public static final double SHOW = 48;

  /** Blocks from the edge at which a shown wall is cleared; above {@link #SHOW} to avoid churn. */
  public static final double HIDE = 64;

  /** How far a wall's center must move before it is sent again. */
  public static final double RESEND = 0.5;

  /** Half a player's width plus slack, so the corner never cuts through their body. */
  public static final double CLEARANCE = 0.35;

  /** What to send a player. */
  public sealed interface Change permits Show, Clear {}

  /**
   * Show this wall in place of the world's border.
   *
   * @param wall the square to show
   */
  public record Show(CircleEdge.Wall wall) implements Change {}

  /** Restore the world's own border. */
  public record Clear() implements Change {}

  private final Map<UUID, CircleEdge.Wall> shown = new HashMap<>();

  /** The change, if any, for {@code player} now at ({@code x}, {@code z}) beside {@code edge}. */
  public Optional<Change> at(UUID player, Optional<CircleEdge> edge, double x, double z) {
    var previous = shown.get(player);
    var near =
        edge.filter(circle -> circle.distanceToEdge(x, z) <= (previous == null ? SHOW : HIDE));
    if (near.isEmpty()) {
      return previous == null ? Optional.empty() : Optional.of(clear(player));
    }
    var circle = near.get();
    var wall = circle.wall(x, z, CLEARANCE);
    var threshold = Math.max(RESEND, circle.distanceToEdge(x, z) / 4);
    if (previous != null
        && Math.abs(previous.centerX() - wall.centerX()) < threshold
        && Math.abs(previous.centerZ() - wall.centerZ()) < threshold
        && previous.size() == wall.size()) {
      return Optional.empty();
    }
    shown.put(player, wall);
    return Optional.of(new Show(wall));
  }

  /**
   * Like {@link #at}, after the client may have been sent another border (a teleport, world change
   * or respawn): a wall is always resent, and a wall no longer wanted is always cleared.
   */
  public Optional<Change> reset(UUID player, Optional<CircleEdge> edge, double x, double z) {
    var had = shown.remove(player) != null;
    var change = at(player, edge, x, z);
    if (change.isEmpty() && had) {
      return Optional.of(new Clear());
    }
    return change;
  }

  /** Drops what was shown to a player who left. */
  public void forget(UUID player) {
    shown.remove(player);
  }

  private Clear clear(UUID player) {
    shown.remove(player);
    return new Clear();
  }
}
