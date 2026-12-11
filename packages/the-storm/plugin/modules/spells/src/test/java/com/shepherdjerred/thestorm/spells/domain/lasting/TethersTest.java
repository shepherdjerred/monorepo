package com.shepherdjerred.thestorm.spells.domain.lasting;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Tethers: slack inside the leash, a capped pull past it, a snap when gone too far. */
final class TethersTest {

  private static final Instant NOW = Instant.parse("2026-01-01T00:00:00Z");
  private static final UUID HOLDER = UUID.randomUUID();
  private static final UUID CASTER = UUID.randomUUID();
  private static final String WORLD = "minecraft:overworld";

  private static Tethers.Tether tether(UUID holder, UUID caster, Instant until) {
    return new Tethers.Tether(holder, caster, "tether", WORLD, Vec3.ZERO, 4, 0.6, until);
  }

  private final Tethers.Tether chain = tether(HOLDER, CASTER, NOW.plusSeconds(8));

  @Test
  void withinTheLeashNothingHappens() {
    assertThat(Tethers.yank(chain, WORLD, new Vec3(3, 0, 2))).isEqualTo(new Tethers.Yank.Slack());
  }

  @Test
  void pastTheLeashItIsPulledBackTowardTheAnchorAtMostAtFullStrength() {
    var just = Tethers.yank(chain, WORLD, new Vec3(4.5, 0, 0));
    var far = Tethers.yank(chain, WORLD, new Vec3(14, 0, 0));

    assertThat(just)
        .isInstanceOfSatisfying(
            Tethers.Yank.Pull.class,
            pull -> {
              assertThat(pull.velocity().x()).isNegative();
              assertThat(pull.velocity().y()).isPositive();
              assertThat(pull.velocity().horizontal().length()).isLessThan(0.6);
            });
    assertThat(far)
        .isInstanceOfSatisfying(
            Tethers.Yank.Pull.class,
            pull -> assertThat(pull.velocity().horizontal().length()).isCloseTo(0.6, within()));
  }

  @Test
  void farAwayOrInAnotherWorldTheChainSnaps() {
    assertThat(Tethers.yank(chain, WORLD, new Vec3(17, 0, 0))).isEqualTo(new Tethers.Yank.Snap());
    assertThat(Tethers.yank(chain, "minecraft:the_nether", Vec3.ZERO))
        .isEqualTo(new Tethers.Yank.Snap());
  }

  @Test
  void everyWayAChainEndsReturnsIt() {
    var tethers = new Tethers();
    var other = UUID.randomUUID();
    tethers.bind(chain);
    tethers.bind(tether(other, other, NOW.plusSeconds(2)));

    assertThat(tethers.of(HOLDER, NOW)).contains(chain);
    assertThat(tethers.expire(NOW.plusSeconds(2)))
        .extracting(Tethers.Tether::holder)
        .containsExactly(other);
    assertThat(tethers.releaseCaster(CASTER)).containsExactly(chain);
    assertThat(tethers.isEmpty()).isTrue();

    tethers.bind(chain);
    assertThat(tethers.releaseAll()).containsExactly(chain);
    assertThat(tethers.release(HOLDER)).isEmpty();
  }

  @Test
  void aTetherNeedsALeashAndAPull() {
    assertThatThrownBy(
            () -> new Tethers.Tether(HOLDER, CASTER, "tether", WORLD, Vec3.ZERO, 0, 0.6, NOW))
        .isInstanceOf(IllegalArgumentException.class);
  }

  private static org.assertj.core.data.Offset<Double> within() {
    return org.assertj.core.data.Offset.offset(1.0e-9);
  }
}
