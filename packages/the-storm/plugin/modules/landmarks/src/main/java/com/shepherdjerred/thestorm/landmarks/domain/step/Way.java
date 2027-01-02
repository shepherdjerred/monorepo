package com.shepherdjerred.thestorm.landmarks.domain.step;

import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import java.util.BitSet;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/** Which stretches of a way each player has walked, so that nobody can fly to its end. */
public final class Way {
  private final Spot from;
  private final Spot to;
  private final int stretches;
  private final Map<UUID, BitSet> walked = new HashMap<>();

  public Way(Spot from, Spot to, int stretches) {
    this.from = from;
    this.to = to;
    this.stretches = stretches;
  }

  /** Notes that a player has solid ground under their feet here. */
  public void step(UUID player, Spot at) {
    walked.computeIfAbsent(player, _ -> new BitSet(stretches)).set(stretch(at));
  }

  /** The stretch beside a place, from 0. Before the start is the first, past the end the last. */
  int stretch(Spot at) {
    var dx = to.x() - from.x();
    var dz = to.z() - from.z();
    var along = (at.x() - from.x()) * dx + (at.z() - from.z()) * dz;
    var share = along / (dx * dx + dz * dz);
    return Math.clamp((long) Math.floor(share * stretches), 0, stretches - 1);
  }

  public int walked(UUID player) {
    var mine = walked.get(player);
    return mine == null ? 0 : mine.cardinality();
  }

  public boolean whole(UUID player) {
    return walked(player) == stretches;
  }

  /** One block across the way, to the left of somebody who walks it, or to the right. */
  public Spot across(boolean left) {
    var far = from.flat(to);
    var side = left ? 1 : -1;
    return new Spot(side * (to.z() - from.z()) / far, 0, -side * (to.x() - from.x()) / far);
  }
}
