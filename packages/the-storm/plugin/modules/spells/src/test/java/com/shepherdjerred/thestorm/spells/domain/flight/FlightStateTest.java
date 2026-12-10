package com.shepherdjerred.thestorm.spells.domain.flight;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** The flight restore snapshot, its crash marker and who is aloft. */
final class FlightStateTest {

  private static final Instant NOW = Instant.parse("2026-09-25T12:00:00Z");
  private static final UUID ALICE = new UUID(0, 1);
  private static final Grounding.Place BODY =
      new Grounding.Place("minecraft:overworld", new Vec3(10.5, 64, -3.25), 90f, -10f);

  private static Grounding spirit() {
    return new Grounding("SURVIVAL", false, false, Optional.of(BODY), 0, true);
  }

  private static Soars.Soar soar(Soars.Kind kind, Grounding grounding, int seconds) {
    return new Soars.Soar(
        ALICE,
        "astral",
        kind,
        NOW.plus(Duration.ofSeconds(seconds)),
        grounding,
        Optional.empty(),
        kind == Soars.Kind.SPIRIT ? 32 : 0);
  }

  @Test
  void aMarkerReadsBackAsTheGroundingThatWroteIt() {
    var flight = new Grounding("ADVENTURE", true, true, Optional.empty(), 20, false);

    assertThat(Grounding.decode(spirit().encode())).isEqualTo(spirit());
    assertThat(Grounding.decode(flight.encode())).isEqualTo(flight);
    assertThat(flight.encode()).isEqualTo("1|ADVENTURE|1|1|-|20|0");
  }

  @Test
  void aCorruptMarkerIsRejected() {
    for (var bad :
        new String[] {
          "",
          "2|SURVIVAL|0|0|-|0|0",
          "1|survival|0|0|-|0|0",
          "1|SURVIVAL|2|0|-|0|0",
          "1|SURVIVAL|0|0|world,1,2|0|0",
          "1|SURVIVAL|0|0|-|-1|0"
        }) {
      assertThatThrownBy(() -> Grounding.decode(bad))
          .as(bad)
          .isInstanceOf(IllegalArgumentException.class);
    }
  }

  @Test
  void aSpiritStaysWithinItsTetherOfItsBody() {
    var spirit = soar(Soars.Kind.SPIRIT, spirit(), 10);

    assertThat(spirit.allows("minecraft:overworld", new Vec3(10.5, 64, 28))).isTrue();
    assertThat(spirit.allows("minecraft:overworld", new Vec3(10.5, 64, 29))).isFalse();
    assertThat(spirit.allows("minecraft:the_nether", new Vec3(10.5, 64, -3))).isFalse();
    assertThat(soar(Soars.Kind.FLIGHT, spirit(), 10).allows("x:y", new Vec3(1e6, 0, 0))).isTrue();
  }

  @Test
  void aSpiritNeedsABodyAndATether() {
    var flightGrounding = new Grounding("SURVIVAL", false, false, Optional.empty(), 0, true);

    assertThatThrownBy(() -> soar(Soars.Kind.SPIRIT, flightGrounding, 10))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void aPlayerHasOneFlightThatEndsOnTime() {
    var soars = new Soars();
    var flight = soar(Soars.Kind.FLIGHT, spirit(), 10);
    soars.start(flight);

    assertThatThrownBy(() -> soars.start(flight)).isInstanceOf(IllegalStateException.class);
    assertThat(soars.expire(NOW.plus(Duration.ofSeconds(9)))).isEmpty();
    assertThat(soars.expire(NOW.plus(Duration.ofSeconds(10)))).containsExactly(flight);
    assertThat(soars.of(ALICE)).isEmpty();
  }

  @Test
  void endingAndShutdownReturnEachFlightOnce() {
    var soars = new Soars();
    var flight = soar(Soars.Kind.FLIGHT, spirit(), 10);
    soars.start(flight);

    assertThat(soars.end(ALICE)).contains(flight);
    assertThat(soars.end(ALICE)).isEmpty();
    soars.start(flight);
    assertThat(soars.endAll()).containsExactly(flight);
    assertThat(soars.isEmpty()).isTrue();
  }
}
