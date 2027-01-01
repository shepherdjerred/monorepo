package com.shepherdjerred.thestorm.shards.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.shards.app.ShardUpgrades;
import com.shepherdjerred.thestorm.shards.domain.AltarLocation;
import com.shepherdjerred.thestorm.shards.domain.AltarSky;
import com.shepherdjerred.thestorm.shards.domain.Altars;
import com.shepherdjerred.thestorm.shards.domain.StormTier;
import com.shepherdjerred.thestorm.shards.domain.TierRule;
import com.shepherdjerred.thestorm.shards.domain.UpgradeConfig;
import com.shepherdjerred.thestorm.shards.domain.Upgrades;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.event.Event;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class AltarListenerTest {

  private static final AltarSky RAIN = new AltarSky(true, true, 0.8, 0.4);
  private static final AltarSky CLEAR = new AltarSky(true, false, 0.8, 0.4);

  private final Harness harness = new Harness();
  private final Block altar = harness.world.getBlockAt(10, 64, 10);
  private final PlayerMock player = harness.server.addPlayer();

  AltarListenerTest() {
    altar.setType(Material.EMERALD_BLOCK);
    player.setGameMode(org.bukkit.GameMode.SURVIVAL);
    player.teleport(new org.bukkit.Location(harness.world, 10.5, 65, 10.5));
    player.getInventory().setItemInMainHand(ItemStack.of(Material.DIAMOND_SWORD));
    player.getInventory().setItem(8, harness.shards.create(10));
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private AltarListener listener(AltarSky sky, double roll) {
    var location =
        new AltarLocation(harness.world.getKey().asString(), 10, 64, 10, "EMERALD_BLOCK");
    var altars = new Altars(List.of(location), Duration.ofSeconds(1));
    var setup =
        new AltarSetup(
            altars, new Upgrades(harness.config.upgrades()), harness.scheduler, block -> sky);
    return new AltarListener(
        setup, harness.kit(roll), new ShardUpgrades(), (_, _, confirm) -> confirm.run());
  }

  private PlayerInteractEvent click(Action action, Block block, EquipmentSlot hand) {
    return new PlayerInteractEvent(
        player, action, player.getInventory().getItem(hand), block, BlockFace.UP, hand);
  }

  private PlayerInteractEvent clickAltar() {
    return click(Action.RIGHT_CLICK_BLOCK, altar, EquipmentSlot.HAND);
  }

  private int shards() {
    return harness.shards.count(player.getInventory());
  }

  private int tier() {
    return harness
        .gear
        .tierOf(player.getInventory().getItemInMainHand())
        .map(StormTier::level)
        .orElse(0);
  }

  @Test
  void deniedOrTemporaryInteractionsCannotSpendShards() {
    var listener = listener(RAIN, 0.99);
    var denied = clickAltar();
    denied.setCancelled(true);
    listener.onInteract(denied);
    harness
        .sealed
        .sessions()
        .register(com.shepherdjerred.thestorm.core.snapshot.PlayerSessions.Mode.ARENA, _ -> true);
    listener.onInteract(clickAltar());
    assertThat(tier()).isZero();
    assertThat(shards()).isEqualTo(10);
  }

  @Test
  void riskyUpgradeWaitsForConsentAndRechecksTheStack() {
    var sword = player.getInventory().getItemInMainHand();
    harness.gear.apply(sword, StormTier.first());
    player.getInventory().setItemInMainHand(sword);
    var location =
        new AltarLocation(harness.world.getKey().asString(), 10, 64, 10, "EMERALD_BLOCK");
    var setup =
        new AltarSetup(
            new Altars(List.of(location), Duration.ofSeconds(1)),
            new Upgrades(harness.config.upgrades()),
            harness.scheduler,
            _ -> RAIN);
    var confirms = new ArrayList<Runnable>();
    var listener =
        new AltarListener(
            setup, harness.kit(0.99), new ShardUpgrades(), (_, _, action) -> confirms.add(action));
    listener.onInteract(clickAltar());
    assertThat(confirms).hasSize(1);
    assertThat(shards()).isEqualTo(10);
    player.getInventory().setItemInMainHand(ItemStack.of(Material.DIAMOND_AXE));
    confirms.getFirst().run();
    assertThat(tier()).isZero();
    assertThat(shards()).isEqualTo(10);
  }

  @Test
  void aClickInTheRainUpgradesAndSpendsTheTierCost() {
    var listener = listener(RAIN, 0.99);

    var event = clickAltar();
    listener.onInteract(event);

    assertThat(tier()).isEqualTo(1);
    assertThat(shards()).isEqualTo(9);
    assertThat(event.useInteractedBlock()).isEqualTo(Event.Result.DENY);
    assertThat(event.useItemInHand()).isEqualTo(Event.Result.DENY);
    // Storm I: one bolt.
    assertThat(harness.scheduler.delays).containsExactly(Duration.ZERO);
  }

  @Test
  void twoInteractsInTheSameTickSpendShardsOnce() {
    var listener = listener(RAIN, 0.99);

    listener.onInteract(clickAltar());
    var second = clickAltar();
    listener.onInteract(second);

    assertThat(tier()).isEqualTo(1);
    assertThat(shards()).isEqualTo(9);
    assertThat(second.useInteractedBlock()).isEqualTo(Event.Result.DENY);
  }

  @Test
  void aHeldRightClickCannotChainTiersWithinTheWindow() {
    var listener = listener(RAIN, 0.99);

    listener.onInteract(clickAltar());
    for (var repeat = 0; repeat < 4; repeat++) {
      harness.clock.advance(Duration.ofMillis(200));
      listener.onInteract(clickAltar());
    }

    assertThat(tier()).isEqualTo(1);
    assertThat(shards()).isEqualTo(9);
  }

  @Test
  void afterTheWindowTheNextClickUpgradesAgain() {
    var listener = listener(RAIN, 0.99);

    listener.onInteract(clickAltar());
    harness.clock.advance(Duration.ofSeconds(1));
    listener.onInteract(clickAltar());

    assertThat(tier()).isEqualTo(2);
    assertThat(shards()).isEqualTo(7);
  }

  @Test
  void clearSkiesSpendNothing() {
    var listener = listener(CLEAR, 0.99);

    var event = clickAltar();
    listener.onInteract(event);

    assertThat(tier()).isZero();
    assertThat(shards()).isEqualTo(10);
    assertThat(event.useInteractedBlock()).isEqualTo(Event.Result.DENY);
  }

  @Test
  void aFailSpendsShardsAndKeepsTheItem() {
    var listener = listener(RAIN, 0.99);
    listener.onInteract(clickAltar());
    harness.clock.advance(Duration.ofSeconds(1));

    // Storm II fails below 0.1.
    listener(RAIN, 0.05).onInteract(clickAltar());

    assertThat(tier()).isEqualTo(1);
    assertThat(shards()).isEqualTo(7);
  }

  @Test
  void anOffHandClickIsCancelledButAttemptsNothing() {
    var listener = listener(RAIN, 0.99);

    var offHand = click(Action.RIGHT_CLICK_BLOCK, altar, EquipmentSlot.OFF_HAND);
    listener.onInteract(offHand);

    assertThat(offHand.useInteractedBlock()).isEqualTo(Event.Result.DENY);
    assertThat(offHand.useItemInHand()).isEqualTo(Event.Result.DENY);
    assertThat(shards()).isEqualTo(10);
    // The off-hand click did not use up the main hand's attempt.
    listener.onInteract(clickAltar());
    assertThat(tier()).isEqualTo(1);
  }

  @Test
  void airClicksAreIgnored() {
    var listener = listener(RAIN, 0.99);

    var air = click(Action.RIGHT_CLICK_AIR, altar, EquipmentSlot.HAND);
    listener.onInteract(air);

    assertThat(air.useItemInHand()).isNotEqualTo(Event.Result.DENY);
    assertThat(shards()).isEqualTo(10);
  }

  @Test
  void otherBlocksAreIgnored() {
    var listener = listener(RAIN, 0.99);
    var dirt = harness.world.getBlockAt(11, 64, 10);
    dirt.setType(Material.DIRT);

    var event = click(Action.RIGHT_CLICK_BLOCK, dirt, EquipmentSlot.HAND);
    listener.onInteract(event);

    assertThat(event.useInteractedBlock()).isNotEqualTo(Event.Result.DENY);
    assertThat(shards()).isEqualTo(10);
  }

  @Test
  void aReplacedAltarBlockIsNoLongerAnAltar() {
    var listener = listener(RAIN, 0.99);
    altar.setType(Material.DIRT);

    var event = clickAltar();
    listener.onInteract(event);

    assertThat(event.useInteractedBlock()).isNotEqualTo(Event.Result.DENY);
    assertThat(shards()).isEqualTo(10);
  }

  @Test
  void recordsAttemptsForUpgradedFailedAndShatteredOutcomes() {
    var bus = new ShardUpgrades();
    var upgrades = new ArrayList<ShardUpgrades.Upgrade>();
    var attempts = new ArrayList<ShardUpgrades.Attempt>();
    bus.subscribe(upgrades::add);
    bus.subscribeAttempts(attempts::add);

    var location =
        new AltarLocation(harness.world.getKey().asString(), 10, 64, 10, "EMERALD_BLOCK");
    var config =
        new UpgradeConfig(
            List.of(
                new TierRule(1, 0.0, 0.0),
                new TierRule(2, 0.5, 0.25),
                new TierRule(4, 0.1, 0.0),
                new TierRule(6, 0.2, 0.0),
                new TierRule(10, 0.3, 0.0)),
            3,
            "<dark_aqua>Storm <tier>",
            1000);
    var setup =
        new AltarSetup(
            new Altars(List.of(location), Duration.ofSeconds(1)),
            new Upgrades(config),
            harness.scheduler,
            block -> RAIN);

    // 0 -> 1 succeeds.
    new AltarListener(setup, harness.kit(0.99), bus, (_, _, confirm) -> confirm.run())
        .onInteract(clickAltar());
    harness.clock.advance(Duration.ofSeconds(1));
    // 1 -> 2 fails (roll 0.5 in [0.25, 0.75)).
    new AltarListener(setup, harness.kit(0.5), bus, (_, _, confirm) -> confirm.run())
        .onInteract(clickAltar());
    harness.clock.advance(Duration.ofSeconds(1));
    // 1 -> 2 shatters (roll 0.1 < 0.25).
    new AltarListener(setup, harness.kit(0.1), bus, (_, _, confirm) -> confirm.run())
        .onInteract(clickAltar());

    assertThat(upgrades).containsExactly(new ShardUpgrades.Upgrade(player.getUniqueId(), 1));
    assertThat(attempts)
        .containsExactly(
            new ShardUpgrades.Attempt(
                player.getUniqueId(),
                "DIAMOND_SWORD",
                0,
                1,
                ShardUpgrades.Outcome.UPGRADED,
                1,
                "world"),
            new ShardUpgrades.Attempt(
                player.getUniqueId(),
                "DIAMOND_SWORD",
                1,
                2,
                ShardUpgrades.Outcome.FAILED,
                2,
                "world"),
            new ShardUpgrades.Attempt(
                player.getUniqueId(),
                "DIAMOND_SWORD",
                1,
                2,
                ShardUpgrades.Outcome.SHATTERED,
                2,
                "world"));
  }
}
