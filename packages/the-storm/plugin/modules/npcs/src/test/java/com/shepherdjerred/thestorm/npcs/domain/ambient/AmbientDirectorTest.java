package com.shepherdjerred.thestorm.npcs.domain.ambient;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceConfig.Banter;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceConfig.Profile;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbientDirector.Speech;
import java.util.List;
import java.util.Map;
import java.util.SplittableRandom;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class AmbientDirectorTest {

  private static AmbienceConfig sampleConfig() {
    return new AmbienceConfig(
        16.0,
        12.0,
        7.0,
        5.0,
        25,
        120,
        120,
        180,
        180,
        Map.of(
            "malachi",
            new Profile(AmbientEffect.OVEN_SMOKE, List.of("Loaf one.", "Loaf two.")),
            "nat",
            new Profile(AmbientEffect.OVEN_SMOKE, List.of("Warm cider!"))),
        Map.of(),
        List.of(new Banter("nat", "malachi", "Long day?", "Every loaf sold!")));
  }

  @Test
  void barksRespectPlayerQuietWindowAndNpcCooldownAndRotateLines() {
    var director = new AmbientDirector(sampleConfig(), new SplittableRandom(1));
    var alice = UUID.randomUUID();
    var first = director.tryBark("malachi", 100L, List.of(alice));
    assertThat(first).isPresent();
    assertThat(director.isPlayerQuiet(alice, 100L)).isTrue();
    // Another NPC cannot bark at Alice during the 25-second (500-tick) quiet window.
    assertThat(director.tryBark("nat", 599L, List.of(alice))).isEmpty();
    // Once the quiet window expires, Nat may bark, while Malachi is still on 120s cooldown.
    assertThat(director.tryBark("malachi", 600L, List.of(alice))).isEmpty();
    assertThat(director.tryBark("nat", 600L, List.of(alice)))
        .contains(new Speech("nat", "Warm cider!"));
    // After Malachi's 120s (2400 ticks) cooldown and Alice's quiet window both expire, line
    // rotates.
    var second = director.tryBark("malachi", 2600L, List.of(alice));
    assertThat(second).isPresent();
    assertThat(second.orElseThrow().line()).isNotEqualTo(first.orElseThrow().line());
  }

  @Test
  void banterSchedulesDelayedReplyAndRespectsPairCooldown() {
    var director = new AmbientDirector(sampleConfig(), new SplittableRandom(2));
    var alice = UUID.randomUUID();
    var opening = director.tryBanter(0, 100L, List.of(alice));
    assertThat(opening).contains(new Speech("nat", "Long day?"));
    assertThat(director.pollReplies(139L)).isEmpty();
    assertThat(director.pollReplies(140L))
        .containsExactly(new Speech("malachi", "Every loaf sold!"));
    assertThat(director.pollReplies(141L)).isEmpty();
    // Banter pair is on 180s (3600 tick) cooldown.
    assertThat(director.tryBanter(0, 3699L, List.of(alice))).isEmpty();
    assertThat(director.tryBanter(0, 3700L, List.of(alice)))
        .contains(new Speech("nat", "Long day?"));
  }

  @Test
  void dailyGiftClaimsCapAtOncePerNpcPerWorldDayAndSurviveQuit() {
    var director = new AmbientDirector(sampleConfig(), new SplittableRandom(3));
    var alice = UUID.randomUUID();
    var dayZero = AmbientDirector.worldDay(12_000L);
    var dayOne = AmbientDirector.worldDay(24_000L);

    assertThat(director.tryClaimGift(alice, "malachi", dayZero)).isTrue();
    assertThat(director.tryClaimGift(alice, "malachi", dayZero)).isFalse();
    // Different NPC on the same day is independent.
    assertThat(director.tryClaimGift(alice, "nat", dayZero)).isTrue();
    // Disconnecting drops quiet state, not daily gift caps.
    director.forgetPlayer(alice);
    assertThat(director.tryClaimGift(alice, "malachi", dayZero)).isFalse();
    // Next Minecraft day unlocks the gift again.
    assertThat(director.tryClaimGift(alice, "malachi", dayOne)).isTrue();
  }
}
