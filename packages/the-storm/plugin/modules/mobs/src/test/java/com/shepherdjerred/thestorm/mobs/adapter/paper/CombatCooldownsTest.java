package com.shepherdjerred.thestorm.mobs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.mobs.adapter.paper.CombatCooldowns.Attempt;
import com.shepherdjerred.thestorm.mobs.adapter.paper.CombatCooldowns.Engagement;
import com.shepherdjerred.thestorm.mobs.adapter.paper.CombatCooldowns.Tier;
import java.util.UUID;
import org.bukkit.Location;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class CombatCooldownsTest {
  private final CombatCooldowns cooldowns = new CombatCooldowns();
  private final UUID mob = UUID.randomUUID();
  private final UUID target = UUID.randomUUID();
  private final UUID otherMob = UUID.randomUUID();
  private final UUID otherTarget = UUID.randomUUID();
  private Location origin;

  @BeforeEach
  void start() {
    var server = MockBukkit.mock();
    origin = new Location(server.addSimpleWorld("world"), 0, 65, 0);
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void anEngagementNeedsFiveSecondsAndRecentActualDamage() {
    var engagement = new Engagement(0);
    assertThat(engagement.ready(5_000)).isFalse();
    engagement.damaged(1_000);
    assertThat(engagement.ready(4_999)).isFalse();
    assertThat(engagement.ready(5_000)).isTrue();
    assertThat(engagement.ready(9_000)).isTrue();
    assertThat(engagement.ready(9_001)).isFalse();
    engagement.damaged(10_000);
    assertThat(engagement.ready(10_000)).isTrue();
    assertThat(new Engagement(10_000).ready(10_000)).isFalse();
  }

  @Test
  void nearbyMobsShareTheSameWindowForBothTiers() {
    var first = new Attempt(mob, target, origin, 0);
    assertThat(cooldowns.available(first, Tier.SPECIAL)).isTrue();
    cooldowns.spend(first, Tier.SPECIAL);

    var near = origin.clone().add(12, 0, 0);
    var far = origin.clone().add(12.01, 0, 0);
    assertThat(cooldowns.available(new Attempt(otherMob, otherTarget, near, 7_999), Tier.REACTION))
        .isFalse();
    assertThat(cooldowns.available(new Attempt(otherMob, otherTarget, near, 7_999), Tier.SPECIAL))
        .isFalse();
    assertThat(cooldowns.available(new Attempt(otherMob, otherTarget, far, 7_999), Tier.SPECIAL))
        .isTrue();
    assertThat(cooldowns.available(new Attempt(otherMob, otherTarget, near, 8_000), Tier.REACTION))
        .isTrue();
  }

  @Test
  void interruptedMovesAndRelocatedTargetsDoNotRefundTheWindow() {
    cooldowns.spend(new Attempt(mob, target, origin, 0), Tier.SPECIAL);
    var far = origin.clone().add(100, 0, 0);
    assertThat(cooldowns.available(new Attempt(otherMob, target, far, 7_999), Tier.SPECIAL))
        .isFalse();
    assertThat(cooldowns.available(new Attempt(otherMob, target, far, 8_000), Tier.SPECIAL))
        .isTrue();
  }

  @Test
  void tierCooldownsSurviveChangesOfTarget() {
    cooldowns.spend(new Attempt(mob, target, origin, 0), Tier.REACTION);
    assertThat(cooldowns.available(new Attempt(mob, otherTarget, origin, 11_999), Tier.REACTION))
        .isFalse();
    var later = new Attempt(mob, otherTarget, origin, 12_000);
    assertThat(cooldowns.available(later, Tier.REACTION)).isTrue();
    assertThat(cooldowns.available(later, Tier.SPECIAL)).isTrue();
    cooldowns.spend(later, Tier.SPECIAL);
    assertThat(cooldowns.available(new Attempt(mob, target, origin, 35_999), Tier.SPECIAL))
        .isFalse();
    assertThat(cooldowns.available(new Attempt(mob, target, origin, 36_000), Tier.SPECIAL))
        .isTrue();
  }

  @Test
  void overlappingGroupsCannotAffectTheSamePlayerTwiceInAWindow() {
    assertThat(cooldowns.claimEffect(target, 0)).isTrue();
    assertThat(cooldowns.claimEffect(otherTarget, 100)).isTrue();
    assertThat(cooldowns.claimEffect(target, 7_999)).isFalse();
    cooldowns.prune(8_000);
    assertThat(cooldowns.claimEffect(target, 8_000)).isTrue();
    assertThat(cooldowns.claimEffect(otherTarget, 8_000)).isFalse();
  }
}
