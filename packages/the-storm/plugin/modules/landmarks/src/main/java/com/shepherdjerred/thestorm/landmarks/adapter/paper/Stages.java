package com.shepherdjerred.thestorm.landmarks.adapter.paper;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.fight.ClimbStage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.fight.StormStage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.fight.WavesStage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Stage;
import com.shepherdjerred.thestorm.landmarks.domain.step.Climb;
import com.shepherdjerred.thestorm.landmarks.domain.step.Step;
import com.shepherdjerred.thestorm.landmarks.domain.step.StormBoss;
import com.shepherdjerred.thestorm.landmarks.domain.step.Waves;

/** Which stage runs which kind of step. */
final class Stages {

  private Stages() {}

  static Stage of(Step step, Scene scene) {
    return switch (step) {
      case Climb climb -> new ClimbStage(climb, scene);
      case Waves waves -> new WavesStage(waves, scene);
      case StormBoss storm -> new StormStage(storm, scene);
    };
  }
}
