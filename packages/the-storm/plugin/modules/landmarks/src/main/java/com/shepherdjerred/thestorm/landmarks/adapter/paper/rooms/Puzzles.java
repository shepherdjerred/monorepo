package com.shepherdjerred.thestorm.landmarks.adapter.paper.rooms;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.puzzle.Echo;
import com.shepherdjerred.thestorm.landmarks.domain.puzzle.Marks;
import com.shepherdjerred.thestorm.landmarks.domain.puzzle.Riddle;
import com.shepherdjerred.thestorm.landmarks.domain.step.Rooms;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Deque;
import java.util.Random;

/** Sets the puzzles of a building. */
final class Puzzles {
  private final Rooms rules;
  private final Scene scene;
  private final Deque<String> riddles = new ArrayDeque<>();

  Puzzles(Rooms rules, Scene scene) {
    this.rules = rules;
    this.scene = scene;
  }

  Task set(Rooms.Task kind, Spot middle) {
    var puzzle = rules.rules().puzzle();
    var marks = new Marks(scene.spots().near(Rooms.MARK, middle, rules.reach()), puzzle.stand());
    return switch (kind) {
      case RIDDLE -> new RiddleTask(scene, middle, marks, this::riddle);
      case ECHO -> {
        var echo = new Echo(puzzle.notes(), marks.spots().size(), scene.random());
        yield new EchoTask(scene, marks, echo, puzzle.note());
      }
    };
  }

  /** None comes again before all have been asked. */
  private Riddle riddle() {
    if (riddles.isEmpty()) {
      var all = new ArrayList<>(LandmarksCopy.roomsRiddles());
      Collections.shuffle(all, Random.from(scene.random()));
      riddles.addAll(all);
    }
    return Riddle.parse(riddles.remove(), scene.random());
  }
}
