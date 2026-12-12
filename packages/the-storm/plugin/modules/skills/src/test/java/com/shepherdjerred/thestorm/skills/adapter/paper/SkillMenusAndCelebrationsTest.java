package com.shepherdjerred.thestorm.skills.adapter.paper;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillMenuHolder;
import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillMenuListener;
import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillMenus;
import com.shepherdjerred.thestorm.skills.app.MilestoneClaimStore;
import com.shepherdjerred.thestorm.skills.app.SkillLevelUp;
import com.shepherdjerred.thestorm.skills.domain.MilestoneClaim;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillPreferences;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class SkillMenusAndCelebrationsTest {

  private static final PlainTextComponentSerializer PLAIN =
      PlainTextComponentSerializer.plainText();

  @TempDir Path tempDir;
  private SkillsTestHarness harness;
  private InMemoryClaimStore claims;
  private SkillMenus menus;
  private SkillMenuListener listener;
  private Celebrations celebrations;
  private SkillsCommands commands;

  @BeforeEach
  void setUp() {
    harness = new SkillsTestHarness(tempDir);
    claims = new InMemoryClaimStore();
    harness.context.services().provide(MilestoneClaimStore.class, claims);
    menus = new SkillMenus(harness.runtime, harness.runtime.fx());
    listener = new SkillMenuListener(menus);
    celebrations = new Celebrations(harness.runtime, harness.runtime.fx());
    commands = new SkillsCommands(harness.runtime, menus);
    var pm = harness.server.getPluginManager();
    pm.registerEvents(listener, harness.context.plugin());
    pm.registerEvents(celebrations, harness.context.plugin());
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  @Test
  void overviewMenuCancelsClickAndDragAndOpensSkillDetail() {
    var world = harness.server.getWorld("world");
    var player = harness.playerIn(world, "Alice");
    harness.setLevel(player, Skill.MINING, 300);

    menus.openOverview(player);
    harness.server.getScheduler().performTicks(1);

    var top = player.getOpenInventory().getTopInventory();
    var overview = assertInstanceOf(SkillMenuHolder.Overview.class, top.getHolder());
    assertEquals(SkillMenus.OVERVIEW_SIZE, top.getSize());
    assertEquals(20, overview.skillSlots().size());
    assertNotNull(top.getItem(0)); // Gathering banner

    var drag =
        new InventoryDragEvent(
            player.getOpenInventory(),
            ItemStack.of(Material.STONE),
            ItemStack.of(Material.STONE),
            false,
            Map.of(2, ItemStack.of(Material.STONE)));
    harness.server.getPluginManager().callEvent(drag);
    assertTrue(drag.isCancelled());

    int miningSlot =
        overview.skillSlots().entrySet().stream()
            .filter(e -> e.getValue() == Skill.MINING)
            .map(Map.Entry::getKey)
            .findFirst()
            .orElseThrow();
    var click =
        new InventoryClickEvent(
            player.getOpenInventory(),
            InventoryType.SlotType.CONTAINER,
            miningSlot,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    harness.server.getPluginManager().callEvent(click);
    assertTrue(click.isCancelled());

    var detail =
        assertInstanceOf(
            SkillMenuHolder.Detail.class, player.getOpenInventory().getTopInventory().getHolder());
    assertEquals(Skill.MINING, detail.skill());

    // Click tier-2 active ability (vein_pulse, Lv 250) to equip it
    int veinPulseSlot =
        detail.abilitySlots().entrySet().stream()
            .filter(e -> e.getValue().equals("vein_pulse"))
            .map(Map.Entry::getKey)
            .findFirst()
            .orElseThrow();
    var equipClick =
        new InventoryClickEvent(
            player.getOpenInventory(),
            InventoryType.SlotType.CONTAINER,
            veinPulseSlot,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    harness.server.getPluginManager().callEvent(equipClick);
    harness.server.getScheduler().performTicks(1);

    assertEquals(
        "vein_pulse", harness.runtime.loadout(player.getUniqueId(), Skill.MINING).equippedActive());
  }

  @Test
  void preferencesMenuTogglesSettings() {
    var world = harness.server.getWorld("world");
    var player = harness.playerIn(world, "Bob");

    menus.openPreferences(player);
    assertInstanceOf(
        SkillMenuHolder.Preferences.class, player.getOpenInventory().getTopInventory().getHolder());

    var toggleActionBar =
        new InventoryClickEvent(
            player.getOpenInventory(),
            InventoryType.SlotType.CONTAINER,
            SkillMenus.PREFS_ACTION_BAR_SLOT,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    harness.server.getPluginManager().callEvent(toggleActionBar);
    harness.server.getScheduler().performTicks(1);

    assertFalse(harness.runtime.preferences(player.getUniqueId()).actionBarXp());

    var cycleTrigger =
        new InventoryClickEvent(
            player.getOpenInventory(),
            InventoryType.SlotType.CONTAINER,
            SkillMenus.PREFS_TRIGGER_SLOT,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    harness.server.getPluginManager().callEvent(cycleTrigger);
    harness.server.getScheduler().performTicks(1);

    assertEquals(
        SkillPreferences.AbilityTrigger.SNEAK_RIGHT_CLICK,
        harness.runtime.preferences(player.getUniqueId()).abilityTrigger());

    clickPreference(player, SkillMenus.PREFS_CHAT_SLOT);
    assertFalse(harness.runtime.preferences(player.getUniqueId()).chatNotifications());
    assertEquals("Skill Chat: OFF", preferenceName(player, SkillMenus.PREFS_CHAT_SLOT));

    assertEquals("Skills: ON", preferenceName(player, SkillMenus.PREFS_SKILLS_ENABLED_SLOT));
    clickPreference(player, SkillMenus.PREFS_SKILLS_ENABLED_SLOT);
    assertFalse(harness.runtime.preferences(player.getUniqueId()).skillsEnabled());
    assertEquals("Skills: OFF", preferenceName(player, SkillMenus.PREFS_SKILLS_ENABLED_SLOT));
  }

  @Test
  void disableAndEnableCommandsFlipTheMasterSwitch() {
    var world = harness.server.getWorld("world");
    var player = harness.playerIn(world, "Dana");

    commands.setSkillsEnabled(player, false);
    harness.server.getScheduler().performTicks(2);
    assertFalse(harness.runtime.preferences(player.getUniqueId()).skillsEnabled());
    var off = player.nextComponentMessage();
    assertNotNull(off);
    assertTrue(PLAIN.serialize(off).contains("Skills are off"));

    commands.setSkillsEnabled(player, false);
    var already = player.nextComponentMessage();
    assertNotNull(already);
    assertTrue(PLAIN.serialize(already).contains("already off"));

    commands.setSkillsEnabled(player, true);
    harness.server.getScheduler().performTicks(2);
    assertTrue(harness.runtime.preferences(player.getUniqueId()).skillsEnabled());
    var on = player.nextComponentMessage();
    assertNotNull(on);
    assertTrue(PLAIN.serialize(on).contains("Skills are on"));
  }

  private void clickPreference(PlayerMock player, int slot) {
    harness
        .server
        .getPluginManager()
        .callEvent(
            new InventoryClickEvent(
                player.getOpenInventory(),
                InventoryType.SlotType.CONTAINER,
                slot,
                ClickType.LEFT,
                InventoryAction.PICKUP_ALL));
    harness.server.getScheduler().performTicks(2);
  }

  private static String preferenceName(PlayerMock player, int slot) {
    var item = player.getOpenInventory().getTopInventory().getItem(slot);
    assertNotNull(item);
    var name = item.getItemMeta().displayName();
    assertNotNull(name);
    return PLAIN.serialize(name);
  }

  @Test
  void celebrationsAwardGiftAndClaimChecksFullInventory() {
    var world = harness.server.getWorld("world");
    var player = harness.playerIn(world, "Cara");
    harness.setLevel(player, Skill.MINING, 50);

    celebrations.accept(new SkillLevelUp(player.getUniqueId(), Skill.MINING, 49, 50));
    harness.server.getScheduler().performTicks(1);

    var recorded = claims.syncList(player.getUniqueId());
    assertEquals(1, recorded.size());
    assertEquals("skill:mining:lv50", recorded.getFirst().milestoneKey());
    assertFalse(recorded.getFirst().isClaimed());

    // Fill player inventory completely so claiming is rejected safely
    for (int i = 0; i < 36; i++) {
      player.getInventory().setItem(i, ItemStack.of(Material.COBBLESTONE, 64));
    }
    menus.openGifts(player);
    harness.server.getScheduler().performTicks(1);
    var giftsHolder =
        assertInstanceOf(
            SkillMenuHolder.Gifts.class, player.getOpenInventory().getTopInventory().getHolder());
    int giftSlot = giftsHolder.giftSlots().keySet().iterator().next();

    var blockedClick =
        new InventoryClickEvent(
            player.getOpenInventory(),
            InventoryType.SlotType.CONTAINER,
            giftSlot,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    harness.server.getPluginManager().callEvent(blockedClick);
    harness.server.getScheduler().performTicks(1);

    assertFalse(claims.syncList(player.getUniqueId()).getFirst().isClaimed());

    // Taking the last empty slot before asynchronous delivery leaves the gift claimable.
    player.getInventory().setItem(0, null);
    menus.handleClick(player, giftsHolder, giftSlot);
    player.getInventory().setItem(0, ItemStack.of(Material.COBBLESTONE, 64));
    harness.server.getScheduler().performTicks(1);
    assertFalse(claims.syncList(player.getUniqueId()).getFirst().isClaimed());
    assertFalse(player.getInventory().contains(Material.RAW_IRON));

    // A logout before the handoff also leaves the original award available.
    player.getInventory().setItem(0, null);
    menus.handleClick(player, giftsHolder, giftSlot);
    player.disconnect();
    harness.server.getScheduler().performTicks(1);
    player.reconnect();
    assertFalse(claims.syncList(player.getUniqueId()).getFirst().isClaimed());
    assertFalse(player.getInventory().contains(Material.RAW_IRON));

    // Two concurrent clicks and a stale menu click all refer to one delivery.
    menus.handleClick(player, giftsHolder, giftSlot);
    menus.handleClick(player, giftsHolder, giftSlot);
    harness.server.getScheduler().performTicks(2);
    var current =
        assertInstanceOf(
            SkillMenuHolder.Gifts.class, player.getOpenInventory().getTopInventory().getHolder());
    assertTrue(current.giftSlots().isEmpty());
    menus.handleClick(player, giftsHolder, giftSlot);
    harness.server.getScheduler().performTicks(2);
    var received = player.getInventory().getItem(0);
    assertNotNull(received);
    assertEquals(ItemStack.of(Material.RAW_IRON, 8), received);
    assertFalse(claims.syncList(player.getUniqueId()).getFirst().isClaimed());

    player.disconnect();
    player.reconnect();
    harness.server.getScheduler().performTicks(2);
    assertTrue(claims.syncList(player.getUniqueId()).getFirst().isClaimed());
    assertTrue(player.getInventory().contains(Material.RAW_IRON));
  }

  @Test
  void commandsSupportOverviewTextAndLoadout() {
    var world = harness.server.getWorld("world");
    var player = harness.playerIn(world, "Dana");
    harness.setLevel(player, Skill.MINING, 300);

    commands.overview(player);
    harness.server.getScheduler().performTicks(1);
    var overviewMsg = player.nextComponentMessage();
    assertNotNull(overviewMsg);
    assertTrue(PLAIN.serialize(overviewMsg).contains("Power level: 300"));
    assertInstanceOf(
        SkillMenuHolder.Overview.class, player.getOpenInventory().getTopInventory().getHolder());

    commands.textOverview(player);
    harness.server.getScheduler().performTicks(1);
    var textMsg = player.nextComponentMessage();
    assertNotNull(textMsg);
    assertTrue(PLAIN.serialize(textMsg).contains("Power level:"));

    commands.loadout(player, "mining", "ability", "vein_pulse");
    harness.server.getScheduler().performTicks(1);
    assertEquals(
        "vein_pulse", harness.runtime.loadout(player.getUniqueId(), Skill.MINING).equippedActive());
  }

  private static final class InMemoryClaimStore implements MilestoneClaimStore {
    private final Map<UUID, Map<String, MilestoneClaim>> data = new HashMap<>();

    List<MilestoneClaim> syncList(UUID playerId) {
      return new ArrayList<>(data.getOrDefault(playerId, Map.of()).values());
    }

    @Override
    public CompletableFuture<List<MilestoneClaim>> list(UUID playerId) {
      return CompletableFuture.completedFuture(syncList(playerId));
    }

    @Override
    public CompletableFuture<Optional<MilestoneClaim>> get(UUID playerId, String milestoneKey) {
      return CompletableFuture.completedFuture(
          Optional.ofNullable(data.getOrDefault(playerId, Map.of()).get(milestoneKey)));
    }

    @Override
    public CompletableFuture<Boolean> award(UUID playerId, String milestoneKey) {
      var map = data.computeIfAbsent(playerId, _ -> new LinkedHashMap<>());
      if (map.containsKey(milestoneKey)) {
        return CompletableFuture.completedFuture(false);
      }
      map.put(milestoneKey, new MilestoneClaim(milestoneKey, Instant.EPOCH, null));
      return CompletableFuture.completedFuture(true);
    }

    @Override
    public CompletableFuture<Boolean> markClaimed(UUID playerId, String milestoneKey) {
      var map = data.get(playerId);
      if (map == null) {
        return CompletableFuture.completedFuture(false);
      }
      var existing = map.get(milestoneKey);
      if (existing == null || existing.isClaimed()) {
        return CompletableFuture.completedFuture(false);
      }
      map.put(milestoneKey, new MilestoneClaim(milestoneKey, existing.awardedAt(), Instant.EPOCH));
      return CompletableFuture.completedFuture(true);
    }
  }
}
