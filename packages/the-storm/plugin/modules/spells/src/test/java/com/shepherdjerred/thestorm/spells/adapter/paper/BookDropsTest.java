package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.RareFinds;
import com.shepherdjerred.thestorm.spells.domain.config.BookConfig;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.SplittableRandom;
import org.bukkit.Location;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class BookDropsTest {
  private final Harness harness = new Harness();
  private final SpellItems items = new SpellItems(harness.plugin, harness.config);
  private final RareFinds finds = new RareFinds();
  private final PlayerMock player = harness.server.addPlayer();

  @AfterEach
  void close() {
    harness.close();
  }

  /** What {@code deaths} of one kind of mob leave when every one of them would leave a book. */
  private List<ItemStack> left(EntityType type, int deaths) {
    var books = new BookDrops(items, new BookConfig(1), finds, new SplittableRandom(7));
    var mob = (LivingEntity) harness.world.spawnEntity(new Location(harness.world, 0, 64, 0), type);
    mob.setKiller(player);
    var drops = new ArrayList<ItemStack>();
    for (var i = 0; i < deaths; i++) {
      books.onDeath(
          new EntityDeathEvent(
              mob,
              DamageSource.builder(DamageType.PLAYER_ATTACK).withCausingEntity(player).build(),
              drops));
    }
    return drops;
  }

  private void home(String world) {
    finds.home(Optional.of(new RareFinds.Home(world, 0.1, Set.of(EntityType.WITHER))));
  }

  @Test
  void aPlayerKilledHostileMobDropsADiscoveryBook() {
    assertThat(left(EntityType.ZOMBIE, 1))
        .singleElement()
        .satisfies(drop -> {
          assertThat(items.identify(drop))
              .hasValueSatisfying(
                  identity -> assertThat(identity).isInstanceOf(SpellIdentity.Book.class));
          assertThat(items.discoverableSpellIds()).contains(items.spellOf(drop).orElseThrow());
        });
  }

  @Test
  void otherMobsDropNone() {
    assertThat(left(EntityType.COW, 20)).isEmpty();
  }

  @Test
  void booksAreRarerOutsideTheirHomeExceptFromKeptBosses() {
    home("skylands");
    assertThat(left(EntityType.ZOMBIE, 1000)).hasSizeBetween(70, 130);
    assertThat(left(EntityType.WITHER, 100)).hasSize(100);
    home(harness.world.getName());
    assertThat(left(EntityType.ZOMBIE, 100)).hasSize(100);
  }
}
