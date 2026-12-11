package com.shepherdjerred.thestorm.spells.domain.projectile;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class FlightsTest {

  private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
  private static final UUID CASTER = UUID.fromString("00000000-0000-4000-8000-000000000001");
  private static final UUID STONE = UUID.fromString("00000000-0000-4000-8000-00000000000a");
  private static final UUID FIRE = UUID.fromString("00000000-0000-4000-8000-00000000000b");

  private final Flights flights = new Flights();

  @Test
  void aProjectileLandsOnceAndKeepsItsCaster() {
    flights.launch(new Flights.Flight(STONE, CASTER, SpellKind.PEBBLE, NOW.plusSeconds(4)));

    assertThat(flights.of(STONE)).map(Flights.Flight::caster).contains(CASTER);
    assertThat(flights.land(STONE)).map(Flights.Flight::kind).contains(SpellKind.PEBBLE);
    assertThat(flights.land(STONE)).isEmpty();
    assertThat(flights.of(STONE)).isEmpty();
  }

  @Test
  void projectilesVanishWhenTheirTimeRunsOutOrTheServerStops() {
    flights.launch(new Flights.Flight(STONE, CASTER, SpellKind.PEBBLE, NOW.plusSeconds(4)));
    flights.launch(new Flights.Flight(FIRE, CASTER, SpellKind.EMBER, NOW.plusSeconds(8)));

    assertThat(flights.expire(NOW.plusSeconds(4)))
        .extracting(Flights.Flight::projectile)
        .containsExactly(STONE);
    assertThat(flights.all()).extracting(Flights.Flight::projectile).containsExactly(FIRE);
    assertThat(flights.clear()).extracting(Flights.Flight::projectile).containsExactly(FIRE);
    assertThat(flights.all()).isEmpty();
  }

  @Test
  void anUnknownProjectileIsNotASpell() {
    assertThat(flights.of(STONE)).isEmpty();
    assertThat(flights.land(STONE)).isEmpty();
  }
}
