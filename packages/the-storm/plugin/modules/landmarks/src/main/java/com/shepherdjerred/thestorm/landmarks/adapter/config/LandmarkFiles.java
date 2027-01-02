package com.shepherdjerred.thestorm.landmarks.adapter.config;

import com.fasterxml.jackson.annotation.JsonSubTypes;
import com.fasterxml.jackson.annotation.JsonTypeInfo;
import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.landmarks.domain.Checks;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksConfig;
import com.shepherdjerred.thestorm.landmarks.domain.loot.LootFile;
import com.shepherdjerred.thestorm.landmarks.domain.step.Boss;
import com.shepherdjerred.thestorm.landmarks.domain.step.Climb;
import com.shepherdjerred.thestorm.landmarks.domain.step.Crossing;
import com.shepherdjerred.thestorm.landmarks.domain.step.Dials;
import com.shepherdjerred.thestorm.landmarks.domain.step.Halls;
import com.shepherdjerred.thestorm.landmarks.domain.step.Landmark;
import com.shepherdjerred.thestorm.landmarks.domain.step.Rooms;
import com.shepherdjerred.thestorm.landmarks.domain.step.Step;
import com.shepherdjerred.thestorm.landmarks.domain.step.StormBoss;
import com.shepherdjerred.thestorm.landmarks.domain.step.Trait;
import com.shepherdjerred.thestorm.landmarks.domain.step.Waves;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** All the settings of the landmarks: {@code landmarks.json} and the files it names. */
public record LandmarkFiles(LandmarksConfig config, List<Landmark> landmarks, LootFile loot) {
  private static final Map<Class<?>, Class<?>> KINDS =
      Map.of(
          Step.class,
          StepKinds.class,
          Trait.class,
          TraitKinds.class,
          Boss.Move.class,
          MoveKinds.class);

  @JsonTypeInfo(use = JsonTypeInfo.Id.NAME, property = "step")
  @JsonSubTypes({
    @JsonSubTypes.Type(value = Boss.class, name = "boss"),
    @JsonSubTypes.Type(value = Climb.class, name = "climb"),
    @JsonSubTypes.Type(value = Crossing.class, name = "crossing"),
    @JsonSubTypes.Type(value = Dials.class, name = "dials"),
    @JsonSubTypes.Type(value = Halls.class, name = "halls"),
    @JsonSubTypes.Type(value = Rooms.class, name = "rooms"),
    @JsonSubTypes.Type(value = Waves.class, name = "waves"),
    @JsonSubTypes.Type(value = StormBoss.class, name = "storm")
  })
  private interface StepKinds {}

  @JsonTypeInfo(use = JsonTypeInfo.Id.NAME, property = "trait")
  @JsonSubTypes({
    @JsonSubTypes.Type(value = Trait.Plain.class, name = "plain"),
    @JsonSubTypes.Type(value = Trait.Rooting.class, name = "rooting"),
    @JsonSubTypes.Type(value = Trait.Barked.class, name = "barked"),
    @JsonSubTypes.Type(value = Trait.Mending.class, name = "mending"),
    @JsonSubTypes.Type(value = Trait.Brooding.class, name = "brooding")
  })
  private interface TraitKinds {}

  @JsonTypeInfo(use = JsonTypeInfo.Id.NAME, property = "move")
  @JsonSubTypes({
    @JsonSubTypes.Type(value = Boss.Rings.class, name = "rings"),
    @JsonSubTypes.Type(value = Boss.Shove.class, name = "shove"),
    @JsonSubTypes.Type(value = Boss.Freeze.class, name = "freeze"),
    @JsonSubTypes.Type(value = Boss.Call.class, name = "call")
  })
  private interface MoveKinds {}

  /** Reads and checks every file under {@code folder}, or throws naming what is wrong. */
  public static LandmarkFiles load(Path folder) {
    var config = ConfigFiles.load(folder.resolve("landmarks.json"), LandmarksConfig.class);
    var files = folder.resolve("landmarks");
    var landmarks =
        config.kinds().stream()
            .map(kind -> ConfigFiles.load(files.resolve(kind + ".json"), Landmark.class, KINDS))
            .toList();
    Checks.that(
        landmarks.stream().map(Landmark::kind).toList().equals(config.kinds()),
        "every landmark file must be for the kind it is named after");
    var loot = ConfigFiles.load(files.resolve("loot.json"), LootFile.class);
    Checks.that(
        loot.rewards().keySet().equals(Set.copyOf(config.kinds())),
        "loot.json must have a reward for exactly the landmarks in landmarks.json");
    return new LandmarkFiles(config, landmarks, loot);
  }
}
