package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.within;

import org.junit.jupiter.api.Test;

final class FlightTest {

  @Test
  void anArrowSlowsAndDrops() {
    var flight = new Flight(new Point(0, 64, 0), new Point(3, 0, 0));
    var first = flight.next();
    assertThat(first.at()).isEqualTo(new Point(3, 64, 0));
    assertThat(first.velocity().x()).isCloseTo(2.97, within(1e-9));
    assertThat(first.velocity().y()).isCloseTo(-0.05, within(1e-9));
    assertThat(first.next().at().y()).isCloseTo(63.95, within(1e-9));
  }

  @Test
  void aFullDrawFliesAboutFortyBlocksBeforeItFallsFive() {
    var flight = new Flight(new Point(0, 0, 0), new Point(3, 0, 0));
    while (flight.at().y() > -5) flight = flight.next();
    assertThat(flight.at().x()).isBetween(38.0, 44.0);
  }
}
