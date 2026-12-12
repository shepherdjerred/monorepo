package com.shepherdjerred.thestorm.skills.adapter.integrations;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.shards.app.ShardUpgrades;
import com.shepherdjerred.thestorm.shards.app.StormShards;
import com.shepherdjerred.thestorm.skills.domain.TreasureTable;
import com.shepherdjerred.thestorm.spells.app.SpellCasts;
import com.shepherdjerred.thestorm.spells.app.SpellScrolls;
import java.nio.file.Path;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.Set;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Tests spell cast cooldown, shard upgrade XP, StormItemGuard, and relic materialization. */
final class ArcaneShardBridgeTest {

  @TempDir Path directory;

  private IntegrationsTestHarness harness;

  @BeforeEach
  void start() {
    harness = new IntegrationsTestHarness(directory);
  }

  @AfterEach
  void stop() {
    harness.close();
  }

  @Test
  void spellCastAwardsArcanaXpWithFiveSecondCooldown() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    var casts = new SpellCasts();

    new ArcaneShardBridge(
        harness.runtime,
        new ArcaneShardBridge.Ports(
            Optional.of(casts), Optional.empty(), Optional.empty(), Optional.empty()));

    casts.cast(alice.getUniqueId(), "blink");
    harness.clock.advanceSeconds(3);
    casts.cast(alice.getUniqueId(), "blink");
    harness.clock.advanceSeconds(2);
    casts.cast(alice.getUniqueId(), "blink");
    harness.server.getScheduler().performTicks(1);

    assertThat(harness.levels.awards)
        .containsExactly(
            "Alice:ARCANA:" + ArcaneShardBridge.SPELL_CAST_ARCANA_XP,
            "Alice:ARCANA:" + ArcaneShardBridge.SPELL_CAST_ARCANA_XP);
  }

  @Test
  void bookRewardIsStillUsableWhenSpellsAreOff() {
    var reward =
        harness
            .runtime
            .treasureMaterializer()
            .materialize(
                new TreasureTable.TreasureDrop("spellbook", 1, TreasureTable.DropKind.SPELLBOOK),
                RandomGenerator.getDefault());

    assertThat(reward.getType()).isEqualTo(Material.ENCHANTED_BOOK);
  }

  @Test
  void shardUpgradesAwardArcanaAndRepairXpAndWireStormGuardsAndRelics() {
    var world = harness.server.getWorld("world");
    var alice = harness.playerIn(world, "Alice");
    var upgrades = new ShardUpgrades();
    var upgradedSword = new ItemStack(Material.NETHERITE_SWORD);
    var plainSword = new ItemStack(Material.DIAMOND_SWORD);

    StormShards stormShards =
        new StormShards() {
          @Override
          public ItemStack create(int amount) {
            var shard = new ItemStack(Material.ECHO_SHARD, amount);
            var meta = shard.getItemMeta();
            meta.displayName(Component.text("Real Storm Shard"));
            shard.setItemMeta(meta);
            return shard;
          }

          @Override
          public boolean isShard(ItemStack item) {
            return item.getType() == Material.ECHO_SHARD;
          }

          @Override
          public OptionalInt stormTier(ItemStack item) {
            return item.getType() == Material.NETHERITE_SWORD
                ? OptionalInt.of(3)
                : OptionalInt.empty();
          }
        };
    SpellScrolls spellScrolls =
        new SpellScrolls() {
          @Override
          public Set<String> spellIds() {
            return Set.of("fireball");
          }

          @Override
          public Set<String> discoverableSpellIds() {
            return Set.of("fireball");
          }

          @Override
          public Optional<ItemStack> book(String spellId, int amount) {
            return Optional.of(new ItemStack(Material.WRITTEN_BOOK, amount));
          }

          @Override
          public OptionalInt tier(String spellId) {
            return spellId.equals("fireball") ? OptionalInt.of(1) : OptionalInt.empty();
          }

          @Override
          public Optional<ItemStack> scroll(String spellId, int amount) {
            var scroll = new ItemStack(Material.BOOK, amount);
            var meta = scroll.getItemMeta();
            meta.displayName(Component.text("Scroll of " + spellId));
            scroll.setItemMeta(meta);
            return Optional.of(scroll);
          }

          @Override
          public Optional<String> spellOf(ItemStack item) {
            return Optional.empty();
          }
        };

    new ArcaneShardBridge(
        harness.runtime,
        new ArcaneShardBridge.Ports(
            Optional.empty(),
            Optional.of(spellScrolls),
            Optional.of(upgrades),
            Optional.of(stormShards)));

    upgrades.reached(alice.getUniqueId(), 3);
    harness.server.getScheduler().performTicks(1);

    assertThat(harness.levels.awards).containsExactly("Alice:ARCANA:90", "Alice:REPAIR:60");
    assertThat(harness.runtime.isStormItem(upgradedSword)).isTrue();
    assertThat(harness.runtime.isStormItem(plainSword)).isFalse();

    var rng = RandomGenerator.getDefault();
    var scrollDrop =
        harness
            .runtime
            .treasureMaterializer()
            .materialize(
                new TreasureTable.TreasureDrop(
                    "spell_scroll", 1, TreasureTable.DropKind.SPELL_SCROLL),
                rng);
    var shardDrop =
        harness
            .runtime
            .treasureMaterializer()
            .materialize(
                new TreasureTable.TreasureDrop(
                    "storm_shard", 2, TreasureTable.DropKind.STORM_SHARD),
                rng);

    var bookDrop =
        harness
            .runtime
            .treasureMaterializer()
            .materialize(
                new TreasureTable.TreasureDrop("spellbook", 1, TreasureTable.DropKind.SPELLBOOK),
                rng);
    assertThat(bookDrop.getType()).isEqualTo(Material.WRITTEN_BOOK);

    assertThat(scrollDrop.getType()).isEqualTo(Material.BOOK);
    assertThat(shardDrop.getType()).isEqualTo(Material.ECHO_SHARD);
    assertThat(shardDrop.getAmount()).isEqualTo(2);
  }
}
