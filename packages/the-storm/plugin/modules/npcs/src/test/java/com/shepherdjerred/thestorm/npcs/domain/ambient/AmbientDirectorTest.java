package com.shepherdjerred.thestorm.npcs.domain.ambient;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceConfig.Banter;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbienceConfig.Profile;
import com.shepherdjerred.thestorm.npcs.domain.ambient.AmbientDirector.Reply;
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
        60,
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
    // Another NPC cannot bark at Alice during the 60-second (1200-tick) quiet window.
    assertThat(director.tryBark("nat", 1299L, List.of(alice))).isEmpty();
    // Once the quiet window expires, Nat may bark, while Malachi is still on 120s cooldown.
    assertThat(director.tryBark("malachi", 1300L, List.of(alice))).isEmpty();
    assertThat(director.tryBark("nat", 1300L, List.of(alice)))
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
        .containsExactly(new Reply(new Speech("malachi", "Every loaf sold!"), List.of(alice)));
    assertThat(director.pollReplies(141L)).isEmpty();
    // Banter pair is on 180s (3600 tick) cooldown.
    assertThat(director.tryBanter(0, 3699L, List.of(alice))).isEmpty();
    assertThat(director.tryBanter(0, 3700L, List.of(alice)))
        .contains(new Speech("nat", "Long day?"));
  }

  @Test
  void delayedBanterReplyKeepsOnlyListenersWhoHeardTheOpeningLine() {
    var director = new AmbientDirector(sampleConfig(), new SplittableRandom(3));
    var alice = UUID.randomUUID();
    var bob = UUID.randomUUID();

    director.tryBark("malachi", 100L, List.of(bob));
    assertThat(director.tryBanter(0, 101L, List.of(alice, bob)))
        .contains(new Speech("nat", "Long day?"));
    assertThat(director.isPlayerQuiet(alice, 141L)).isTrue();
    assertThat(director.pollReplies(145L))
        .containsExactly(new Reply(new Speech("malachi", "Every loaf sold!"), List.of(alice)));
    director.markHeard(alice, 145L);
    assertThat(director.isPlayerQuiet(bob, 1300L)).isFalse();
    assertThat(director.isPlayerQuiet(alice, 1344L)).isTrue();
    assertThat(director.isPlayerQuiet(alice, 1345L)).isFalse();
  }

  @Test
  void spontaneousGiftSpeechSharesTheBarkAndBanterQuietWindow() {
    var director = new AmbientDirector(sampleConfig(), new SplittableRandom(4));
    var alice = UUID.randomUUID();
    var bob = UUID.randomUUID();

    director.markHeard(alice, 200L);

    assertThat(director.tryBark("nat", 1399L, List.of(alice))).isEmpty();
    assertThat(director.tryBanter(0, 1399L, List.of(alice))).isEmpty();
    assertThat(director.isPlayerQuiet(bob, 1399L)).isFalse();
    assertThat(director.tryBark("nat", 1400L, List.of(alice))).isPresent();
  }
}
