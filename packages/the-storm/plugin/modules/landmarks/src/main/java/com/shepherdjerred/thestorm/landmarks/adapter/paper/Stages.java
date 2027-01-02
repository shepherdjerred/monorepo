package com.shepherdjerred.thestorm.landmarks.adapter.paper;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.boss.BossStage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.fight.ClimbStage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.fight.CrossingStage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.fight.StormStage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.fight.WavesStage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.rooms.RoomsStage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Stage;
import com.shepherdjerred.thestorm.landmarks.domain.step.Boss;
import com.shepherdjerred.thestorm.landmarks.domain.step.Climb;
import com.shepherdjerred.thestorm.landmarks.domain.step.Crossing;
import com.shepherdjerred.thestorm.landmarks.domain.step.Dials;
import com.shepherdjerred.thestorm.landmarks.domain.step.Halls;
import com.shepherdjerred.thestorm.landmarks.domain.step.Rooms;
import com.shepherdjerred.thestorm.landmarks.domain.step.Step;
import com.shepherdjerred.thestorm.landmarks.domain.step.StormBoss;
import com.shepherdjerred.thestorm.landmarks.domain.step.Waves;

/** Which stage runs which kind of step. */
final class Stages {

  private Stages() {}

  static Stage of(Step step, Scene scene) {
    return switch (step) {
      case Boss boss -> new BossStage(boss, scene);
      case Climb climb -> new ClimbStage(climb, scene);
      case Crossing crossing -> new CrossingStage(crossing, scene);
      case Dials dials -> RoomsStage.of(dials, scene);
      case Halls halls -> RoomsStage.of(halls, scene);
      case Rooms rooms -> RoomsStage.of(rooms, scene);
      case Waves waves -> new WavesStage(waves, scene);
      case StormBoss storm -> new StormStage(storm, scene);
    };
  }
}
