package com.shepherdjerred.thestorm.core.snapshot;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import java.time.InstantSource;
import java.util.concurrent.atomic.AtomicReference;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class PlayerSessionsTest {
  private final ManualScheduler main = new ManualScheduler();
  private final PlayerSessions sessions = new PlayerSessions();
  private final org.mockbukkit.mockbukkit.ServerMock server = MockBukkit.mock();

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private SnapshotKeeper unloaded(PlayerSessions.Mode mode) {
    var plugin = MockBukkit.createMockPlugin(mode.name());
    var parts =
        new SnapshotKeeper.Parts(
            plugin,
            main,
            InstantSource.fixed(Instant.EPOCH),
            new MemorySnapshotStore(),
            new RestoreMarker(plugin, "restored"),
            new MemorySavedData());
    return new SnapshotKeeper(parts, sessions, mode, ignored -> false);
  }

  private SnapshotKeeper create(PlayerSessions.Mode mode) {
    var result = unloaded(mode);
    result.load(() -> {});
    main.settle();
    return result;
  }

  private org.bukkit.entity.Player alice() {
    var player = server.addPlayer();
    player.setGameMode(GameMode.SURVIVAL);
    player.getInventory().setItem(0, ItemStack.of(Material.DIAMOND_SWORD));
    return player;
  }

  @Test
  void recoveryAndReturnsWaitForBothBooksBeforeAllowingPlayerChanges() {
    var arena = unloaded(PlayerSessions.Mode.ARENA);
    var rwf = unloaded(PlayerSessions.Mode.RWF);
    var player = alice();
    var id = player.getUniqueId();
    var events = new java.util.ArrayList<String>();
    sessions.onReturn(ignored -> events.add("returned"));
    sessions.returned(id);
    arena.load(() -> {
      assertThat(sessions.frozen(id)).isFalse();
      events.add("arena");
    });
    main.settle();
    assertThat(events).isEmpty();
    assertThat(sessions.frozen(id)).isTrue();
    assertThat(arena.recover(player, true)).isEqualTo(SnapshotKeeper.Outcome.PROOF_PENDING);
    assertThat(arena.joinedFromDisk(id)).isTrue();
    rwf.load(() -> events.add("rwf"));
    main.settle();
    assertThat(events).containsExactly("arena", "rwf", "returned");
    assertThat(sessions.frozen(id)).isFalse();
  }

  @Test
  void anotherModeCannotCaptureDuringAdmissionOrRestoreConfirmation() {
    var arena = create(PlayerSessions.Mode.ARENA);
    var rwf = create(PlayerSessions.Mode.RWF);
    var player = alice();
    var id = player.getUniqueId();
    var accepted = new AtomicReference<@Nullable Boolean>();
    arena.captureFrozen(player, "duel", kit -> accepted.set(kit.isPresent()));
    rwf.capture(player, "rwf", ok -> assertThat(ok).isFalse());
    assertThat(rwf.holds(id)).isFalse();
    assertThat(sessions.blocked(PlayerSessions.Mode.CREATIVE, id)).isTrue();
    assertThat(player.getInventory().contains(Material.DIAMOND_SWORD, 1)).isTrue();
    arena.restore(player);
    assertThat(sessions.blocked(PlayerSessions.Mode.RWF, id)).isTrue();
    main.settle();
    assertThat(accepted.get()).isFalse();
    assertThat(sessions.occupied(id)).isFalse();
    assertThat(player.getInventory().contains(Material.DIAMOND_SWORD, 1)).isTrue();
  }

  @Test
  void aPrivilegedBodyCannotBecomeAMatchKit() {
    var player = alice();
    var keeper = create(PlayerSessions.Mode.ARENA);
    player.setInvulnerable(true);
    keeper.capture(player, "match", ok -> assertThat(ok).isFalse());
    player.setInvulnerable(false);
    player.setGameMode(GameMode.CREATIVE);
    keeper.capture(player, "match", ok -> assertThat(ok).isFalse());
    assertThat(keeper.holds(player.getUniqueId())).isFalse();
    assertThat(player.getInventory().contains(Material.DIAMOND_SWORD, 1)).isTrue();
  }

  @Test
  void randomizedHandoffsConserveEquipmentExperienceAndPosition() {
    var arena = create(PlayerSessions.Mode.ARENA);
    var rwf = create(PlayerSessions.Mode.RWF);
    var player = alice();
    var id = player.getUniqueId();
    var random = new java.util.Random(1286);
    var survival = player.getWorld();
    var game = server.addSimpleWorld("temporary");
    for (int i = 0; i < 30; i++) {
      var source = new org.bukkit.Location(survival, i + 0.25, 65, -i + 0.75, 45, 15);
      assertThat(player.teleport(source)).isTrue();
      int slot = random.nextInt(9);
      player.getInventory().setHeldItemSlot(slot);
      player.setLevel(i + 1);
      var tool = ItemStack.of(Material.DIAMOND_PICKAXE);
      tool.addUnsafeEnchantment(org.bukkit.enchantments.Enchantment.UNBREAKING, 3);
      var damage = (org.bukkit.inventory.meta.Damageable) tool.getItemMeta();
      damage.setDamage(1 + random.nextInt(500));
      tool.setItemMeta(damage);
      player.getInventory().setItem(slot, tool);
      var original = player.getInventory().getContents();
      boolean chooseArena = random.nextBoolean();
      var first = chooseArena ? arena : rwf;
      var other = chooseArena ? rwf : arena;
      first.capture(player, "first", ignored -> {});
      assertThat(sessions.frozen(id)).isTrue();
      assertThat(player.getInventory().getContents()).containsExactly(original);
      other.capture(player, "other", ok -> assertThat(ok).isFalse());
      if (random.nextBoolean()) {
        main.settle();
        assertThat(player.getInventory().isEmpty()).isTrue();
        assertThat(player.teleport(game.getSpawnLocation())).isTrue();
        player.getInventory().setItem(0, ItemStack.of(Material.EMERALD, 32));
        player.setLevel(100);
      }
      first.restore(player);
      other.capture(player, "other", ok -> assertThat(ok).isFalse());
      main.settle();
      assertThat(sessions.occupied(id)).isFalse();
      assertThat(sessions.frozen(id)).isFalse();
      assertThat(player.getInventory().getContents()).containsExactly(original);
      assertThat(player.getInventory().getHeldItemSlot()).isEqualTo(slot);
      assertThat(player.getLevel()).isEqualTo(i + 1);
      assertThat(((org.bukkit.entity.Entity) player).getLocation()).isEqualTo(source);
    }
  }
}
