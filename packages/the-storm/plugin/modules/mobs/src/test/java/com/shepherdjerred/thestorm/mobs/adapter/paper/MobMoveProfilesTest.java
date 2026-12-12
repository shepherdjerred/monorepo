package com.shepherdjerred.thestorm.mobs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.mobs.domain.config.MobsConfig;
import java.util.Arrays;
import java.util.Set;
import org.bukkit.entity.Boss;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.EntityType;
import org.junit.jupiter.api.Test;

final class MobMoveProfilesTest {

  // These types enter the world through structure, raid, spell or command spawns.
  private static final Set<EntityType> NON_WILDERNESS =
      Set.of(
          EntityType.EVOKER,
          EntityType.GIANT,
          EntityType.ILLUSIONER,
          EntityType.PIGLIN_BRUTE,
          EntityType.SHULKER,
          EntityType.VEX,
          EntityType.VINDICATOR);

  @Test
  void eachEligibleSpeciesHasItsOwnReactionAndSpecial() {
    var config = ConfigFiles.load(MobsPaperTest.SHIPPED, MobsConfig.class);
    var excluded = config.exclusions().types();
    var expected =
        Arrays.stream(EntityType.values())
            .filter(MobMoveProfilesTest::ordinaryHostile)
            .filter(
                type -> !NON_WILDERNESS.contains(type) && !excluded.contains(type.key().value()))
            .toList();

    assertThat(MobMoveProfiles.all().keySet()).containsExactlyInAnyOrderElementsOf(expected);
    assertThat(MobMoveProfiles.all().values())
        .extracting(MobMoveProfiles.Profile::reaction)
        .doesNotHaveDuplicates();
    assertThat(MobMoveProfiles.all().values())
        .extracting(MobMoveProfiles.Profile::special)
        .doesNotHaveDuplicates();
  }

  private static boolean ordinaryHostile(EntityType type) {
    var entity = type.getEntityClass();
    return entity != null
        && Enemy.class.isAssignableFrom(entity)
        && !Boss.class.isAssignableFrom(entity);
  }
}
