package com.shepherdjerred.thestorm.stats.domain;

import java.util.Locale;
import java.util.Optional;

/**
 * Mirrors the two Minecraft 26.x rules that disconnect a player with "Invalid move player packet
 * received", so a diagnostic can name which one a client broke and what it sent.
 *
 * <p>The server rejects a move packet whose position holds NaN or whose rotation is not finite, and
 * a second position-bearing move packet before the client's tick-end packet. One guard tracks one
 * connection and is used from that connection's network thread only.
 */
public final class MovePacketGuard {

  /** Which server rule a packet would break. */
  public enum Kind {
    NON_FINITE_POSITION,
    NON_FINITE_ROTATION,
    DUPLICATE_POSITION_IN_TICK,
    NON_FINITE_VEHICLE;

    public String wire() {
      return name().toLowerCase(Locale.ROOT);
    }
  }

  /** A decoded move packet: absent position or rotation fields are not checked. */
  public record Move(
      String packet,
      boolean hasPosition,
      boolean hasRotation,
      double x,
      double y,
      double z,
      float yaw,
      float pitch,
      boolean onGround) {}

  /** A packet that breaks a server rule, with the values the client sent. */
  public record Anomaly(Kind kind, Move move, int positionsThisTick) {

    /** A bounded one-line description for logs and kick evidence. */
    public String describe() {
      var text = new StringBuilder(160);
      text.append(kind.wire()).append(" packet=").append(move.packet());
      if (move.hasPosition()) {
        text.append(" pos=")
            .append(number(move.x()))
            .append(',')
            .append(number(move.y()))
            .append(',')
            .append(number(move.z()));
      }
      if (move.hasRotation()) {
        text.append(" rot=").append(number(move.yaw())).append(',').append(number(move.pitch()));
      }
      text.append(" onGround=").append(move.onGround());
      if (kind == Kind.DUPLICATE_POSITION_IN_TICK) {
        text.append(" positionsThisTick=").append(positionsThisTick);
      }
      return text.toString();
    }
  }

  private boolean tickEndSeen;
  private int positionsThisTick;

  /** Records a player move packet and reports the first rule it breaks, if any. */
  public Optional<Anomaly> onMove(Move move) {
    if (move.hasPosition()
        && (Double.isNaN(move.x()) || Double.isNaN(move.y()) || Double.isNaN(move.z()))) {
      return Optional.of(new Anomaly(Kind.NON_FINITE_POSITION, move, positionsThisTick));
    }
    if (move.hasRotation() && (!Float.isFinite(move.yaw()) || !Float.isFinite(move.pitch()))) {
      return Optional.of(new Anomaly(Kind.NON_FINITE_ROTATION, move, positionsThisTick));
    }
    if (!move.hasPosition()) {
      return Optional.empty();
    }
    positionsThisTick++;
    // Clients without tick-end packets cannot break the per-tick rule as the server sees it.
    if (tickEndSeen && positionsThisTick > 1) {
      return Optional.of(new Anomaly(Kind.DUPLICATE_POSITION_IN_TICK, move, positionsThisTick));
    }
    return Optional.empty();
  }

  /** Records a vehicle move packet, which the server checks with the same value rule. */
  public Optional<Anomaly> onVehicleMove(Move move) {
    if (Double.isNaN(move.x())
        || Double.isNaN(move.y())
        || Double.isNaN(move.z())
        || !Float.isFinite(move.yaw())
        || !Float.isFinite(move.pitch())) {
      return Optional.of(new Anomaly(Kind.NON_FINITE_VEHICLE, move, positionsThisTick));
    }
    return Optional.empty();
  }

  /** Records the client's tick-end packet, which opens the next tick's position allowance. */
  public void onTickEnd() {
    tickEndSeen = true;
    positionsThisTick = 0;
  }

  private static String number(double value) {
    if (!Double.isFinite(value)) {
      return Double.toString(value);
    }
    return String.format(Locale.ROOT, "%.3f", value);
  }
}
