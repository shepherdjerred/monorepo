package com.shepherdjerred.thestorm.titles.adapter.paper;

import static java.util.Objects.requireNonNull;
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
import com.shepherdjerred.thestorm.quests.app.QuestCompletions;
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
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleUnlock;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.OptionalInt;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.locks.LockSupport;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.TextComponent;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.minimessage.MiniMessage;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Material;
import org.bukkit.Statistic;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.ItemStack;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class TitlePaperTest {

  private static final PlainTextComponentSerializer PLAIN =
      PlainTextComponentSerializer.plainText();
  private static final MiniMessage MINI = MiniMessage.miniMessage();
  private static final ZoneId ZONE = ZoneId.of("America/Los_Angeles");
  private static final Instant FIRST_DAY = Instant.parse("2026-03-14T18:00:00Z");
  private static final Instant LATER_DAY = Instant.parse("2026-04-02T18:00:00Z");
  private static final int TICKS_PER_HOUR = 20 * 3600;

  @TempDir Path tempDir;

  private ServerMock server;
  private org.bukkit.plugin.Plugin plugin;
  private StormDatabase database;
  private AtomicReference<PrefixProvider> registeredPrefix;
  private AtomicReference<Instant> now;
  private SkillSignals skillSignals;
  private StubSkillLevels skillLevels;
  private StubQuests quests;
  private JooqTitleStore store;
  private TitleRuntime runtime;
  private TitleMenu menu;
  private TitleCommands commands;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    plugin = MockBukkit.createMockPlugin("TheStorm");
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
    quests = new StubQuests();
    services.provide(QuestCompletions.class, quests);
    now = new AtomicReference<>(FIRST_DAY);

    var context =
        new ModuleContext(
            plugin,
            plugin.getLifecycleManager(),
            new PaperScheduler(plugin),
            new DirectComputePool(),
            database,
            services,
            tempDir,
            now::get,
            RandomGenerator.getDefault(),
            plugin.getComponentLogger(),
            ProductAnalytics.disabled());

    store = new JooqTitleStore(database);
    runtime =
        new TitleRuntime(
            context,
            store,
            ZONE,
            new TitleRuntime.AdvancementReads(player -> 0, (player, path) -> false));
    menu = new TitleMenu(runtime);
    commands = new TitleCommands(runtime, menu);
    runtime.install();
    server.getPluginManager().registerEvents(new TitleMenuListener(menu), plugin);
  }

  @AfterEach
  void tearDown() {
    runtime.stop();
    database.close();
    MockBukkit.unmock();
  }

  @Test
  void firstJoinUsesThePacificDateAtTheJoinEventAndStaysQuiet() {
    var joinedAt = Instant.parse("2026-12-12T07:59:59Z");
    now.set(joinedAt);
    var player = server.addPlayer("Alice");
    now.set(joinedAt.plusSeconds(2));
    until(() -> runtime.unlockOf(player.getUniqueId(), "newcomer").isPresent());

    var prefix = registeredPrefix.get().prefix(player.getUniqueId());
    assertThat(PLAIN.serialize(MINI.deserialize(prefix))).isEqualTo("Newcomer");
    assertThat(hoverText(prefix))
        .contains("Newcomer")
        .contains("Unlocked by default")
        .contains("Earned Dec 11, 2026");
    assertThat(runtime.unlockOf(player.getUniqueId(), "newcomer"))
        .contains(new TitleUnlock(joinedAt, false));
    assertThat(messages(player)).noneMatch(line -> line.contains("Unlocked title"));
    assertThat(player.getHeardSounds()).isEmpty();
  }

  @Test
  void setAndClearCommandsUpdatePrefixAndPersist() throws Exception {
    var player = join("Bob");

    commands.set(player, "mining_apprentice");
    server.getScheduler().performTicks(2);
    assertThat(shownPrefix(player)).isEqualTo("Newcomer");

    skillLevels.setLevel(player.getUniqueId(), Skill.MINING, 100);
    commands.set(player, "mining_apprentice");
    until(() -> shownPrefix(player).equals("Apprentice Miner"));
    assertThat(store.equipped(player.getUniqueId()).get(5, TimeUnit.SECONDS))
        .contains("mining_apprentice");

    commands.clear(player);
    server.getScheduler().performTicks(2);
    assertThat(registeredPrefix.get().prefix(player.getUniqueId())).isEmpty();
    assertThat(store.equipped(player.getUniqueId()).get(5, TimeUnit.SECONDS)).isEmpty();
  }

  @Test
  void menuCancelsDragAndClickAndEquipsUnlockedTitle() {
    var id = UUID.randomUUID();
    skillLevels.setLevel(id, Skill.MINING, 100);
    var player = new PlayerMock(server, "Cara", id);
    server.addPlayer(player);
    until(() -> runtime.unlockOf(player.getUniqueId(), "mining_apprentice").isPresent());

    menu.open(player, 0);
    until(() -> {
      var open = player.getOpenInventory().getTopInventory();
      return open != null && open.getHolder() instanceof TitleMenuHolder;
    });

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
    var lore = requireNonNull(requireNonNull(top.getItem(apprenticeSlot)).getItemMeta().lore());
    assertThat(lore.stream().map(PLAIN::serialize)).contains("Date unknown");

    commands.list(player);
    server.getScheduler().performTicks(2);
    assertThat(messages(player))
        .anyMatch(line -> line.contains("Apprentice Miner") && line.contains("Date unknown"));

    var click =
        new InventoryClickEvent(
            player.getOpenInventory(),
            InventoryType.SlotType.CONTAINER,
            apprenticeSlot,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    server.getPluginManager().callEvent(click);
    until(() -> shownPrefix(player).equals("Apprentice Miner"));

    assertThat(click.isCancelled()).isTrue();
  }

  @Test
  void returningPlayerUsesFirstPlayedAndBackfillsHeldTitlesQuietly() throws Exception {
    var id = UUID.randomUUID();
    skillLevels.setLevel(id, Skill.MINING, 250);
    var player = new PlayerMock(server, "Dana", id);
    server.getPlayerList().setFirstPlayed(id, FIRST_DAY.toEpochMilli());
    now.set(LATER_DAY);
    player.setStatistic(Statistic.PLAY_ONE_MINUTE, 6 * TICKS_PER_HOUR);
    server.addPlayer(player);
    until(() -> runtime.unlockOf(id, "mining_journeyman").isPresent());

    var recorded = store.unlocks(id).get(5, TimeUnit.SECONDS);
    var backfilled = new TitleUnlock(LATER_DAY, true);
    assertThat(recorded)
        .containsEntry("newcomer", new TitleUnlock(FIRST_DAY, false))
        .containsEntry("mining_apprentice", backfilled)
        .containsEntry("mining_journeyman", backfilled)
        .containsEntry("traveler", backfilled);
    assertThat(messages(player)).noneMatch(line -> line.contains("Unlocked title"));
    assertThat(player.getHeardSounds()).isEmpty();
  }

  @Test
  void aFutureFirstPlayedTimestampLeavesNewcomersDateUnknown() {
    var id = UUID.randomUUID();
    var player = new PlayerMock(server, "Fran", id);
    server.getPlayerList().setFirstPlayed(id, LATER_DAY.toEpochMilli());
    server.addPlayer(player);
    until(() -> runtime.unlockOf(id, "newcomer").isPresent());

    assertThat(hoverText(registeredPrefix.get().prefix(id)))
        .isEqualTo("Newcomer\nUnlocked by default\nDate unknown");
  }

  @Test
  void aCrossedSkillThresholdIsAnnouncedOnceAndDatedInHover() throws Exception {
    var player = join("Eli");
    var id = player.getUniqueId();
    now.set(LATER_DAY);

    skillLevels.setLevel(id, Skill.MINING, 100);
    skillSignals.publish(new SkillLevelUp(id, Skill.MINING, 99, 100));
    skillSignals.publish(new SkillLevelUp(id, Skill.MINING, 99, 100));
    until(() -> runtime.unlockOf(id, "mining_apprentice").isPresent());
    settle();

    var unlocks =
        messages(player).stream().filter(line -> line.contains("Unlocked title")).toList();
    assertThat(unlocks).hasSize(1);
    assertThat(unlocks.getFirst()).contains("Apprentice Miner").contains("[Equip]");
    assertThat(player.getHeardSounds()).hasSize(1);
    assertThat(store.unlocks(id).get(5, TimeUnit.SECONDS))
        .containsEntry("mining_apprentice", new TitleUnlock(LATER_DAY, false));

    commands.set(player, "mining_apprentice");
    until(() -> shownPrefix(player).equals("Apprentice Miner"));
    var prefix = registeredPrefix.get().prefix(id);
    assertThat(hoverText(prefix))
        .contains("Apprentice Miner")
        .contains("Reach Mining Lv 100")
        .contains("Earned Apr 2, 2026")
        .doesNotContain("before");
  }

  @Test
  void anEquipButtonRunsTheSetCommand() {
    var player = join("Fay");
    var id = player.getUniqueId();
    skillLevels.setLevel(id, Skill.MINING, 100);
    skillSignals.publish(new SkillLevelUp(id, Skill.MINING, 99, 100));
    until(() -> runtime.unlockOf(id, "mining_apprentice").isPresent());
    settle();

    var components = new ArrayList<Component>();
    for (var next = player.nextComponentMessage();
        next != null;
        next = player.nextComponentMessage()) {
      components.add(next);
    }
    assertThat(components)
        .anySatisfy(
            msg -> assertThat(containsRunCommand(msg, "/title set mining_apprentice")).isTrue());
  }

  @Test
  void seasonalGrantUsesStableIdAndConfiguredLabel() {
    var player = join("VigilPlayer");
    var id = "seasonal_winter_vigil_2026";
    var future =
        runtime.grantSeasonal(
            player.getUniqueId(),
            id,
            "Winter Vigil",
            java.time.Instant.parse("2026-12-25T00:00:00Z"));
    until(future::isDone);
    assertThat(future).isCompleted();
    assertThat(runtime.definition(player.getUniqueId(), id).orElseThrow().displayName())
        .isEqualTo("Winter Vigil 2026");
    assertThat(messages(player)).anyMatch(line -> line.contains("Winter Vigil 2026"));
    runtime.equip(player, id);
    until(() -> runtime.equippedId(player.getUniqueId()).equals(id));
    assertThat(shownPrefix(player)).contains("Winter Vigil 2026");
  }

  @Test
  void seasonalGrantRetriesNoticeWhenPlayerWasOffline() {
    var playerId = UUID.randomUUID();
    var id = "seasonal_stormnight_2026";
    var at = java.time.Instant.parse("2026-10-31T00:00:00Z");
    var first = runtime.grantSeasonal(playerId, id, "Stormnight", at);
    until(first::isDone);
    assertThat(first).isCompletedExceptionally();
    var player = new PlayerMock(server, "Haunter", playerId);
    server.addPlayer(player);
    until(() -> runtime.unlockOf(playerId, id).isPresent());
    messages(player);
    var replay = runtime.grantSeasonal(playerId, id, "Stormnight", at);
    until(replay::isDone);
    assertThat(replay).isCompleted();
    assertThat(messages(player)).anyMatch(line -> line.contains("Stormnight 2026"));
    assertThat(runtime.unlockOf(playerId, id).orElseThrow().unlockedAt()).isEqualTo(at);
  }

  @Test
  void questCompletionAnnouncesWhileRestoredQuestsStayQuiet() {
    var id = UUID.randomUUID();
    var player = new PlayerMock(server, "Gil", id);
    server.addPlayer(player);
    until(() -> runtime.unlockOf(id, "newcomer").isPresent());

    // Quests finish loading after join: the restored count is recorded quietly.
    quests.publish(new QuestCompletions.Standing(id, 5, QuestCompletions.Standing.Origin.LOADED));
    until(() -> runtime.unlockOf(id, "adventurer").isPresent());
    assertThat(runtime.unlockOf(id, "adventurer").orElseThrow().backfilled()).isTrue();

    quests.publish(new QuestCompletions.Standing(id, 20, QuestCompletions.Standing.Origin.EARNED));
    until(() -> runtime.unlockOf(id, "loremaster").isPresent());
    settle();

    var unlocks =
        messages(player).stream().filter(line -> line.contains("Unlocked title")).toList();
    assertThat(unlocks).singleElement().satisfies(line -> assertThat(line).contains("Loremaster"));
    assertThat(runtime.unlockOf(id, "loremaster").orElseThrow().backfilled()).isFalse();
  }

  @Test
  void earningsAfterQueuedRestorationAreAnnounced() {
    var player = join("QuestRunner");
    var id = player.getUniqueId();

    // Both signals arrive before the main-thread queue runs the restoration check.
    quests.publish(new QuestCompletions.Standing(id, 4, QuestCompletions.Standing.Origin.LOADED));
    quests.publish(new QuestCompletions.Standing(id, 5, QuestCompletions.Standing.Origin.EARNED));
    until(() -> runtime.unlockOf(id, "adventurer").isPresent());
    settle();

    assertThat(runtime.unlockOf(id, "adventurer").orElseThrow().backfilled()).isFalse();
    var announcements =
        messages(player).stream().filter(line -> line.contains("Unlocked title")).toList();
    assertThat(announcements)
        .singleElement()
        .satisfies(line -> assertThat(line).contains("Adventurer"));
  }

  @Test
  void aNewPlaytimeHourIsAnnouncedOnce() {
    var player = join("Hal");
    var id = player.getUniqueId();
    player.setStatistic(Statistic.PLAY_ONE_MINUTE, 5 * TICKS_PER_HOUR);

    server.getScheduler().performTicks(20 * 61);
    until(() -> runtime.unlockOf(id, "traveler").isPresent());
    server.getScheduler().performTicks(20 * 61);
    settle();

    var unlocks =
        messages(player).stream().filter(line -> line.contains("Unlocked title")).toList();
    assertThat(unlocks).singleElement().satisfies(line -> assertThat(line).contains("Traveler"));
    assertThat(runtime.unlockOf(id, "traveler").orElseThrow().backfilled()).isFalse();
  }

  @Test
  void anEquippedTitleNoLongerHeldShowsTheDefaultButStaysStored() throws Exception {
    var id = UUID.randomUUID();
    store.setEquipped(id, "mining_master").get(5, TimeUnit.SECONDS);
    var player = new PlayerMock(server, "Ivy", id);
    server.addPlayer(player);
    until(() -> runtime.unlockOf(id, "newcomer").isPresent());
    settle();

    assertThat(shownPrefix(player)).isEqualTo("Newcomer");
    assertThat(runtime.equippedId(id)).isEqualTo("newcomer");
    assertThat(store.equipped(id).get(5, TimeUnit.SECONDS)).contains("mining_master");

    // Earning it again brings the stored choice back.
    skillLevels.setLevel(id, Skill.MINING, 750);
    skillSignals.publish(new SkillLevelUp(id, Skill.MINING, 749, 750));
    until(() -> shownPrefix(player).equals("Master Miner"));
  }

  @Test
  void thePrefixHoverCoversOnlyTheTitleInAChatLine() {
    var player = join("Jo");
    var prefix = registeredPrefix.get().prefix(player.getUniqueId());

    var line = MINI.deserialize("<dark_gray>[" + prefix + " <white>Jo</white>]: </dark_gray>hi");

    assertThat(PLAIN.serialize(line)).isEqualTo("[Newcomer Jo]: hi");
    // Children inherit their parents' hover, so check what each piece of text ends up with.
    var hovered = new ArrayList<String>();
    collectHovered(line, false, hovered);
    assertThat(String.join("", hovered)).isEqualTo("Newcomer");
  }

  @Test
  void aGradientTitleKeepsEveryHoverLine() {
    var ascendant = TitleCatalog.byId("ascendant").orElseThrow();
    var prefix =
        new TitleText(ZONE)
            .prefix(ascendant, java.util.Optional.of(new TitleUnlock(LATER_DAY, true)));

    assertThat(PLAIN.serialize(MINI.deserialize(prefix))).isEqualTo("Ascendant");
    assertThat(hoverText(prefix)).isEqualTo("Ascendant\nReach Power Level 20,000\nDate unknown");
  }

  @Test
  void operatorStatusAloneDoesNotGrantTheStaffTitle() {
    var player = join("Kit");
    player.setOp(true);

    assertThat(player.hasPermission("thestorm.titles.staff")).isFalse();
    runtime.recheck(player.getUniqueId());
    settle();
    assertThat(runtime.unlockOf(player.getUniqueId(), "staff")).isEmpty();
  }

  @Test
  void grantingTheStaffNodeAnnouncesItAndRevokingItDropsThePrefix() throws Exception {
    var player = join("Lee");
    var id = player.getUniqueId();

    var grant = player.addAttachment(plugin, "thestorm.titles.staff", true);
    runtime.recheck(id);
    until(() -> runtime.unlockOf(id, "staff").isPresent());
    settle();
    var unlocks =
        messages(player).stream().filter(line -> line.contains("Unlocked title")).toList();
    assertThat(unlocks).singleElement().satisfies(line -> assertThat(line).contains("Staff"));
    assertThat(runtime.unlockOf(id, "staff").orElseThrow().backfilled()).isFalse();

    commands.set(player, "staff");
    until(() -> shownPrefix(player).equals("Staff"));
    assertThat(hoverText(registeredPrefix.get().prefix(id))).contains("Storm staff");

    player.removeAttachment(grant);
    runtime.recheck(id);
    until(() -> shownPrefix(player).equals("Newcomer"));
    assertThat(store.equipped(id).get(5, TimeUnit.SECONDS)).contains("staff");

    commands.set(player, "staff");
    settle();
    assertThat(shownPrefix(player)).isEqualTo("Newcomer");
  }

  @Test
  void severalUnlocksAtOnceAreCountedOnScreen() {
    var notices = new UnlockNotices(new TitleText(ZONE));
    var titles =
        List.of(
            TitleCatalog.byId("mining_apprentice").orElseThrow(),
            TitleCatalog.byId("mining_journeyman").orElseThrow(),
            TitleCatalog.byId("mining_expert").orElseThrow(),
            TitleCatalog.byId("veteran").orElseThrow());

    var several = notices.screen(titles);
    assertThat(PLAIN.serialize(several.title())).isEqualTo("4 titles unlocked");
    assertThat(PLAIN.serialize(several.subtitle()))
        .isEqualTo("Apprentice Miner, Journeyman Miner, Expert Miner +1 more");

    var one = notices.screen(titles.subList(0, 1));
    assertThat(PLAIN.serialize(one.title())).isEqualTo("Title unlocked");
    assertThat(PLAIN.serialize(one.subtitle())).isEqualTo("Apprentice Miner");
  }

  private PlayerMock join(String name) {
    var player = server.addPlayer(name);
    until(() -> runtime.unlockOf(player.getUniqueId(), "newcomer").isPresent());
    settle();
    messages(player);
    return player;
  }

  private String shownPrefix(PlayerMock player) {
    return PLAIN.serialize(MINI.deserialize(registeredPrefix.get().prefix(player.getUniqueId())));
  }

  private static String hoverText(String prefix) {
    return PLAIN.serialize(requireNonNull(findHover(MINI.deserialize(prefix))));
  }

  private static @Nullable Component findHover(Component component) {
    var hover = component.hoverEvent();
    if (hover != null && hover.action() == HoverEvent.Action.SHOW_TEXT) {
      return (Component) hover.value();
    }
    for (var child : component.children()) {
      var found = findHover(child);
      if (found != null) {
        return found;
      }
    }
    return null;
  }

  /** Adds to {@code out} every piece of text shown with a hover, own or inherited. */
  private static void collectHovered(Component component, boolean inherited, List<String> out) {
    boolean hovered = inherited || component.hoverEvent() != null;
    if (hovered && component instanceof TextComponent text) {
      out.add(text.content());
    }
    for (var child : component.children()) {
      collectHovered(child, hovered, out);
    }
  }

  private void until(BooleanSupplier condition) {
    var limit = Duration.ofSeconds(15);
    var deadline = System.nanoTime() + limit.toNanos();
    while (!condition.getAsBoolean()) {
      if (System.nanoTime() > deadline) {
        throw new AssertionError("condition not met within " + limit);
      }
      server.getScheduler().performOneTick();
      // Database completions need CPU between main-thread ticks.
      LockSupport.parkNanos(Duration.ofMillis(1).toNanos());
    }
  }

  /** Lets any further queued checks finish, so a duplicate announcement would show up. */
  private void settle() {
    for (int i = 0; i < 20; i++) {
      server.getScheduler().performOneTick();
      LockSupport.parkNanos(Duration.ofMillis(5).toNanos());
    }
  }

  private static List<String> messages(PlayerMock player) {
    var out = new ArrayList<String>();
    for (var next = player.nextComponentMessage();
        next != null;
        next = player.nextComponentMessage()) {
      out.add(PLAIN.serialize(next));
    }
    return out;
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

  private static final class StubQuests implements QuestCompletions {
    private final List<Consumer<Standing>> listeners = new ArrayList<>();
    private final Map<UUID, Integer> counts = new HashMap<>();

    void publish(Standing standing) {
      counts.put(standing.player(), standing.counted());
      List.copyOf(listeners).forEach(listener -> listener.accept(standing));
    }

    @Override
    public Subscription subscribe(Consumer<Standing> listener) {
      listeners.add(listener);
      return () -> listeners.remove(listener);
    }

    @Override
    public OptionalInt counted(UUID player) {
      var count = counts.get(player);
      return count == null ? OptionalInt.empty() : OptionalInt.of(count);
    }
  }

  private static final class StubSkillLevels implements SkillLevels {
    private final Map<UUID, Map<Skill, Long>> data = new java.util.concurrent.ConcurrentHashMap<>();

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
