package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockClassification;
import com.shepherdjerred.thestorm.sndbots.domain.map.Footing;
import com.shepherdjerred.thestorm.sndbots.domain.map.MoveRules;

/** The large arrays a thread searches in, and the movement rules reading them. */
final class Workspace {
  final Window window;
  final Footing footing;
  final MoveRules rules;
  final Changes changes;
  final Works works;

  Workspace(BlockClassification blocks) {
    window = new Window(blocks);
    footing = new Footing(window);
    rules = new MoveRules(footing);
    changes = new Changes(window);
    works = new Works(this);
  }

  void open(BlockClassification blocks, BlockPos around) {
    window.open(blocks, around);
    changes.clear();
  }
}
