package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class DeploymentTest {

  private static final Roads FLAT =
      (from, to) -> 16.0 * (Math.abs(from.x() - to.x()) + Math.abs(from.z() - to.z()));

  private static Conquest field() {
    var tiles = new ArrayList<Tile>();
    for (var x = 0; x < 6; x++) {
      for (var z = 0; z < 6; z++) tiles.add(new Tile(x, z));
    }
    return new Conquest(tiles, tiles.stream().filter(tile -> tile.x() == 0).toList(), 20, 0.5);
  }

  private static void take(Conquest conquest, int column) {
    var standing = new HashMap<Tile, Headcount>();
    for (var z = 0; z < 6; z++) standing.put(new Tile(column, z), new Headcount(1, 0));
    conquest.advance(standing, 20);
  }

  @Test
  void everyAutomatonIsPostedOnGroundItsSideCanUse() {
    for (var columns = 0; columns < 4; columns++) {
      var conquest = field();
      for (var x = 0; x < columns; x++) take(conquest, x);
      for (var side : Side.values()) {
        for (var bots = 1; bots <= 20; bots++) {
          var posts = new Deployment(side, FLAT).plan(conquest, Map.of(), bots);
          assertThat(posts.stream().mapToInt(Deployment.Post::bots).sum()).isBetween(1, bots);
          assertThat(posts)
              .allSatisfy(post -> {
                assertThat(post.bots()).isPositive();
                assertThat(
                        post.assault()
                            ? conquest.open(side, post.tile())
                            : conquest.holds(side, post.tile()))
                    .isTrue();
              });
        }
      }
    }
  }

  @Test
  void attackersOpenWithAnAssault() {
    var posts = new Deployment(Side.ATTACKERS, FLAT).plan(field(), Map.of(), 10);
    assertThat(posts).allMatch(Deployment.Post::assault);
  }

  @Test
  void defendersGoToGroundThatIsBeingLostFirst() {
    var conquest = field();
    var tile = new Tile(0, 4);
    var standing = Map.of(tile, new Headcount(5, 0));
    conquest.advance(standing, 5);
    var first = new Deployment(Side.DEFENDERS, FLAT).plan(conquest, standing, 10).getFirst();
    assertThat(first).isEqualTo(new Deployment.Post(tile, 5, false));
  }

  @Test
  void chunksThatAreALongClimbAwayAreLeftForLast() {
    var hill = new Tile(0, 2);
    Roads hilly = (from, to) -> to.equals(hill) ? 300 : FLAT.walk(from, to);
    var standing = Map.of(new Tile(-1, 2), new Headcount(8, 0));
    assertThat(new Deployment(Side.ATTACKERS, FLAT).plan(field(), standing, 6))
        .extracting(Deployment.Post::tile)
        .contains(hill);
    assertThat(new Deployment(Side.ATTACKERS, hilly).plan(field(), standing, 6))
        .extracting(Deployment.Post::tile)
        .doesNotContain(hill);
  }

  @Test
  void groundNobodyCanWalkToIsTheLastChoice() {
    var island = new Tile(0, 2);
    Roads cut =
        (from, to) ->
            to.equals(island) || from.equals(island)
                ? Double.POSITIVE_INFINITY
                : FLAT.walk(from, to);
    var standing = Map.of(new Tile(-1, 2), new Headcount(8, 0));
    assertThat(new Deployment(Side.ATTACKERS, cut).plan(field(), standing, 6))
        .extracting(Deployment.Post::tile)
        .doesNotContain(island);

    Roads none = (from, to) -> Double.POSITIVE_INFINITY;
    var way = new Muster.Way(2, none);
    assertThat(Muster.ground(field(), Side.DEFENDERS, Map.of(), way)).isEmpty();
  }

  @Test
  void pairsTakeEmptyChunksAndBiggerSquadsContestedOnes() {
    var conquest = field();
    var deployment = new Deployment(Side.ATTACKERS, FLAT);
    var opening = deployment.plan(conquest, Map.of(), 8);
    assertThat(opening).extracting(Deployment.Post::bots).contains(2);
    var contested = opening.getFirst().tile();
    var standing = Map.of(contested, new Headcount(2, 2));
    conquest.advance(standing, 1);
    assertThat(deployment.plan(conquest, standing, 8))
        .anySatisfy(post -> {
          assertThat(post.tile()).isEqualTo(contested);
          assertThat(post.bots()).isGreaterThanOrEqualTo(4);
        });
  }

  @Test
  void aShareGoesAlongWithThePlayersAndTheRestFightOn() {
    var player = new Tile(3, 3);
    var deployment = new Deployment(Side.ATTACKERS, FLAT);
    var posts = deployment.plan(field(), Map.of(), 10, List.of(player));
    assertThat(posts.getFirst()).isEqualTo(new Deployment.Post(player, 4, true));
    assertThat(posts.stream().mapToInt(Deployment.Post::bots).sum()).isBetween(5, 10);
    assertThat(deployment.plan(field(), Map.of(), 1, List.of(player))).hasSize(1);
    assertThat(deployment.plan(field(), Map.of(), 10, List.of()))
        .extracting(Deployment.Post::tile)
        .doesNotContain(player);
  }

  @Test
  void reinforcementsJoinBehindTheFrontOrFromTheBase() {
    var conquest = field();
    assertThat(Muster.ground(conquest, Side.ATTACKERS, Map.of(), new Muster.Way(1, FLAT)))
        .isEmpty();
    assertThat(
            Muster.ground(conquest, Side.DEFENDERS, Map.of(), new Muster.Way(2, FLAT)).map(Tile::x))
        .contains(2);
    for (var x = 0; x < 3; x++) take(conquest, x);
    assertThat(
            Muster.ground(conquest, Side.ATTACKERS, Map.of(), new Muster.Way(1, FLAT)).map(Tile::x))
        .contains(1);
    assertThat(
            Muster.ground(conquest, Side.DEFENDERS, Map.of(), new Muster.Way(2, FLAT)).map(Tile::x))
        .contains(5);
    var raided = new HashMap<Tile, Headcount>();
    for (var z = 0; z < 6; z++) {
      raided.put(new Tile(0, z), new Headcount(0, 1));
      raided.put(new Tile(5, z), new Headcount(1, 0));
    }
    assertThat(Muster.ground(conquest, Side.ATTACKERS, raided, new Muster.Way(1, FLAT))).isEmpty();
    assertThat(Muster.ground(conquest, Side.DEFENDERS, raided, new Muster.Way(2, FLAT))).isEmpty();
  }

  @Test
  void reinforcementsAvoidALongClimbToTheFront() {
    var hill = new Tile(2, 0);
    Roads hilly = (from, to) -> from.equals(hill) ? 300 : FLAT.walk(from, to);
    assertThat(Muster.ground(field(), Side.DEFENDERS, Map.of(), new Muster.Way(2, FLAT)))
        .contains(hill);
    assertThat(Muster.ground(field(), Side.DEFENDERS, Map.of(), new Muster.Way(2, hilly)))
        .contains(new Tile(2, 1));
  }

  @Test
  void mixedGearIsNeverHandedOutAsSuch() {
    assertThat(List.of(0, 1, 2, 3, 4, 5, 6))
        .allSatisfy(number -> assertThat(Gear.MIXED.of(number)).isNotEqualTo(Gear.MIXED));
  }
}
