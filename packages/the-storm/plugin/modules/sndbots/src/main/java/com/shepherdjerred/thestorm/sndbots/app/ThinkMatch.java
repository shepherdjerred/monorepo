package com.shepherdjerred.thestorm.sndbots.app;

import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.perception.SightCloud;
import com.shepherdjerred.thestorm.sndbots.domain.team.Blackboard;
import com.shepherdjerred.thestorm.sndbots.domain.team.Strategy;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import java.util.List;

/**
 * The match a {@link ThinkLoop} thinks for.
 *
 * @param doctrine how its teams are led
 */
record ThinkMatch(int generation, long seed, Scene scene, Doctrine doctrine) {

  /** A match that begins on {@code nav} with no smoke in it. */
  static ThinkMatch begin(int generation, long seed, NavArtifact nav, Doctrine doctrine) {
    return new ThinkMatch(generation, seed, new Scene(0, nav, List.of()), doctrine);
  }

  /**
   * What {@code team} begins with. A bomb match is lost with its last bot; where teams are
   * positioned for something else, those who fall come back.
   */
  Blackboard board(TeamId team, Strategy strategy) {
    var board = Blackboard.open(team, strategy);
    return doctrine.dealer().isPresent() ? board.withReinforcements() : board;
  }

  long navigationRevision() {
    return scene.revision();
  }

  NavArtifact nav() {
    return scene.nav();
  }

  List<SightCloud> clouds() {
    return scene.clouds();
  }

  /** The same match as the next revision, seen through {@code observed}. */
  ThinkMatch withNav(NavArtifact observed) {
    return seen(new Scene(scene.revision() + 1, observed, scene.clouds()));
  }

  /** The same match as the next revision, with {@code observed} smoke in it. */
  ThinkMatch withClouds(List<SightCloud> observed) {
    return seen(new Scene(scene.revision() + 1, scene.nav(), observed));
  }

  private ThinkMatch seen(Scene next) {
    return new ThinkMatch(generation, seed, next, doctrine);
  }

  /**
   * What the bots see the match through.
   *
   * @param revision counts the changes to {@code nav} and {@code clouds}
   */
  record Scene(long revision, NavArtifact nav, List<SightCloud> clouds) {}
}
