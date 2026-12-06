package com.shepherdjerred.thestorm.world.domain;

/** A weather-grounded bark and one rotating fact from the recovered Storm history. */
public final class AmbientRumor {

  private AmbientRumor() {}

  /** The real Pacific date selects a stable memory; weather comes from the current main world. */
  public static String atSpawn(long epochDay, boolean storming, boolean thundering) {
    var weather =
        thundering
            ? WorldCopy.ambientWeatherThunder()
            : storming ? WorldCopy.ambientWeatherRain() : WorldCopy.ambientWeatherClear();
    var memories = WorldCopy.ambientMemories();
    var memory = memories.get(Math.floorMod(epochDay, memories.size()));
    return WorldCopy.ambientRumor(weather, memory);
  }
}
