package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.Moves;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;

/** Makes the next few steps of a path again, on paper, to see whether they still can be. */
final class PathCheck {
  private static final double SLACK = 0.01;

  private final Workspace space;
  private final ShortRange.Ahead ahead;
  private int changes = Changes.NONE;
  private int placed;
  private int damage;

  PathCheck(Workspace space, ShortRange.Ahead ahead) {
    this.space = space;
    this.ahead = ahead;
  }

  Recheck run() {
    var from = ahead.from();
    var count = Math.min(ahead.count(), ahead.steps().size());
    for (var index = 0; index < count; index++) {
      var step = ahead.steps().get(index);
      var verdict = index == 0 && settling(from, step) ? Recheck.Verdict.HOLDS : check(from, step);
      if (verdict != Recheck.Verdict.HOLDS) return new Recheck(verdict, index);
      from = step.cell();
    }
    return new Recheck(Recheck.Verdict.HOLDS, count);
  }

  /**
   * A first step from where no step sets out, such as mid-air or the edge of a block: only its end
   * matters. A body just off the ground is in a cell steps do set out from, but is not standing in
   * it, so its step may be down into that same cell, or on foot to where the rules would jump.
   */
  private boolean settling(BlockPos from, Step step) {
    var cell = step.cell();
    if (!step.labour().isEmpty() || !space.footing.node(cell.x(), cell.y(), cell.z())) return false;
    if (cell.equals(from) || !space.footing.node(from.x(), from.y(), from.z())) return true;
    var hop = step.waypoint().hop();
    return (hop == Hop.WALK || hop == Hop.DROP) && reaches(from, cell);
  }

  private boolean reaches(BlockPos from, BlockPos cell) {
    var moves = space.rules.at(from.x(), from.y(), from.z()).all();
    for (var move = 0; move < moves.count(); move++)
      if (leadsTo(moves, move, cell) && harmless(moves, move)) return true;
    return false;
  }

  private boolean harmless(Moves moves, int move) {
    return damage + moves.damage(move) <= ahead.abilities().injury().most();
  }

  private static boolean leadsTo(Moves moves, int move, BlockPos cell) {
    return moves.x(move) == cell.x() && moves.y(move) == cell.y() && moves.z(move) == cell.z();
  }

  private Recheck.Verdict check(BlockPos from, Step step) {
    var works = space.works.at(from.x(), from.y(), from.z());
    var able = ahead.abilities().work();
    works.after(changes, able.map(BlockWork::blocks).orElse(0) - placed);
    for (var labour : step.labour())
      if (!done(works, labour) && able.filter(work -> redo(works, work, labour)).isEmpty())
        return Recheck.Verdict.BLOCKED;
    changes = works.newest();
    placed += works.placed();
    var moves = moves(from, step);
    var move = find(moves, step);
    if (move < 0 || !harmless(moves, move)) return Recheck.Verdict.BLOCKED;
    damage += moves.damage(move);
    var ticks = ahead.abilities().pace().ticks(moves, move) + works.ticks();
    return ticks > step.ticks() + SLACK ? Recheck.Verdict.DEARER : Recheck.Verdict.HOLDS;
  }

  /** Work already done costs nothing, and takes nothing to do it with. */
  private boolean done(Works works, Labour labour) {
    var cell = labour.cell();
    return labour.kind() == Labour.Kind.BREAK
        ? !works.blocked(cell.x(), cell.y(), cell.z())
        : space.footing.standable(cell.x(), cell.y(), cell.z());
  }

  private static boolean redo(Works works, BlockWork work, Labour labour) {
    var cell = labour.cell();
    return labour.kind() == Labour.Kind.BREAK
        ? works.dig(work, cell.x(), cell.y(), cell.z())
        : works.place(work, cell.x(), cell.y(), cell.z());
  }

  private Moves moves(BlockPos from, Step step) {
    var rules = space.rules.at(from.x(), from.y(), from.z());
    var cell = step.cell();
    if (step.labour().isEmpty() || cell.x() != from.x() || cell.z() != from.z()) return rules.all();
    return step.waypoint().hop() == Hop.DROP ? rules.down() : rules.hoist();
  }

  private static int find(Moves moves, Step step) {
    var cell = step.cell();
    for (var move = 0; move < moves.count(); move++)
      if (leadsTo(moves, move, cell) && moves.hop(move) == step.waypoint().hop()) return move;
    return -1;
  }
}
