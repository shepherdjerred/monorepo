package com.shepherdjerred.thestorm.spells.domain.projectile;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Held projectiles: held once, released once, and their flight survives a crash as a marker. */
final class SuspensionsTest {

  private static final Instant NOW = Instant.parse("2026-01-01T00:00:00Z");
  private static final UUID ARROW = UUID.randomUUID();
  private static final UUID CASTER = UUID.randomUUID();

  private final Suspensions.Flight flight =
      new Suspensions.Flight(new Vec3(1.25, -0.5, 0.125), true, Vec3.ZERO);

  @Test
  void aFlightSurvivesItsMarker() {
    var fireball = new Suspensions.Flight(new Vec3(0.1, 0, -0.2), false, new Vec3(0.05, 0, -0.05));

    assertThat(Suspensions.Flight.decode(flight.encode())).contains(flight);
    assertThat(Suspensions.Flight.decode(fireball.encode())).contains(fireball);
  }

  @Test
  void aMarkerItDidNotWriteIsNotAFlight() {
    assertThat(Suspensions.Flight.decode("")).isEmpty();
    assertThat(Suspensions.Flight.decode("1,2,3;1")).isEmpty();
    assertThat(Suspensions.Flight.decode("1,2,3;2;0,0,0")).isEmpty();
    assertThat(Suspensions.Flight.decode("a,2,3;1;0,0,0")).isEmpty();
  }

  @Test
  void aProjectileIsHeldOnceAndLetGoOnce() {
    var suspensions = new Suspensions();
    var hold = new Suspensions.Hold(ARROW, CASTER, flight, NOW.plusSeconds(5));

    assertThat(suspensions.hold(hold)).isTrue();
    assertThat(suspensions.hold(new Suspensions.Hold(ARROW, CASTER, flight, NOW.plusSeconds(9))))
        .as("already held")
        .isFalse();
    assertThat(suspensions.expire(NOW.plusSeconds(4))).isEmpty();
    assertThat(suspensions.expire(NOW.plusSeconds(5))).containsExactly(hold);
    assertThat(suspensions.holds(ARROW)).isFalse();
    assertThat(suspensions.release(ARROW)).isEmpty();
  }

  @Test
  void itsCasterLeavingOrShutdownLetsGo() {
    var suspensions = new Suspensions();
    var hold = new Suspensions.Hold(ARROW, CASTER, flight, NOW.plusSeconds(5));
    suspensions.hold(hold);

    assertThat(suspensions.releaseCaster(CASTER)).containsExactly(hold);

    suspensions.hold(hold);
    assertThat(suspensions.releaseAll()).containsExactly(hold);
    assertThat(suspensions.isEmpty()).isTrue();
  }
}
