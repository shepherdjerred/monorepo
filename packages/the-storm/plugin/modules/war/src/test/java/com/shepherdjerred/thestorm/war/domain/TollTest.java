package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.stream.DoubleStream;
import org.junit.jupiter.api.Test;

final class TollTest {

  @Test
  void onlyThoseInReachCount() {
    var toll = Toll.of(6, DoubleStream.of(1, 6, 6.1), DoubleStream.of(2, 40));
    assertThat(toll).isEqualTo(new Toll(2, 1));
  }

  @Test
  void anAutomatonNeverTradesMoreFriendsThanFoes() {
    assertThat(new Toll(2, 1).worthIt()).isFalse();
    assertThat(new Toll(1, 0).worthIt()).isFalse();
    assertThat(new Toll(1, 1).worthIt()).isTrue();
    assertThat(new Toll(1, 3).worthIt()).isTrue();
    assertThat(new Toll(0, 0).worthIt()).isTrue();
  }

  @Test
  void anAutomatonNeverBlowsUpBesideAPlayerItFightsFor() {
    var toll = new Toll(1, 5);
    assertThat(toll.among(8, DoubleStream.of(8.1)).worthIt()).isTrue();
    assertThat(toll.among(8, DoubleStream.of(20, 7)).worthIt()).isFalse();
  }
}
