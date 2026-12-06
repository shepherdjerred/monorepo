package com.shepherdjerred.thestorm.discord.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

final class HostWatchPolicyTest {

  private static final Instant NOW = Instant.parse("2026-12-05T20:00:00Z");
  private static final HostWatchPolicy.WelcomeRules RULES =
      new HostWatchPolicy.WelcomeRules(Duration.ofHours(24), 15);

  @Test
  void welcomesBrandNewAndUnwelcomedQuickRejoinersOnly() {
    assertThat(
            HostWatchPolicy.shouldWelcome(
                new HostWatchPolicy.JoinEligibility(
                    false, Optional.empty(), Optional.empty(), 0, NOW),
                RULES))
        .isTrue();

    // Joined during sleeping hours or left before welcome fired, rejoins 2h later with 1m played
    assertThat(
            HostWatchPolicy.shouldWelcome(
                new HostWatchPolicy.JoinEligibility(
                    true, Optional.of(NOW.minus(Duration.ofHours(2))), Optional.empty(), 1, NOW),
                RULES))
        .isTrue();

    // Already welcomed -> never welcome again
    assertThat(
            HostWatchPolicy.shouldWelcome(
                new HostWatchPolicy.JoinEligibility(
                    true,
                    Optional.of(NOW.minus(Duration.ofMinutes(10))),
                    Optional.of(NOW.minus(Duration.ofMinutes(9))),
                    1,
                    NOW),
                RULES))
        .isFalse();

    // Returning veteran with no record or too much playtime -> skip
    assertThat(
            HostWatchPolicy.shouldWelcome(
                new HostWatchPolicy.JoinEligibility(
                    true, Optional.empty(), Optional.empty(), 0, NOW),
                RULES))
        .isFalse();
    assertThat(
            HostWatchPolicy.shouldWelcome(
                new HostWatchPolicy.JoinEligibility(
                    true, Optional.of(NOW.minus(Duration.ofHours(1))), Optional.empty(), 20, NOW),
                RULES))
        .isFalse();
    assertThat(
            HostWatchPolicy.shouldWelcome(
                new HostWatchPolicy.JoinEligibility(
                    true, Optional.of(NOW.minus(Duration.ofHours(30))), Optional.empty(), 2, NOW),
                RULES))
        .isFalse();
  }

  @Test
  void detectsHostMentionsAtWordBoundaries() {
    var keywords = List.of("xiguajerred", "xigua", "jerred");
    assertThat(HostWatchPolicy.mentionsHost("hey XiguaJerred, quick question", keywords)).isTrue();
    assertThat(HostWatchPolicy.mentionsHost("jerred?", keywords)).isTrue();
    assertThat(HostWatchPolicy.mentionsHost("hello everyone", keywords)).isFalse();
    assertThat(HostWatchPolicy.mentionsHost("superxiguaboy", keywords)).isFalse();
  }

  @Test
  void parsesDmControlCommandsAndChatReplies() {
    assertThat(HostWatchPolicy.parseDm("!away")).contains(new HostWatchPolicy.DmAction.Away());
    assertThat(HostWatchPolicy.parseDm("  !BACK ")).contains(new HostWatchPolicy.DmAction.Back());
    assertThat(HostWatchPolicy.parseDm("!auto")).contains(new HostWatchPolicy.DmAction.Auto());
    assertThat(HostWatchPolicy.parseDm("!status")).contains(new HostWatchPolicy.DmAction.Status());
    assertThat(HostWatchPolicy.parseDm("use /guide for commands!"))
        .contains(new HostWatchPolicy.DmAction.Say("use /guide for commands!"));
    assertThat(HostWatchPolicy.parseDm("   ")).isEmpty();
  }
}
