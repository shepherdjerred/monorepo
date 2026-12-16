package com.shepherdjerred.thestorm.qol.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.qol.domain.grave.Grave;
import com.shepherdjerred.thestorm.qol.domain.grave.GraveContents;
import com.shepherdjerred.thestorm.qol.domain.grave.GraveItem;
import com.shepherdjerred.thestorm.qol.domain.grave.GravePos;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.OptionalInt;
import java.util.UUID;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.ExplosionResult;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Creeper;
import org.bukkit.entity.Display;
import org.bukkit.entity.ItemDisplay;
import org.bukkit.entity.TextDisplay;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.world.ChunkLoadEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

final class GravesPaperTest {

  @TempDir Path directory;
  QolHarness harness;

  @BeforeEach
  void start() {
    harness = QolHarness.start(directory);
  }

  @AfterEach
  void stop() {
    harness.close();
  }

  Block graveBlock() {
    return harness.world.getBlockAt(0, 5, 0);
  }

  /** Alice, carrying a sword, a stack of dirt and a helmet, at 0, 5, 0. */
  PlayerMock aliceWithKit() {
    var alice = harness.playerAt("Alice", 0, 0);
    alice.getInventory().setItem(0, new ItemStack(Material.DIAMOND_SWORD));
    alice.getInventory().setItem(5, new ItemStack(Material.DIRT, 64));
    alice.getInventory().setHelmet(new ItemStack(Material.IRON_HELMET));
    return alice;
  }

  /** Alice dies with her kit and her grave is saved. */
  PlayerMock aliceDies() {
    var alice = aliceWithKit();
    alice.setHealth(0);
    harness.until(() -> harness.graves.ownedBy(alice.getUniqueId()).size() == 1);
    return alice;
  }

  void rightClick(PlayerMock player, Block block) {
    harness
        .server
        .getPluginManager()
        .callEvent(
            new PlayerInteractEvent(
                player, Action.RIGHT_CLICK_BLOCK, null, block, BlockFace.UP, EquipmentSlot.HAND));
  }

  static ItemStack arenaItem(Material type) {
    var stack = new ItemStack(type);
    var meta = stack.getItemMeta();
    meta.getPersistentDataContainer()
        .set(new NamespacedKey("thestorm", "arena_item"), PersistentDataType.BOOLEAN, true);
    stack.setItemMeta(meta);
    return stack;
  }

  /** The grave labels standing in the world. */
  List<TextDisplay> labels() {
    return harness.world.getEntitiesByClass(TextDisplay.class).stream()
        .filter(TextDisplay::isValid)
        .filter(display -> GraveLabels.graveOf(display).isPresent())
        .toList();
  }

  static String plain(TextDisplay display) {
    return PlainTextComponentSerializer.plainText().serialize(display.text());
  }

  /** {@code player} steps to the next block east, as walking past a grave does. */
  void step(PlayerMock player) {
    var from = player.getLocation();
    var to = from.clone().add(1, 0, 0);
    player.teleport(to);
    harness.server.getPluginManager().callEvent(new PlayerMoveEvent(player, from, to));
  }

  void loadGraveChunk() {
    harness
        .server
        .getPluginManager()
        .callEvent(new ChunkLoadEvent(harness.world.getChunkAt(0, 0), false));
  }

  /** The stacks in every saved grave, in storage. */
  int storedStacks() {
    return harness.store.loadAll().join().stream().mapToInt(c -> c.items().size()).sum();
  }

  @Test
  void aDeathLeavesAGraveHoldingTheDropsWithTheirSlots() {
    var alice = aliceDies();

    assertThat(GraveBlocks.idAt(graveBlock())).isPresent();
    var saved = harness.store.loadAll().join();
    assertThat(saved).singleElement().satisfies(this::holdsAlicesKit);
    assertThat(harness.awaitMessage(alice, "Your items are in a grave at 0, 5, 0 in world"))
        .isNotEmpty();
    assertThat(alice.getInventory().isEmpty()).isTrue();
    assertThat(harness.saved).contains(alice.getUniqueId());
  }

  @Test
  void lavaDeathUsesSafeGroundVisitedAfterJoining() {
    var alice = aliceWithKit();
    var joined = alice.getLocation();
    var safe = new Location(harness.world, 30.5, 5, 0.5);
    harness.world.getBlockAt(30, 4, 0).setType(Material.STONE);
    alice.teleport(safe);
    harness.server.getPluginManager().callEvent(new PlayerMoveEvent(alice, joined, safe));
    var lava = new Location(harness.world, 60.5, 5, 0.5);
    harness.world.getBlockAt(60, 5, 0).setType(Material.LAVA);
    alice.teleport(lava);
    harness.server.getPluginManager().callEvent(new PlayerMoveEvent(alice, safe, lava));
    harness
        .server
        .getPluginManager()
        .callEvent(
            new PlayerDeathEvent(
                alice,
                DamageSource.builder(DamageType.LAVA).build(),
                new ArrayList<>(List.of(new ItemStack(Material.DIAMOND, 3))),
                0,
                net.kyori.adventure.text.Component.empty(),
                true));
    harness.until(() -> harness.graves.ownedBy(alice.getUniqueId()).size() == 1);
    assertThat(harness.store.loadAll().join())
        .singleElement()
        .satisfies(contents ->
            assertThat(contents.grave().pos()).isEqualTo(new GravePos("world", 30, 5, 0)));
    assertThat(GraveBlocks.idAt(harness.world.getBlockAt(30, 5, 0))).isPresent();
  }

  void holdsAlicesKit(GraveContents contents) {
    assertThat(contents.grave().ownerName()).isEqualTo("Alice");
    assertThat(contents.grave().pos()).isEqualTo(new GravePos("world", 0, 5, 0));
    assertThat(contents.grave().replaced()).isEqualTo("minecraft:air");
    assertThat(contents.items())
        .extracting(GraveItem::slot)
        .containsExactlyInAnyOrder(OptionalInt.of(0), OptionalInt.of(5), OptionalInt.of(39));
  }

  /** Records what drops a death ends with, after every listener. */
  static final class DropSpy implements org.bukkit.event.Listener {
    final List<ItemStack> drops = new ArrayList<>();

    @org.bukkit.event.EventHandler(priority = org.bukkit.event.EventPriority.MONITOR)
    void onDeath(PlayerDeathEvent event) {
      drops.addAll(event.getDrops().stream().filter(s -> s != null && !s.isEmpty()).toList());
    }
  }

  DropSpy spyOnDrops() {
    var spy = new DropSpy();
    harness
        .server
        .getPluginManager()
        .registerEvents(spy, org.mockbukkit.mockbukkit.MockBukkit.createMockPlugin());
    return spy;
  }

  @Test
  void buriedItemsLeaveTheDropList() {
    var spy = spyOnDrops();
    aliceDies();
    assertThat(spy.drops).isEmpty();
  }

  @Test
  void protectedLandNeverUsesTheUncheckedDeathSpotAndRetainsBelongings() {
    harness.land.noBuilding = location -> true;
    var drops = spyOnDrops();
    var alice = aliceWithKit();
    alice.setLevel(12);
    var event =
        new PlayerDeathEvent(
            alice,
            DamageSource.builder(DamageType.GENERIC).build(),
            new ArrayList<>(
                List.of(
                    new ItemStack(Material.DIAMOND_SWORD),
                    new ItemStack(Material.DIRT, 64),
                    new ItemStack(Material.IRON_HELMET))),
            12,
            net.kyori.adventure.text.Component.empty(),
            true);
    harness.server.getPluginManager().callEvent(event);
    harness.server.getScheduler().performTicks(5);

    assertThat(harness.graves.all()).isEmpty();
    assertThat(graveBlock().getType()).isEqualTo(Material.AIR);
    assertThat(drops.drops).isEmpty();
    assertThat(event.getKeepInventory()).isTrue();
    assertThat(event.getKeepLevel()).isTrue();
    assertThat(event.getDroppedExp()).isZero();
    assertThat(alice.getInventory().getItem(0)).isEqualTo(new ItemStack(Material.DIAMOND_SWORD));
    assertThat(alice.getInventory().getItem(5)).isEqualTo(new ItemStack(Material.DIRT, 64));
    assertThat(alice.getInventory().getHelmet()).isEqualTo(new ItemStack(Material.IRON_HELMET));
    assertThat(alice.getLevel()).isEqualTo(12);
  }

  @Test
  void protectedBoundaryDeathRetainsBelongingsDespiteAdjacentWildernessRoom() {
    harness.land.noBuilding = location -> location.getBlockX() <= 0;
    harness.land.preserved = location -> location.getBlockX() <= 0;
    var alice = aliceWithKit();
    alice.setLevel(12);
    assertThat(harness.world.getBlockAt(1, 5, 0).getType()).isEqualTo(Material.AIR);
    var event =
        new PlayerDeathEvent(
            alice,
            DamageSource.builder(DamageType.GENERIC).build(),
            new ArrayList<>(List.of(new ItemStack(Material.DIAMOND_SWORD))),
            12,
            net.kyori.adventure.text.Component.empty(),
            true);
    harness.server.getPluginManager().callEvent(event);
    harness.server.getScheduler().performTicks(5);

    assertThat(harness.graves.all()).isEmpty();
    assertThat(harness.world.getBlockAt(1, 5, 0).getType()).isEqualTo(Material.AIR);
    assertThat(event.getKeepInventory()).isTrue();
    assertThat(event.getKeepLevel()).isTrue();
    assertThat(event.getDroppedExp()).isZero();
    assertThat(event.getDrops()).isEmpty();
    assertThat(alice.getInventory().getItem(0)).isEqualTo(new ItemStack(Material.DIAMOND_SWORD));
    assertThat(alice.getLevel()).isEqualTo(12);
  }

  @Test
  void protectedDeathWithNoItemsStillRetainsExperience() {
    harness.land.noBuilding = location -> location.getBlockX() <= 0;
    harness.land.preserved = location -> location.getBlockX() <= 0;
    var alice = harness.playerAt("Alice", 0, 0);
    alice.setLevel(12);
    var event =
        new PlayerDeathEvent(
            alice,
            DamageSource.builder(DamageType.GENERIC).build(),
            new ArrayList<>(),
            12,
            net.kyori.adventure.text.Component.empty(),
            true);
    harness.server.getPluginManager().callEvent(event);

    assertThat(harness.graves.all()).isEmpty();
    assertThat(event.getKeepInventory()).isTrue();
    assertThat(event.getKeepLevel()).isTrue();
    assertThat(event.getDroppedExp()).isZero();
    assertThat(alice.getLevel()).isEqualTo(12);
  }

  @Test
  void aDeathInASealedWorldLeavesNoGraveAndKeepsVanillaDrops() {
    var spy = spyOnDrops();
    harness.sealed.seal("arena");
    var arena = harness.server.addSimpleWorld("arena");
    arena.loadChunk(0, 0);
    var bob = harness.server.addPlayer("Bob");
    bob.teleport(new Location(arena, 0.5, 5, 0.5));
    bob.getInventory().setItem(0, new ItemStack(Material.DIAMOND_SWORD));

    bob.setHealth(0);
    harness.server.getScheduler().performTicks(5);

    assertThat(harness.graves.all()).isEmpty();
    assertThat(spy.drops)
        .singleElement()
        .satisfies(stack -> assertThat(stack.getType()).isEqualTo(Material.DIAMOND_SWORD));
  }

  @Test
  void anEmptyInventoryLeavesNoGrave() {
    var bob = harness.playerAt("Bob", 3, 3);
    bob.setHealth(0);
    harness.server.getScheduler().performTicks(5);

    assertThat(harness.graves.all()).isEmpty();
  }

  @Test
  void arenaItemsNeverGoIntoAGrave() {
    var spy = spyOnDrops();
    var bob = harness.playerAt("Bob", 3, 3);
    bob.getInventory().setItem(0, arenaItem(Material.IRON_SWORD));
    bob.getInventory().setItem(1, new ItemStack(Material.DIRT, 5));

    bob.setHealth(0);
    harness.until(() -> harness.graves.ownedBy(bob.getUniqueId()).size() == 1);

    assertThat(harness.graves.all())
        .singleElement()
        .satisfies(c -> assertThat(c.items()).hasSize(1));
    assertThat(spy.drops)
        .singleElement()
        .satisfies(s -> assertThat(ArenaTags.isArenaItem(s)).isTrue());
  }

  @Test
  void aDeathCarryingOnlyArenaItemsLeavesNoGrave() {
    var spy = spyOnDrops();
    var bob = harness.playerAt("Bob", 3, 3);
    bob.getInventory().setItem(0, arenaItem(Material.IRON_SWORD));

    bob.setHealth(0);
    harness.server.getScheduler().performTicks(5);

    assertThat(harness.graves.all()).isEmpty();
    assertThat(harness.world.getBlockAt(3, 5, 3).getType()).isEqualTo(Material.AIR);
    assertThat(spy.drops).hasSize(1);
  }

  @Test
  void theOwnerGetsEverythingBackIntoTheSameSlots() {
    var alice = aliceDies();
    alice.respawn();
    harness.saved.clear();

    rightClick(alice, graveBlock());
    harness.until(() -> harness.graves.all().isEmpty());

    var inventory = alice.getInventory();
    assertThat(inventory.getItem(0)).isEqualTo(new ItemStack(Material.DIAMOND_SWORD));
    assertThat(inventory.getItem(5)).isEqualTo(new ItemStack(Material.DIRT, 64));
    assertThat(inventory.getHelmet()).isEqualTo(new ItemStack(Material.IRON_HELMET));
    assertThat(graveBlock().getType()).isEqualTo(Material.AIR);
    assertThat(harness.store.loadAll().join()).isEmpty();
    assertThat(harness.saved).contains(alice.getUniqueId());
  }

  @Test
  void anEmptiedPreservedGraveRetainsItsMarkerAndRowUntilCleanupCanResume() {
    var alice = aliceDies();
    alice.respawn();
    harness.land.preserved = location -> true;
    rightClick(alice, graveBlock());
    harness.until(
        () -> harness.graves.all().size() == 1 && harness.graves.all().getFirst().isEmpty());

    assertThat(alice.getInventory().getItem(0)).isEqualTo(new ItemStack(Material.DIAMOND_SWORD));
    assertThat(GraveBlocks.idAt(graveBlock())).isPresent();
    assertThat(harness.store.loadAll().join())
        .singleElement()
        .satisfies(contents -> assertThat(contents.items()).isEmpty());

    harness.land.preserved = location -> false;
    harness
        .server
        .getPluginManager()
        .callEvent(new ChunkLoadEvent(harness.world.getChunkAt(0, 0), false));
    harness.until(() -> harness.graves.all().isEmpty());
    assertThat(graveBlock().getType()).isEqualTo(Material.AIR);
    assertThat(harness.store.loadAll().join()).isEmpty();
  }

  @Test
  void preservationDefersGraveExpiryAndItsItemProjection() {
    aliceDies();
    harness.until(() -> labels().size() == 1);
    harness.land.preserved = location -> true;
    harness.clock.advance(Duration.ofDays(7));
    harness
        .server
        .getPluginManager()
        .callEvent(new ChunkLoadEvent(harness.world.getChunkAt(0, 0), false));
    harness.server.getScheduler().performTicks(20);

    assertThat(GraveBlocks.idAt(graveBlock())).isPresent();
    assertThat(plain(labels().getFirst())).endsWith("Breaking open");
    assertThat(harness.store.pendingDrops().join()).isEmpty();
    assertThat(harness.store.loadAll().join())
        .singleElement()
        .satisfies(contents -> assertThat(contents.items()).hasSize(3));

    harness.land.preserved = location -> false;
    harness
        .server
        .getPluginManager()
        .callEvent(new ChunkLoadEvent(harness.world.getChunkAt(0, 0), false));
    harness.until(() -> harness.store.pendingDrops().join().size() == 3);
    harness.until(() -> graveBlock().getType() == Material.AIR);
    harness.until(() -> harness.world.getEntitiesByClass(ItemDisplay.class).size() == 3);
    assertThat(harness.world.getEntitiesByClass(ItemDisplay.class)).hasSize(3);
  }

  @Test
  void strangersAreLockedOutUntilTheLockEnds() {
    aliceDies();
    var bob = harness.playerAt("Bob", 2, 0);

    rightClick(bob, graveBlock());

    assertThat(QolHarness.messages(bob))
        .anySatisfy(m -> assertThat(m).contains("Alice's grave. It opens to everyone in 2h"));
    assertThat(harness.graves.all())
        .singleElement()
        .satisfies(c -> assertThat(c.items()).hasSize(3));
  }

  @Test
  void anOperatorWithoutTheNodeIsLockedOutToo() {
    aliceDies();
    var op = harness.playerAt("Op", 2, 0);
    op.setOp(true);

    assertThat(op.hasPermission(QolPermissions.GRAVES_ADMIN)).isFalse();
    rightClick(op, graveBlock());

    assertThat(QolHarness.messages(op))
        .anySatisfy(m -> assertThat(m).contains("opens to everyone"));
    assertThat(op.hasPermission(QolPermissions.GRAVES)).isTrue();
    assertThat(op.hasPermission(QolPermissions.SORT)).isTrue();
  }

  @Test
  void afterTheLockAStrangerTakesOnlyWhatFits() {
    aliceDies();
    var bob = harness.playerAt("Bob", 2, 0);
    for (var slot = 1; slot < 36; slot++) {
      bob.getInventory().setItem(slot, new ItemStack(Material.STONE, 64));
    }
    harness.clock.advance(Duration.ofHours(2));

    harness.until(() -> {
      rightClick(bob, graveBlock());
      return QolHarness.messages(bob).stream().anyMatch(message -> message.contains("2 are left"));
    });

    assertThat(bob.getInventory().getItem(0)).isNotNull();
    assertThat(harness.graves.all())
        .singleElement()
        .satisfies(c -> assertThat(c.items()).hasSize(2));
    assertThat(storedStacks()).isEqualTo(2);

    rightClick(bob, graveBlock());
    assertThat(QolHarness.messages(bob)).contains("[Graves]: Your inventory is full.");
  }

  @Test
  void clickingAGraveBeingSavedLeavesItsHead() {
    var alice = aliceWithKit();
    var bob = harness.playerAt("Bob", 2, 0);
    alice.setHealth(0);

    rightClick(bob, graveBlock());

    assertThat(QolHarness.messages(bob))
        .contains("[Graves]: This grave is still being dug; try again in a moment.");
    assertThat(GraveBlocks.idAt(graveBlock())).isPresent();
    harness.until(() -> harness.graves.all().size() == 1);
    assertThat(GraveBlocks.idAt(graveBlock())).isPresent();
  }

  @Test
  void dyingAgainWhileTheFirstGraveIsSavingNeverDoublesItems() {
    var alice = aliceWithKit();
    alice.setHealth(0);
    alice.respawn();
    var drops = spyOnDrops();
    alice.getInventory().setItem(3, new ItemStack(Material.APPLE, 2));
    alice.setHealth(0);

    harness.until(() -> harness.graves.ownedBy(alice.getUniqueId()).size() == 1);

    assertThat(storedStacks()).isEqualTo(3);
    assertThat(drops.drops).containsExactly(new ItemStack(Material.APPLE, 2));
    assertThat(harness.graves.all()).extracting(c -> c.grave().pos()).doesNotHaveDuplicates();
    assertThat(alice.getInventory().isEmpty()).isTrue();
  }

  @Test
  void aFailedSaveKeepsTheDeathHandoffForRetry() {
    harness.store.failCreate = true;
    var alice = aliceWithKit();

    alice.setHealth(0);
    harness.awaitMessage(alice, "waiting for storage");
    harness.server.getScheduler().performTicks(5);

    var inventory = alice.getInventory();
    var total =
        java.util.Arrays.stream(inventory.getContents())
            .filter(s -> s != null && !s.isEmpty())
            .mapToInt(ItemStack::getAmount)
            .sum();
    assertThat(total).isZero();
    assertThat(GraveHandoff.death(alice)).isPresent();
    assertThat(harness.graves.all()).isEmpty();
    assertThat(GraveBlocks.idAt(graveBlock())).isPresent();
    assertThat(harness.store.loadAll().join()).isEmpty();
  }

  @Test
  void stoppingAfterTheHandoffCommitKeepsOneStoredCopy() {
    aliceWithKit().setHealth(0);
    harness.until(() -> harness.store.loadAll().join().size() == 1);

    harness.close();
    harness = QolHarness.start(directory);

    assertThat(harness.store.loadAll().join())
        .singleElement()
        .satisfies(c -> assertThat(c.items()).hasSize(3));
  }

  @Test
  void graveBlocksSurviveBreakingAndExplosions() {
    aliceDies();
    var bob = harness.playerAt("Bob", 2, 0);
    var next = harness.world.getBlockAt(1, 4, 0);

    var breaking = new BlockBreakEvent(graveBlock(), bob);
    harness.server.getPluginManager().callEvent(breaking);
    var creeper = harness.world.spawn(bob.getLocation(), Creeper.class);
    var blown = new ArrayList<>(List.of(graveBlock(), next));
    var explosion =
        new EntityExplodeEvent(creeper, bob.getLocation(), blown, 1f, ExplosionResult.DESTROY);
    harness.server.getPluginManager().callEvent(explosion);

    assertThat(breaking.isCancelled()).isTrue();
    assertThat(explosion.blockList()).containsExactly(next);
  }

  @Test
  void gravesGoOnlyWhereTheOwnerMayBuild() {
    harness.land.noBuilding = location -> location.getBlockX() <= 0;
    var alice = aliceWithKit();

    alice.setHealth(0);
    harness.until(() -> harness.graves.ownedBy(alice.getUniqueId()).size() == 1);

    var pos = harness.graves.all().getFirst().grave().pos();
    assertThat(pos).isEqualTo(new GravePos("world", 1, 5, 0));
    assertThat(graveBlock().getType()).isEqualTo(Material.AIR);
  }

  @Test
  void withNowhereToBuildNoGraveReplacesProtectedLand() {
    harness.land.noBuilding = location -> true;
    var alice = aliceWithKit();

    alice.setHealth(0);
    harness.server.getScheduler().performTicks(5);

    assertThat(harness.graves.all()).isEmpty();
    assertThat(graveBlock().getType()).isEqualTo(Material.AIR);
  }

  @Test
  void gravesNeverReplaceWaterOrLight() {
    graveBlock().setType(Material.WATER);
    harness.world.getBlockAt(-1, 5, 0).setType(Material.LIGHT);
    var alice = aliceWithKit();

    alice.setHealth(0);
    harness.until(() -> harness.graves.ownedBy(alice.getUniqueId()).size() == 1);

    var pos = harness.graves.all().getFirst().grave().pos();
    assertThat(pos).isNotIn(new GravePos("world", 0, 5, 0), new GravePos("world", -1, 5, 0));
    assertThat(graveBlock().getType()).isEqualTo(Material.WATER);
    assertThat(harness.world.getBlockAt(-1, 5, 0).getType()).isEqualTo(Material.LIGHT);
  }

  @Test
  void aGraveWhoseBlockWasLostGetsItBackWhenItsChunkLoads() {
    var id = new UUID(0, 7);
    var owner = new UUID(0, 8);
    var grave =
        new GraveContents(
            new Grave(
                id,
                owner,
                "Carol",
                new GravePos("world", 4, 5, 4),
                harness.clock.instant(),
                "minecraft:air"),
            List.of(
                new GraveItem(
                    0, OptionalInt.empty(), ItemCodec.encode(new ItemStack(Material.APPLE, 3)))));
    harness.store.create(grave).join();
    harness.close();

    harness = QolHarness.start(directory);
    // Startup reconciles loaded chunks; a later chunk-load event is idempotent.
    assertThat(GraveBlocks.idAt(harness.world.getBlockAt(4, 5, 4))).contains(id);
    harness.world.loadChunk(0, 0);
    harness
        .server
        .getPluginManager()
        .callEvent(new ChunkLoadEvent(harness.world.getChunkAt(0, 0), false));

    assertThat(GraveBlocks.idAt(harness.world.getBlockAt(4, 5, 4))).contains(id);
    assertThat(harness.graves.get(id)).contains(grave);
  }

  @Test
  void restoredGravesCannotRecreateMarkersAfterTheirLandBecomesProtected() {
    aliceDies();
    var stored = harness.graves.all().getFirst();
    var before = harness.recordedChanges.size();
    graveBlock().setType(Material.AIR);
    harness.land.noBuilding = location -> true;

    harness
        .server
        .getPluginManager()
        .callEvent(new ChunkLoadEvent(harness.world.getChunkAt(0, 0), false));

    assertThat(graveBlock().getType()).isEqualTo(Material.AIR);
    assertThat(harness.graves.get(stored.grave().id())).contains(stored);
    assertThat(harness.recordedChanges).hasSize(before);
  }

  @Test
  void graveMarkerPlacementAndRemovalHaveExplicitAuditActors() {
    var alice = aliceDies();
    assertThat(harness.recordedChanges)
        .anySatisfy(change -> {
          assertThat(change.actor()).isEqualTo("#storm-graves");
          assertThat(change.before().getMaterial()).isEqualTo(Material.AIR);
          assertThat(change.after().getMaterial()).isEqualTo(Material.PLAYER_HEAD);
        });
    rightClick(alice, graveBlock());
    harness.until(() -> harness.graves.all().isEmpty());
    assertThat(harness.recordedChanges)
        .anySatisfy(change -> {
          assertThat(change.actor()).isEqualTo("#storm-graves");
          assertThat(change.before().getMaterial()).isEqualTo(Material.PLAYER_HEAD);
          assertThat(change.after().getMaterial()).isEqualTo(Material.AIR);
        });
  }

  @Test
  void anExpiredGraveBreaksOpenInItsOwnChunkAndTellsTheOwner() {
    var alice = aliceDies();
    harness.clock.advance(Duration.ofDays(7));

    harness
        .server
        .getPluginManager()
        .callEvent(new ChunkLoadEvent(harness.world.getChunkAt(0, 0), false));
    harness.until(() -> harness.store.pendingDrops().join().size() == 3);
    harness.until(() -> graveBlock().getType() == Material.AIR);
    harness.until(() -> harness.world.getEntitiesByClass(ItemDisplay.class).size() == 3);

    assertThat(graveBlock().getType()).isEqualTo(Material.AIR);
    assertThat(harness.world.getEntitiesByClass(ItemDisplay.class)).hasSize(3);
    assertThat(harness.store.loadAll().join())
        .singleElement()
        .satisfies(c -> assertThat(c.items()).isEmpty());
    assertThat(harness.awaitMessage(alice, "broke open after 7d")).isNotEmpty();
  }

  @Test
  void anOfflineOwnerHearsAboutTheirExpiredGraveWhenTheyJoin() {
    var alice = aliceDies();
    var id = alice.getUniqueId();
    alice.disconnect();
    harness.clock.advance(Duration.ofDays(7));

    harness
        .server
        .getPluginManager()
        .callEvent(new ChunkLoadEvent(harness.world.getChunkAt(0, 0), false));
    harness.until(() -> harness.store.pendingDrops().join().size() == 3);

    var back = new PlayerMock(harness.server, "Alice", id);
    harness.server.addPlayer(back);
    assertThat(harness.awaitMessage(back, "broke open after 7d")).isNotEmpty();
    assertThat(harness.store.listNotices(id).join()).isEmpty();
  }

  @Test
  void gravesListsYourGravesWithCoordinates() {
    var alice = aliceDies();
    alice.respawn();
    QolHarness.messages(alice);

    alice.performCommand("graves");

    assertThat(QolHarness.messages(alice))
        .contains(
            "[Graves]: Your graves:", "[Graves]: 1. 0, 5, 0 in world: only you can open it for 2h");
  }

  @Test
  void leftClickingAGraveDescribesIt() {
    aliceDies();
    var bob = harness.playerAt("Bob", 2, 0);

    harness
        .server
        .getPluginManager()
        .callEvent(
            new PlayerInteractEvent(
                bob,
                Action.LEFT_CLICK_BLOCK,
                null,
                graveBlock(),
                BlockFace.UP,
                EquipmentSlot.HAND));

    assertThat(QolHarness.messages(bob))
        .contains(
            "[Graves]: Alice's grave holds 3 stacks: only Alice can open it for 2h. Right-click"
                + " to open it.");
  }

  @Test
  void aDeathPutsAnOwnerOnlyLabelAboveTheGrave() {
    aliceDies();
    var id = harness.graves.all().getFirst().grave().id();

    harness.until(() -> labels().size() == 1);
    var label = labels().getFirst();
    assertThat(GraveLabels.graveOf(label)).contains(id);
    assertThat(plain(label)).isEqualTo("☠ Alice's grave\nOwner only · unlocks in 2h");
    assertThat(label.getLocation().getY()).isEqualTo(5.9);
    assertThat(label.getBillboard()).isEqualTo(Display.Billboard.CENTER);
    assertThat(label.isPersistent()).isFalse();
  }

  @Test
  void theLabelOpensToEveryoneOnceTheLockEnds() {
    aliceDies();
    harness.until(() -> labels().size() == 1);
    var bob = harness.playerAt("Bob", 2, 0);

    harness.clock.advance(Duration.ofMinutes(20));
    step(bob);
    assertThat(plain(labels().getFirst())).endsWith("Owner only · unlocks in 1h 40m");

    harness.clock.advance(Duration.ofMinutes(100));
    step(bob);
    assertThat(labels())
        .singleElement()
        .satisfies(
            label -> assertThat(plain(label)).endsWith("Open to everyone · expires in 6d 22h"));
  }

  @Test
  void theLabelGoesWhenTheGraveIsEmptied() {
    var alice = aliceDies();
    harness.until(() -> labels().size() == 1);
    alice.respawn();

    rightClick(alice, graveBlock());
    harness.until(() -> harness.graves.all().isEmpty());

    assertThat(labels()).isEmpty();
  }

  @Test
  void theLabelGoesWhenTheGraveBreaksOpen() {
    aliceDies();
    harness.until(() -> labels().size() == 1);
    harness.clock.advance(Duration.ofDays(7));

    loadGraveChunk();
    harness.until(() -> graveBlock().getType() == Material.AIR);

    assertThat(labels()).isEmpty();
  }

  @Test
  void aLostLabelComesBackAndStrayLabelsGoWhenTheChunkLoads() {
    aliceDies();
    var id = harness.graves.all().getFirst().grave().id();
    harness.until(() -> labels().size() == 1);
    labels().getFirst().remove();
    harness.world.spawn(
        new Location(harness.world, 3.5, 5.9, 3.5),
        TextDisplay.class,
        stray ->
            stray
                .getPersistentDataContainer()
                .set(GraveLabels.KEY, PersistentDataType.STRING, new UUID(0, 99).toString()));

    loadGraveChunk();

    assertThat(labels())
        .singleElement()
        .satisfies(label -> assertThat(GraveLabels.graveOf(label)).contains(id));
  }

  @Test
  void anAccountResetHidesItsLabelsImmediately() {
    var alice = aliceDies();
    harness.until(() -> labels().size() == 1);

    java.util.Objects.requireNonNull(harness.paper).resetGraveLabels(alice.getUniqueId());
    harness.graves.reset(alice.getUniqueId());

    assertThat(labels()).isEmpty();
  }

  @Test
  void chunkReconciliationRemovesTrackedLabelsWhoseGravesAreGone() {
    var alice = aliceDies();
    harness.until(() -> labels().size() == 1);
    harness.graves.reset(alice.getUniqueId());

    loadGraveChunk();

    assertThat(labels()).isEmpty();
  }

  @Test
  void openingALeftoverHeadRemovesItsTrackedLabel() {
    var alice = aliceDies();
    harness.until(() -> labels().size() == 1);
    harness.graves.reset(alice.getUniqueId());

    rightClick(alice, graveBlock());

    assertThat(graveBlock().getType()).isEqualTo(Material.AIR);
    assertThat(labels()).isEmpty();
  }

  @Test
  void anExistingHeadRestoresItsLabelWhenBuildingIsDenied() {
    aliceDies();
    harness.until(() -> labels().size() == 1);
    labels().getFirst().remove();
    harness.land.noBuilding = location -> true;

    loadGraveChunk();

    assertThat(labels()).hasSize(1);
    assertThat(GraveBlocks.idAt(graveBlock())).isPresent();
  }

  @Test
  void turningTheRolloutOffRemovesEveryLabel() {
    aliceDies();
    harness.until(() -> labels().size() == 1);
    var bob = harness.playerAt("Bob", 2, 0);

    harness.labelsOn.set(false);
    harness.clock.advance(Duration.ofMinutes(1));
    step(bob);
    harness.until(() -> labels().isEmpty());

    loadGraveChunk();
    step(bob);
    harness.server.getScheduler().performTicks(5);
    assertThat(labels()).isEmpty();
    assertThat(GraveBlocks.idAt(graveBlock())).isPresent();
  }

  @Test
  void aFlagsOutageKeepsTheLabelsAsTheyAre() {
    aliceDies();
    harness.until(() -> labels().size() == 1);
    var bob = harness.playerAt("Bob", 2, 0);

    harness.flagsDown.set(true);
    harness.clock.advance(Duration.ofMinutes(1));
    step(bob);
    harness.server.getScheduler().performTicks(5);
    loadGraveChunk();

    assertThat(labels()).hasSize(1);
  }

  @Test
  void netherDeathUnderBedrockCeilingNeverPlacesGraveOnRoof() {
    var nether = new WorldMock(Material.AIR, 0, 256, 0);
    nether.setName("world_nether");
    nether.setEnvironment(World.Environment.NETHER);
    harness.server.addWorld(nether);
    for (var x = -5; x <= 5; x++) {
      for (var z = -5; z <= 5; z++) {
        for (var y = 120; y <= 126; y++) {
          nether.getBlockAt(x, y, z).setType(Material.NETHERRACK);
        }
        nether.getBlockAt(x, 127, z).setType(Material.BEDROCK);
      }
    }
    // Single open spot below the bedrock ceiling at (2, 125, 0), further from (0, 126, 0) than the
    // roof (0, 128, 0).
    nether.getBlockAt(2, 125, 0).setType(Material.AIR);
    var alice = harness.server.addPlayer("Alice");
    alice.teleport(new Location(nether, 0.5, 126, 0.5));
    alice.getInventory().setItem(0, new ItemStack(Material.DIAMOND_SWORD));

    alice.setHealth(0);
    harness.until(() -> harness.graves.ownedBy(alice.getUniqueId()).size() == 1);

    var grave = harness.graves.ownedBy(alice.getUniqueId()).getFirst();
    assertThat(grave.pos().y()).isLessThan(128);
    assertThat(grave.pos()).isEqualTo(new GravePos("world_nether", 2, 125, 0));
  }

  @Test
  void unreadableStorageStopsQol() {
    harness.close();
    harness = QolHarness.start(directory, true);

    harness.until(() ->
        PlayerDeathEvent.getHandlerList().getRegisteredListeners().length == 0
            && !harness.graves.isLoaded());
  }
}
