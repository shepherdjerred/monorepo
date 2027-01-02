package com.shepherdjerred.thestorm.sndbots.app;

import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.perception.SightCloud;
import com.shepherdjerred.thestorm.sndbots.domain.team.SlotDealer;
import java.util.List;
import java.util.Optional;

/**
 * The match a {@link ThinkLoop} thinks for.
 *
 * @param dealer positions the teams instead of the bomb playbook, if given
 */
record ThinkMatch(int generation, long seed, Scene scene, Optional<SlotDealer> dealer) {

  /** A match that begins on {@code nav} with no smoke in it. */
  static ThinkMatch begin(int generation, long seed, NavArtifact nav, Optional<SlotDealer> dealer) {
    return new ThinkMatch(generation, seed, new Scene(0, nav, List.of()), dealer);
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
    return new ThinkMatch(generation, seed, next, dealer);
  }

  /**
   * What the bots see the match through.
   *
   * @param revision counts the changes to {@code nav} and {@code clouds}
   */
  record Scene(long revision, NavArtifact nav, List<SightCloud> clouds) {}
}
