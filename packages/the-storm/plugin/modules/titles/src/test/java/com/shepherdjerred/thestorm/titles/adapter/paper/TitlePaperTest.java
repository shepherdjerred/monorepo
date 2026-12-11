package com.shepherdjerred.thestorm.titles.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertInstanceOf;

import com.shepherdjerred.thestorm.chat.app.PrefixProvider;
import com.shepherdjerred.thestorm.chat.app.PrefixRegistry;
import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.skills.app.BlockMove;
import com.shepherdjerred.thestorm.skills.app.BlockPosition;
import com.shepherdjerred.thestorm.skills.app.RankedSkillPlayer;
import com.shepherdjerred.thestorm.skills.app.SkillLevelUp;
import com.shepherdjerred.thestorm.skills.app.SkillLevels;
import com.shepherdjerred.thestorm.skills.app.SkillProgress;
import com.shepherdjerred.thestorm.skills.app.SkillSignals;
import com.shepherdjerred.thestorm.skills.domain.Experience;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.titles.adapter.db.JooqTitleStore;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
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
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class TitlePaperTest {

  private static final PlainTextComponentSerializer PLAIN =
      PlainTextComponentSerializer.plainText();

  @TempDir Path tempDir;

  private ServerMock server;
  private StormDatabase database;
  private AtomicReference<PrefixProvider> registeredPrefix;
  private SkillSignals skillSignals;
  private StubSkillLevels skillLevels;
  private JooqTitleStore store;
  private TitleRuntime runtime;
  private TitleMenu menu;
  private TitleCommands commands;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    var plugin = MockBukkit.createMockPlugin("TheStorm");
    database = StormDatabase.open(tempDir.resolve("titles-paper.db"));
    database.migrate("titles", getClass().getClassLoader());
    var services = new Services();
    registeredPrefix = new AtomicReference<>(PrefixProvider.NONE);
    services.provide(
        CatalogCommands.class, CatalogCommands.load(TitlePaperTest.class.getClassLoader()));
    services.provide(PrefixRegistry.class, registeredPrefix::set);
    skillSignals = new SkillSignals();
    services.provide(SkillSignals.class, skillSignals);
    skillLevels = new StubSkillLevels();
    services.provide(SkillLevels.class, skillLevels);

    var context =
        new ModuleContext(
            plugin,
            plugin.getLifecycleManager(),
            new PaperScheduler(plugin),
            new DirectComputePool(),
            database,
            services,
            tempDir,
            InstantSource.fixed(Instant.parse("2026-01-01T00:00:00Z")),
            RandomGenerator.getDefault(),
            plugin.getComponentLogger(),
            ProductAnalytics.disabled());

    store = new JooqTitleStore(database);
    runtime = new TitleRuntime(context, store, player -> 0);
    menu = new TitleMenu(runtime);
    commands = new TitleCommands(runtime, menu);
    runtime.install();
    server.getPluginManager().registerEvents(new TitleMenuListener(menu), plugin);
  }

  @AfterEach
  void tearDown() {
    database.close();
    MockBukkit.unmock();
  }

  @Test
  void registersWithPrefixRegistryAndDefaultsToNewcomerOnJoin() {
    var player = server.addPlayer("Alice");
    server.getScheduler().performTicks(2);

    assertThat(registeredPrefix.get().prefix(player.getUniqueId()))
        .isEqualTo("<gray>Newcomer</gray>");
  }

  @Test
  void setAndClearCommandsUpdatePrefixAndPersist() throws Exception {
    var player = server.addPlayer("Bob");
    server.getScheduler().performTicks(2);

    commands.set(player, "mining_apprentice");
    server.getScheduler().performTicks(2);
    assertThat(registeredPrefix.get().prefix(player.getUniqueId()))
        .isEqualTo("<gray>Newcomer</gray>");

    skillLevels.setLevel(player.getUniqueId(), Skill.MINING, 100);
    commands.set(player, "mining_apprentice");
    server.getScheduler().performTicks(2);
    assertThat(registeredPrefix.get().prefix(player.getUniqueId()))
        .isEqualTo("<green>Apprentice Miner</green>");
    assertThat(store.equipped(player.getUniqueId()).get(5, TimeUnit.SECONDS))
        .contains("mining_apprentice");

    commands.clear(player);
    server.getScheduler().performTicks(2);
    assertThat(registeredPrefix.get().prefix(player.getUniqueId())).isEmpty();
    assertThat(store.equipped(player.getUniqueId()).get(5, TimeUnit.SECONDS)).isEmpty();
  }

  @Test
  void menuCancelsDragAndClickAndEquipsUnlockedTitle() {
    var player = server.addPlayer("Cara");
    skillLevels.setLevel(player.getUniqueId(), Skill.MINING, 100);
    server.getScheduler().performTicks(2);

    menu.open(player, 0);
    server.getScheduler().performTicks(2);

    var top = player.getOpenInventory().getTopInventory();
    assertThat(top.getSize()).isEqualTo(TitleMenu.SIZE);
    var holder = assertInstanceOf(TitleMenuHolder.class, top.getHolder());

    var drag =
        new InventoryDragEvent(
            player.getOpenInventory(),
            ItemStack.of(Material.STONE),
            ItemStack.of(Material.STONE),
            false,
            Map.of(0, ItemStack.of(Material.STONE)));
    server.getPluginManager().callEvent(drag);
    assertThat(drag.isCancelled()).isTrue();

    int apprenticeSlot =
        holder.titleSlots().entrySet().stream()
            .filter(entry -> entry.getValue().equals("mining_apprentice"))
            .map(Map.Entry::getKey)
            .findFirst()
            .orElseThrow();
    var click =
        new InventoryClickEvent(
            player.getOpenInventory(),
            InventoryType.SlotType.CONTAINER,
            apprenticeSlot,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    server.getPluginManager().callEvent(click);
    server.getScheduler().performTicks(2);

    assertThat(click.isCancelled()).isTrue();
    assertThat(registeredPrefix.get().prefix(player.getUniqueId()))
        .isEqualTo("<green>Apprentice Miner</green>");
  }

  @Test
  void skillSignalsNotifyPlayerWithClickableEquipCommand() {
    var player = server.addPlayer("Dan");
    server.getScheduler().performTicks(2);

    skillSignals.publish(new SkillLevelUp(player.getUniqueId(), Skill.MINING, 99, 100));

    var messages = new ArrayList<Component>();
    Component next;
    while ((next = player.nextComponentMessage()) != null) {
      messages.add(next);
    }
    assertThat(messages)
        .anySatisfy(msg -> {
          assertThat(PLAIN.serialize(msg)).contains("Apprentice Miner").contains("[Equip]");
          assertThat(containsRunCommand(msg, "/title set mining_apprentice")).isTrue();
        });
  }

  private static boolean containsRunCommand(Component component, String command) {
    var click = component.clickEvent();
    if (click != null
        && click.action().equals(ClickEvent.Action.RUN_COMMAND)
        && click.payload() instanceof ClickEvent.Payload.Text text
        && text.value().equals(command)) {
      return true;
    }
    for (var child : component.children()) {
      if (containsRunCommand(child, command)) {
        return true;
      }
    }
    return false;
  }

  private static final class StubSkillLevels implements SkillLevels {
    private final Map<UUID, Map<Skill, Long>> data = new java.util.HashMap<>();

    void setLevel(UUID playerId, Skill skill, int level) {
      data.computeIfAbsent(playerId, ignored -> new EnumMap<>(Skill.class))
          .put(skill, Experience.required(level));
    }

    @Override
    public CompletableFuture<SkillProgress> progress(UUID playerId) {
      return CompletableFuture.completedFuture(
          new SkillProgress(data.getOrDefault(playerId, Map.of())));
    }

    @Override
    public CompletableFuture<Map<UUID, SkillProgress>> progressForAll(Collection<UUID> playerIds) {
      return CompletableFuture.completedFuture(Map.of());
    }

    @Override
    public CompletableFuture<List<RankedSkillPlayer>> top(int limit) {
      return CompletableFuture.completedFuture(List.of());
    }

    @Override
    public CompletableFuture<List<RankedSkillPlayer>> topBySkill(Skill skill, int limit) {
      return CompletableFuture.completedFuture(List.of());
    }

    @Override
    public CompletableFuture<SkillProgress> award(
        UUID playerId, String name, Skill skill, int experience) {
      return progress(playerId);
    }

    @Override
    public CompletableFuture<Boolean> markPlaced(BlockPosition position) {
      return CompletableFuture.completedFuture(false);
    }

    @Override
    public CompletableFuture<Boolean> wasPlacedAndForget(BlockPosition position) {
      return CompletableFuture.completedFuture(false);
    }

    @Override
    public CompletableFuture<Boolean> movePlaced(List<BlockMove> moves) {
      return CompletableFuture.completedFuture(false);
    }

    @Override
    public CompletableFuture<Boolean> growPlacedTree(
        List<BlockPosition> starters, List<BlockPosition> generated) {
      return CompletableFuture.completedFuture(false);
    }

    @Override
    public CompletableFuture<Boolean> launchFalling(BlockPosition source, UUID entityId) {
      return CompletableFuture.completedFuture(false);
    }

    @Override
    public CompletableFuture<Boolean> landFalling(UUID entityId, BlockPosition destination) {
      return CompletableFuture.completedFuture(false);
    }

    @Override
    public CompletableFuture<Boolean> forgetFalling(UUID entityId) {
      return CompletableFuture.completedFuture(false);
    }
  }
}
