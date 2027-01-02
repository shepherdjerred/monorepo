package com.shepherdjerred.thestorm.war.domain;

import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Predicate;

/**
 * Where one side can be told to be. Somebody may be in a chunk nobody can stand in, swimming or
 * halfway up a cliff, but nobody can be sent to one.
 */
record Footing(Side side, Roads roads) {

  /** {@code at}, or the nearest chunk of the side's own to stand in when nobody can there. */
  Optional<Tile> near(Tile at, Conquest conquest) {
    return near(at, conquest, tile -> conquest.holds(side, tile));
  }

  private Optional<Tile> near(Tile at, Conquest conquest, Predicate<Tile> wanted) {
    if (roads.standable(at)) return Optional.of(at);
    return conquest.tiles().stream()
        .filter(wanted)
        .filter(roads::standable)
        .min(Comparator.comparingDouble(at::away));
  }

  /**
   * {@code scene} with every player in a chunk their squad can be told to be in: theirs, or else
   * the nearest, the side's own if it has any. The squad itself goes wherever the player does.
   */
  Scene led(Scene scene) {
    var conquest = scene.conquest();
    var players = new LinkedHashMap<UUID, Tile>();
    for (var player : scene.players().entrySet()) {
      near(player.getValue(), conquest)
          .or(() -> near(player.getValue(), conquest, _ -> true))
          .ifPresent(at -> players.put(player.getKey(), at));
    }
    return new Scene(scene.war(), scene.standing(), scene.bots(), players);
  }
}
