package com.shepherdjerred.thestorm.skills.domain;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.time.Instant;
import java.util.HashSet;
import java.util.Optional;
import org.junit.jupiter.api.Test;

final class MilestoneCatalogTest {

  @Test
  void allMilestonesHaveUniqueKeysAndValidRewards() {
    var all = MilestoneCatalog.all();
    assertEquals(
        Skill.values().length * MilestoneCatalog.SKILL_THRESHOLDS.size()
            + MilestoneCatalog.POWER_THRESHOLDS.size(),
        all.size());
    var keys = new HashSet<String>();
    for (var reward : all) {
      assertTrue(keys.add(reward.key()), "duplicate key: " + reward.key());
      assertTrue(MilestoneCatalog.byKey(reward.key()).isPresent());
      assertFalse(reward.items().isEmpty());
    }
  }

  @Test
  void discoveryBooksAreAwardedAtSkillAndPowerMilestones() {
    assertTrue(
        MilestoneCatalog.byKey("skill:mining:lv250").orElseThrow().items().stream()
            .anyMatch(MilestoneCatalog.RewardItem::spellbook));
    assertTrue(
        MilestoneCatalog.byKey("power:1000").orElseThrow().items().stream()
            .anyMatch(MilestoneCatalog.RewardItem::spellbook));
  }

  @Test
  void preCutoverClaimsHonorConvertedCashAndOriginalItems() {
    var cutoff = Optional.of(Instant.EPOCH);
    var old = new MilestoneClaim("skill:mining:lv250", Instant.EPOCH.minusSeconds(1), null);
    var fresh = new MilestoneClaim(old.milestoneKey(), Instant.EPOCH, null);
    var oldReward = MilestoneCatalog.forClaim(old, cutoff).orElseThrow();
    var newReward = MilestoneCatalog.forClaim(fresh, cutoff).orElseThrow();
    assertEquals(600, oldReward.crystals());
    assertTrue(oldReward.items().contains(MilestoneCatalog.RewardItem.material("diamond", 4)));
    assertTrue(oldReward.items().contains(MilestoneCatalog.RewardItem.spellScrolls(1)));
    assertTrue(oldReward.items().contains(MilestoneCatalog.RewardItem.discoveryBook()));
    assertEquals(10, newReward.crystals());
    assertEquals(1, newReward.items().size());
    assertEquals(0, MilestoneCatalog.byKey("skill:mining:lv50").orElseThrow().crystals());
  }

  @Test
  void crossedSkillIsForwardOnlyAndOrdered() {
    assertTrue(MilestoneCatalog.crossedSkill(Skill.MINING, 50, 50).isEmpty());
    assertTrue(MilestoneCatalog.crossedSkill(Skill.MINING, 100, 50).isEmpty());
    assertTrue(MilestoneCatalog.crossedSkill(Skill.MINING, 0, 49).isEmpty());

    var single = MilestoneCatalog.crossedSkill(Skill.MINING, 49, 50);
    assertEquals(1, single.size());
    assertEquals("skill:mining:lv50", single.getFirst().key());
    assertEquals(MilestoneCatalog.CelebrationTier.PERSONAL, single.getFirst().tier());

    var multi = MilestoneCatalog.crossedSkill(Skill.SWORDS, 0, 1000);
    assertEquals(6, multi.size());
    assertEquals("skill:swords:lv50", multi.get(0).key());
    assertEquals("skill:swords:lv100", multi.get(1).key());
    assertEquals("skill:swords:lv250", multi.get(2).key());
    assertEquals("skill:swords:lv500", multi.get(3).key());
    assertEquals("skill:swords:lv750", multi.get(4).key());
    assertEquals("skill:swords:lv1000", multi.get(5).key());
    assertEquals(MilestoneCatalog.CelebrationTier.GRANDMASTER, multi.get(5).tier());
  }

  @Test
  void crossedPowerIsForwardOnlyAndMatchesTiers() {
    assertTrue(MilestoneCatalog.crossedPower(500, 500).isEmpty());
    assertTrue(MilestoneCatalog.crossedPower(1000, 500).isEmpty());
    assertTrue(MilestoneCatalog.crossedPower(0, 499).isEmpty());

    var crossed = MilestoneCatalog.crossedPower(0, 20000);
    assertEquals(7, crossed.size());
    assertEquals(MilestoneCatalog.CelebrationTier.PERSONAL, crossed.get(0).tier());
    assertEquals(MilestoneCatalog.CelebrationTier.SERVER, crossed.get(1).tier());
    assertEquals(MilestoneCatalog.CelebrationTier.GRANDMASTER, crossed.get(5).tier());
    assertEquals(MilestoneCatalog.CelebrationTier.GRANDMASTER, crossed.get(6).tier());
  }
}
