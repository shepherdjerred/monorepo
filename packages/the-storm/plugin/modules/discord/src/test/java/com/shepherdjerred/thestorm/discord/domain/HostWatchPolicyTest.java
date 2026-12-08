package com.shepherdjerred.thestorm.discord.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

final class HostWatchPolicyTest {

  private static final Instant NOW = Instant.parse("2026-12-05T20:00:00Z");

  @Test
  void welcomesOnlyOnVeryFirstJoin() {
    assertThat(shouldWelcome(false, Optional.empty())).isTrue();
    // Rejoin shortly after an unwelcomed first session -> no outreach
    assertThat(shouldWelcome(true, Optional.empty())).isFalse();
    // Already welcomed -> never again
    assertThat(shouldWelcome(false, Optional.of(NOW.minus(Duration.ofMinutes(9))))).isFalse();
    assertThat(shouldWelcome(true, Optional.of(NOW.minus(Duration.ofMinutes(9))))).isFalse();
  }

  private static boolean shouldWelcome(boolean hasPlayedBefore, Optional<Instant> welcomedAt) {
    return HostWatchPolicy.shouldWelcome(
        new HostWatchPolicy.JoinEligibility(hasPlayedBefore, Optional.of(NOW), welcomedAt, 0, NOW));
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
