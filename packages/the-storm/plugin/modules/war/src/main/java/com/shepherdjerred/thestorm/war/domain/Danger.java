package com.shepherdjerred.thestorm.war.domain;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Where it has lately gone badly for a side's automatons, and where the enemy has been. What
 * happened a while ago counts for less, and somebody passing through for next to nothing.
 */
final class Danger {

  private static final double HALF_LIFE_SECONDS = 20;
  private static final double CROWD_HALF_LIFE_SECONDS = 5;
  private static final double FORGOTTEN = 0.05;

  private final Map<Tile, Double> scores = new HashMap<>();
  private final Map<Tile, Double> crowds = new HashMap<>();
  private Map<UUID, Tile> last = Map.of();
  private boolean watching;

  /** Takes note of what has changed in {@code scene} since the last look, {@code seconds} ago. */
  void watch(Scene scene, Side enemy, double seconds) {
    crowd(scene, enemy, watching ? Math.pow(0.5, seconds / CROWD_HALF_LIFE_SECONDS) : 0);
    watching = true;
    var bots = scene.bots();
    var left = Math.pow(0.5, seconds / HALF_LIFE_SECONDS);
    scores.replaceAll((tile, score) -> score * left);
    scores.values().removeIf(score -> score < FORGOTTEN);
    last.forEach((bot, tile) -> {
      if (!bots.containsKey(bot)) scores.merge(tile, 1.0, Double::sum);
    });
    last = Map.copyOf(bots);
  }

  private void crowd(Scene scene, Side enemy, double left) {
    crowds.replaceAll((tile, count) -> count * left);
    scene
        .standing()
        .forEach((tile, count) -> crowds.merge(tile, count.of(enemy) * (1 - left), Double::sum));
    crowds.values().removeIf(count -> count < FORGOTTEN);
  }

  /** Has {@code tile} count as if {@code deaths} had happened there. */
  void blame(Tile tile, double deaths) {
    scores.merge(tile, deaths, Double::sum);
  }

  /** How many of the enemy have been in {@code tile}, on the whole, these last seconds. */
  double crowd(Tile tile) {
    return crowds.getOrDefault(tile, 0.0);
  }

  /** About how many died in {@code tile} lately. */
  double of(Tile tile) {
    return scores.getOrDefault(tile, 0.0);
  }
}
