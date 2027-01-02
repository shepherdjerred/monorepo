package com.shepherdjerred.thestorm.core.world;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.Optional;
import java.util.Set;
import java.util.SplittableRandom;
import java.util.random.RandomGenerator;
import java.util.stream.IntStream;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.entity.EntityType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class RareFindsTest {
  private final RareFinds finds = new RareFinds();
  private final RandomGenerator random = new SplittableRandom(3);
  private World world;
  private World skylands;

  @BeforeEach
  void start() {
    var server = MockBukkit.mock();
    world = server.addSimpleWorld("world");
    skylands = server.addSimpleWorld("skylands");
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private long given(World where) {
    return IntStream.range(0, 1000).filter(_ -> finds.given(where, random)).count();
  }

  private long left(EntityType type) {
    var fallen = world.spawnEntity(new Location(world, 0, 64, 0), type);
    return IntStream.range(0, 1000).filter(_ -> finds.left(fallen, random)).count();
  }

  @Test
  void everythingIsGivenUntilOneWorldIsTheHome() {
    assertThat(given(world)).isEqualTo(1000);
    finds.home(Optional.of(new RareFinds.Home("skylands", 0.1, Set.of(EntityType.WITHER))));
    assertThat(given(world)).isBetween(70L, 130L);
    assertThat(given(skylands)).isEqualTo(1000);
    finds.home(Optional.empty());
    assertThat(given(world)).isEqualTo(1000);
  }

  @Test
  void keptEntitiesLeaveAsMuchAsEver() {
    finds.home(Optional.of(new RareFinds.Home("skylands", 0.1, Set.of(EntityType.WITHER))));
    assertThat(left(EntityType.WITHER)).isEqualTo(1000);
    assertThat(left(EntityType.ZOMBIE)).isBetween(70L, 130L);
  }

  @Test
  void rejectsAShareThatIsNoShare() {
    assertThatThrownBy(() -> new RareFinds.Home("skylands", 0, Set.of()))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new RareFinds.Home("skylands", 1.5, Set.of()))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
