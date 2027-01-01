package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;

import com.shepherdjerred.thestorm.core.paper.Invulnerability;
import com.shepherdjerred.thestorm.core.season.ActiveSeasons;
import com.shepherdjerred.thestorm.core.world.NpcGiftDrops;
import com.shepherdjerred.thestorm.npcs.app.NpcInteractEvent;
import com.shepherdjerred.thestorm.npcs.domain.geo.ChunkKey;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.ArmorStand;
import org.bukkit.entity.Mannequin;
import org.bukkit.entity.Pose;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.ItemMergeEvent;
import org.bukkit.event.player.PlayerAttemptPickupItemEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.world.EntitiesLoadEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.PluginDescriptionFile;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

/**
 * The Paper side on MockBukkit: Mannequins are reconciled with content, clicks open dialogue, and
 * {@code /npc} works. Skins, dialogs, markers, navigators and chunk tickets use Paper APIs
 * MockBukkit lacks; they are covered by the real-server tests.
 */
final class NpcsPaperTest {

  private static final NamespacedKey NPC = new NamespacedKey("thestorm", "npc");

  /** Long enough for every NPC to think once (npcs.yml animation.thinkIntervalTicks). */
  private static final int THINK_TICKS = 40;

  @TempDir Path directory;

  private ServerMock server;
  private WorldMock world;
  private @Nullable NpcsTestPlugin loaded;

  @BeforeEach
  void start() throws IOException {
    server = MockBukkit.mock();
    world = server.addSimpleWorld("world");
    Files.writeString(directory.resolve("npcs-presentation.yml"), "outfits: {}\npets: {}\n");
    NpcsTestPlugin.directory = directory;
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private String worldKey() {
    return world.getKey().asString();
  }

  private String npc(String id, String name, double x, String dialogue) {
    return npc(new NpcContent(id, name, x, dialogue), "always");
  }

  private record NpcContent(String id, String name, double x, String dialogue) {}

  private String vigilKeeper(String event) {
    return npc(new NpcContent("keeper", "Vigil Keeper", 3.5, "none"), "season:" + event);
  }

  private String npc(NpcContent npc, String when) {
    return """
      %s:
        name: "%s"
        description: Test
        skin: none
        home: { world: "%s", x: %s, y: 64.0, z: 0.5, yaw: 0.0, pitch: 0.0 }
        pose: sneaking
        mount: none
        roles: [test]
        schedule: none
        dialogue: %s
        trainer: none
        activeWhen: %s
    """
        .formatted(npc.id(), npc.name(), worldKey(), npc.x(), npc.dialogue(), when);
  }

  private void writeContent(String npcs) throws IOException {
    var folder = Files.createDirectories(directory.resolve("npcs"));
    Files.writeString(
        folder.resolve("test.yml"),
        """
        places: {}
        skins: {}
        schedules: {}
        dialogues:
          hello:
            title: Nat
            start: greet
            nodes:
              greet:
                text: "Welcome in."
                next: none
                options:
                  - { label: "Bye", then: close }
        npcs:
        """
            + npcs);
  }

  private void enable() {
    loaded =
        MockBukkit.loadWith(
            NpcsTestPlugin.class,
            new PluginDescriptionFile("TheStorm", "test", NpcsTestPlugin.class.getName()));
    server.getScheduler().performTicks(1);
  }

  private NpcsTestPlugin plugin() {
    return Objects.requireNonNull(loaded, "enable() first");
  }

  /** Takes over clicks, as another module would. */
  static final class Takeover implements Listener {

    final List<String> seen = new ArrayList<>();

    @EventHandler
    public void onNpc(NpcInteractEvent event) {
      seen.add(event.npc().id());
      event.setCancelled(true);
    }
  }

  private List<Mannequin> mannequins() {
    return new ArrayList<>(world.getEntitiesByClass(Mannequin.class));
  }

  private Mannequin mannequin(String id) {
    return mannequins().stream()
        .filter(m -> id.equals(m.getPersistentDataContainer().get(NPC, PersistentDataType.STRING)))
        .findFirst()
        .orElseThrow();
  }

  private static String plain(Component component) {
    return PlainTextComponentSerializer.plainText().serialize(component);
  }

  private static List<String> messages(PlayerMock player) {
    var seen = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      seen.add(plain(message));
    }
    return seen;
  }

  private Mannequin spawnTagged(String id, double x) {
    return world.spawn(
        new Location(world, x, 64, 0.5),
        Mannequin.class,
        m -> m.getPersistentDataContainer().set(NPC, PersistentDataType.STRING, id));
  }

  /** A calendar whose running events the test switches. */
  private static final class Calendar implements ActiveSeasons.Calendar {
    private final Set<String> running = new HashSet<>();

    @Override
    public Set<String> eventIds() {
      return Set.of("winter_vigil", "heartstorm", "thaw_festival", "bloomstorm");
    }

    @Override
    public boolean isActive(String eventId) {
      return running.contains(eventId);
    }
  }

  private ActiveSeasons seasons() {
    return Objects.requireNonNull(plugin().seasons, "seasons");
  }

  private boolean present(String id) {
    return mannequins().stream()
        .anyMatch(
            m -> id.equals(m.getPersistentDataContainer().get(NPC, PersistentDataType.STRING)));
  }

  @Test
  void aSeasonalNpcIsInTheWorldOnlyWhileItsEventRuns() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello") + vigilKeeper("winter_vigil"));
    enable();
    assertThat(present("nat")).isTrue();
    assertThat(present("keeper")).isFalse();

    var calendar = new Calendar();
    seasons().register(calendar);
    calendar.running.add("winter_vigil");
    server.getScheduler().performTicks(THINK_TICKS);
    assertThat(present("keeper")).isTrue();
    assertThat(present("nat")).isTrue();

    calendar.running.clear();
    server.getScheduler().performTicks(THINK_TICKS);
    assertThat(present("keeper")).isFalse();
    assertThat(present("nat")).isTrue();
  }

  @Test
  void theShippedVigilDialogueOpensTheCatalogFromTheKeepersLocation() throws IOException {
    var source = NpcsTestPlugin.SHIPPED_CONFIG.resolveSibling("npcs/seasonal.yml");
    var content = Files.createDirectories(directory.resolve("npcs")).resolve("seasonal.yml");
    // The signed skins live in skins.yml, which this test does not load.
    Files.writeString(
        content,
        Files.readString(source)
            .replace("minecraft:overworld", worldKey())
            .replaceAll("skin: [^\\r\\n]+", "skin: none"));
    enable();
    var catalog = "winter-vigil";
    assertThat(present(catalog)).isFalse();

    var calendar = new Calendar();
    seasons().register(calendar);
    calendar.running.add("winter_vigil");
    server.getScheduler().performTicks(THINK_TICKS);

    var player = server.addPlayer("Alice");
    var keeper = mannequin(catalog);
    var anchor = keeper.getLocation();
    player.teleport(anchor.clone().add(0, 0, 2));
    var talk = new PlayerInteractEntityEvent(player, keeper, EquipmentSlot.HAND);
    server.getPluginManager().callEvent(talk);
    assertThat(talk.isCancelled()).isTrue();
    assertThat(plugin().shown).hasSize(1);
    plugin().shown.getFirst().onClick().accept(0);
    assertThat(plugin().closed).containsExactly(player);
    verify(plugin().shops).open(player, catalog, anchor);

    server
        .getPluginManager()
        .callEvent(new PlayerInteractEntityEvent(player, keeper, EquipmentSlot.HAND));
    var oldButton = plugin().shown.getLast().onClick();
    calendar.running.clear();
    server.getScheduler().performTicks(THINK_TICKS);
    assertThat(present(catalog)).isFalse();
    oldButton.accept(0);
    verify(plugin().shops).catalogIds();
    verifyNoMoreInteractions(plugin().shops);
  }

  @Test
  void aSeasonalNpcLoadedWithItsChunkOutOfSeasonIsRemoved() throws IOException {
    writeContent(vigilKeeper("winter_vigil"));
    enable();
    seasons().register(new Calendar());
    var stray = spawnTagged("keeper", 3.5);
    server
        .getPluginManager()
        .callEvent(
            new org.bukkit.event.world.EntitiesLoadEvent(world.getChunkAt(0, 0), List.of(stray)));
    assertThat(stray.isValid()).isFalse();
  }

  @Test
  void npcContentNamingAnUnknownSeasonFailsLoudly() throws IOException {
    writeContent(vigilKeeper("winter_vigl"));
    enable();
    assertThatThrownBy(() -> seasons().register(new Calendar()))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("winter_vigl");

    writeContent(npc("nat", "Nat", 0.5, "hello"));
    var admin = server.addPlayer("Admin");
    admin.setOp(true);
    server.dispatchCommand(admin, "stormnpc reload");
    server.getScheduler().performTicks(2);
    seasons().register(new Calendar());
    writeContent(vigilKeeper("winter_vigl"));
    messages(admin);
    server.dispatchCommand(admin, "stormnpc reload");
    server.getScheduler().performTicks(2);
    assertThat(messages(admin))
        .anySatisfy(line -> assertThat(line).contains("do not exist").contains("winter_vigl"));
    assertThat(present("nat")).isTrue();
  }

  @Test
  void enableSpawnsAndDressesEveryNpc() throws IOException {
    writeContent(npc("nat", "Nat · Tavern", 0.5, "hello") + npc("stan", "Stan", 3.5, "none"));
    enable();
    assertThat(mannequins()).hasSize(2);
    var nat = mannequin("nat");
    assertThat(plain(Objects.requireNonNull(nat.customName()))).isEqualTo("Nat");
    assertThat(plain(Objects.requireNonNull(mannequin("stan").customName()))).isEqualTo("Stan");
    assertThat(nat.isCustomNameVisible()).isTrue();
    assertThat(plain(Objects.requireNonNull(nat.getDescription()))).isEmpty();
    assertThat(nat.isImmovable()).isTrue();
    assertThat(Invulnerability.marked(nat)).isFalse();
    assertThat(nat.isPersistent()).isTrue();
    assertThat(nat.getPose()).isEqualTo(Pose.SNEAKING);
    assertThat(nat.getLocation().getX()).isEqualTo(0.5);
    assertThat(plugin().tickets).isNotEmpty();
  }

  @Test
  void blockedHomeDefersOnlyThatNpcUntilItBecomesClear() throws IOException {
    world.getBlockAt(0, 64, 0).setType(org.bukkit.Material.STONE);
    writeContent(npc("nat", "Nat", 0.5, "hello") + npc("stan", "Stan", 3.5, "none"));
    enable();
    assertThat(mannequins()).containsExactly(mannequin("stan"));
    var admin = server.addPlayer("Admin");
    admin.setOp(true);
    server.dispatchCommand(admin, "stormnpc list");
    assertThat(messages(admin))
        .anyMatch(line -> line.contains("nat:") && line.contains("awaiting safe home placement"));

    world.getBlockAt(0, 64, 0).setType(org.bukkit.Material.AIR);
    server.getScheduler().performTicks(20);
    assertThat(mannequin("nat").getLocation().getX()).isEqualTo(0.5);
    assertThat(mannequins()).hasSize(2);
  }

  @Test
  void enableUpdatesTheNametagOnASavedNpcInPlace() throws IOException {
    var titledName = "Nat · Tavern";
    var saved = spawnTagged("nat", 0.5);
    saved.customName(Component.text(titledName));
    // Before name-only nametags, the fingerprint included the full authored label.
    var savedDefinition =
        String.join("\u0000", titledName, "Test", "none", "sneaking", "none", "false");
    saved
        .getPersistentDataContainer()
        .set(
            new NamespacedKey("thestorm", "npc_fingerprint"),
            PersistentDataType.STRING,
            Integer.toHexString(savedDefinition.hashCode()));
    writeContent(npc("nat", titledName, 0.5, "hello"));

    enable();

    var nat = mannequin("nat");
    assertThat(nat.getUniqueId()).isEqualTo(saved.getUniqueId());
    assertThat(plain(Objects.requireNonNull(nat.customName()))).isEqualTo("Nat");
  }

  @Test
  void matchingSavedNpcsLoseInvulnerabilityWithoutHealingOnReload() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    var nat = mannequin("nat");
    nat.setHealth(7);
    nat.setInvulnerable(true);
    var admin = server.addPlayer("Admin");
    admin.setOp(true);
    server.dispatchCommand(admin, "stormnpc reload");
    server.getScheduler().performTicks(2);
    assertThat(mannequin("nat").getUniqueId()).isEqualTo(nat.getUniqueId());
    assertThat(Invulnerability.marked(nat)).isFalse();
    assertThat(nat.getHealth()).isEqualTo(7);
  }

  @Test
  void enableRemovesOrphansAndDuplicatesAndKeepsTheRest() throws IOException {
    var orphan = spawnTagged("ghost", 10.5);
    var first = spawnTagged("nat", 0.5);
    var second = spawnTagged("nat", 1.5);
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    assertThat(orphan.isValid()).isFalse();
    assertThat(mannequins()).hasSize(1);
    var kept = mannequins().getFirst();
    assertThat(kept.getUniqueId()).isIn(first.getUniqueId(), second.getUniqueId());
    // The kept copy was set up from its definition.
    assertThat(plain(Objects.requireNonNull(kept.customName()))).isEqualTo("Nat");
  }

  @Test
  void rightClickingAnNpcOpensItsDialogue() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    var player = server.addPlayer("Alice");
    var event = new PlayerInteractEntityEvent(player, mannequin("nat"), EquipmentSlot.HAND);
    server.getPluginManager().callEvent(event);
    assertThat(event.isCancelled()).isTrue();
    assertThat(plugin().shown)
        .singleElement()
        .satisfies(shown -> {
          assertThat(shown.player()).isSameAs(player);
          assertThat(shown.screen().body()).isEqualTo("Welcome in.");
        });
    // Pressing Bye closes the dialog.
    plugin().shown.getFirst().onClick().accept(0);
    assertThat(plugin().closed).containsExactly(player);
  }

  @Test
  void adoptingASavedBodyWithoutHomeMetadataMovesItToTheAuthoredHome() throws IOException {
    var saved = spawnTagged("nat", 17.5);
    saved.setHealth(7);
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    var adopted = mannequin("nat");
    assertThat(adopted.getUniqueId()).isEqualTo(saved.getUniqueId());
    assertThat(adopted.getLocation().getX()).isEqualTo(0.5);
    assertThat(adopted.getHealth()).isEqualTo(7);
  }

  @Test
  void readoptingAValidBodyDuringChunkLoadKeepsItsCurrentPosition() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    var nat = mannequin("nat");
    var current = new Location(world, 17.5, 64, 0.5);
    nat.teleport(current);
    server.getPluginManager().callEvent(new EntitiesLoadEvent(current.getChunk(), List.of(nat)));

    assertThat(mannequins()).containsExactly(nat);
    assertThat(nat.getLocation()).isEqualTo(current);
  }

  @Test
  void theOffHandClickIsIgnored() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    var player = server.addPlayer("Alice");
    var event = new PlayerInteractEntityEvent(player, mannequin("nat"), EquipmentSlot.OFF_HAND);
    server.getPluginManager().callEvent(event);
    assertThat(event.isCancelled()).isTrue();
    assertThat(plugin().shown).isEmpty();
  }

  @Test
  void anotherModuleCanTakeOverTheClick() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    var takeover = new Takeover();
    server.getPluginManager().registerEvents(takeover, plugin());
    var player = server.addPlayer("Alice");
    server
        .getPluginManager()
        .callEvent(new PlayerInteractEntityEvent(player, mannequin("nat"), EquipmentSlot.HAND));
    assertThat(takeover.seen).containsExactly("nat");
    assertThat(plugin().shown).isEmpty();
  }

  @Test
  void clickingOtherEntitiesDoesNothing() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    var player = server.addPlayer("Alice");
    var stranger = world.spawn(new Location(world, 5, 64, 5), Mannequin.class);
    var event = new PlayerInteractEntityEvent(player, stranger, EquipmentSlot.HAND);
    server.getPluginManager().callEvent(event);
    assertThat(event.isCancelled()).isFalse();
    assertThat(plugin().shown).isEmpty();
  }

  @Test
  void npcListShowsEveryNpc() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello") + npc("stan", "Stan", 3.5, "none"));
    enable();
    var admin = server.addPlayer("Admin");
    admin.setOp(true);
    server.dispatchCommand(admin, "stormnpc list");
    var lines = messages(admin);
    assertThat(lines.getFirst()).isEqualTo("[NPCs]: 2 NPCs:");
    assertThat(lines)
        .anyMatch(line -> line.startsWith(" nat: Nat (") && line.contains("here [test]"));
    assertThat(lines).anyMatch(line -> line.startsWith(" stan: Stan ("));
  }

  @Test
  void npcHerePrintsAPasteableHome() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    var admin = server.addPlayer("Admin");
    admin.setOp(true);
    admin.teleport(new Location(world, 12.25, 70, -4.5, 90, 0));
    server.dispatchCommand(admin, "stormnpc here stan");
    assertThat(messages(admin))
        .contains(
            """
            # npcs.stan
            home:
              world: %s
              x: 12.25
              y: 70.00
              z: -4.50
              yaw: 90.0
              pitch: 0.0\
            """
                .formatted(worldKey()));
  }

  @Test
  void npcCommandsNeedThePermission() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    var player = server.addPlayer("Alice");
    server.dispatchCommand(player, "stormnpc list");
    assertThat(messages(player)).noneMatch(line -> line.contains("NPCs:"));
  }

  @Test
  void reloadAppliesChangedContent() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello") + npc("stan", "Stan", 3.5, "none"));
    enable();
    var natBefore = mannequin("nat").getUniqueId();
    var stanBefore = mannequin("stan");
    writeContent(
        npc("nat", "Nat the Innkeeper", 0.5, "hello") + npc("thomas", "Thomas", 6.5, "none"));
    var admin = server.addPlayer("Admin");
    admin.setOp(true);
    server.dispatchCommand(admin, "stormnpc reload");
    server.getScheduler().performTicks(2);
    assertThat(messages(admin))
        .contains("[NPCs]: Reloaded 2 NPCs: 1 spawned, 1 updated, 0 unchanged, 1 removed.");
    var nat = mannequin("nat");
    assertThat(nat.getUniqueId()).isEqualTo(natBefore);
    assertThat(plain(Objects.requireNonNull(nat.customName()))).isEqualTo("Nat the Innkeeper");
    assertThat(stanBefore.isValid()).isFalse();
    assertThat(mannequin("thomas").getLocation().getX()).isEqualTo(6.5);
  }

  @Test
  void reloadKeepsTheOldNpcsWhenContentIsBroken() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    writeContent(npc("nat", "Nat", 0.5, "missing-dialogue"));
    var admin = server.addPlayer("Admin");
    admin.setOp(true);
    server.dispatchCommand(admin, "stormnpc reload");
    server.getScheduler().performTicks(2);
    var lines = messages(admin);
    assertThat(lines).contains("[NPCs]: Content has 1 problems; kept the old NPCs:");
    assertThat(lines).anyMatch(line -> line.contains("dialogue missing-dialogue is not defined"));
    assertThat(mannequins()).hasSize(1);
  }

  @Test
  void reloadRejectsBlockedHomeBeforeUpdatingOrRemovingOtherNpcs() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello") + npc("stan", "Stan", 3.5, "none"));
    enable();
    var nat = mannequin("nat");
    var stan = mannequin("stan");
    world.getBlockAt(6, 64, 0).setType(org.bukkit.Material.STONE);
    writeContent(npc("nat", "Nat at a new home", 6.5, "hello"));
    var admin = server.addPlayer("Admin");
    admin.setOp(true);
    server.dispatchCommand(admin, "stormnpc reload");
    server.getScheduler().performTicks(2);

    assertThat(messages(admin))
        .anyMatch(line -> line.contains("nat home") && line.contains("blocked"));
    assertThat(mannequins()).containsExactlyInAnyOrder(nat, stan);
    assertThat(nat.getLocation().getX()).isEqualTo(0.5);
    assertThat(plain(Objects.requireNonNull(nat.customName()))).isEqualTo("Nat");
  }

  @Test
  void aRestingNpcTurnsToLookAtANearbyPlayer() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    var player = server.addPlayer("Alice");
    // Stand three blocks west (-X) of Nat, who faces south (yaw 0).
    player.teleport(new Location(world, -2.5, 64, 0.5));
    server.getScheduler().performTicks(3);
    assertThat(mannequin("nat").getYaw()).isCloseTo(90f, org.assertj.core.data.Offset.offset(1f));
    assertThat(mannequin("nat").getPose()).isEqualTo(Pose.SNEAKING);
  }

  @Test
  void anNpcFacesAPlayerTalkingToItFromFurtherAway() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    var player = server.addPlayer("Alice");
    // Seven blocks west: too far to be glanced at, close enough to be talking.
    player.teleport(new Location(world, -6.5, 64, 0.5));
    server.getScheduler().performTicks(3);
    assertThat(mannequin("nat").getYaw()).isZero();
    server
        .getPluginManager()
        .callEvent(new PlayerInteractEntityEvent(player, mannequin("nat"), EquipmentSlot.HAND));
    server.getScheduler().performTicks(2);
    assertThat(mannequin("nat").getYaw()).isCloseTo(90f, org.assertj.core.data.Offset.offset(1f));
    // Bye closes the dialog; Nat turns back to face along his home.
    plugin().shown.getFirst().onClick().accept(0);
    server.getScheduler().performTicks(2);
    assertThat(mannequin("nat").getYaw()).isZero();
  }

  @Test
  void npcsWithoutPlayersNearbyStayPut() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    var player = server.addPlayer("Alice");
    player.teleport(new Location(world, 500, 64, 500));
    server.getScheduler().performTicks(3);
    assertThat(mannequin("nat").getYaw()).isZero();
  }

  @Test
  void activeBodyAndDetachedCompanionKeepOnlyTheirCurrentChunks() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    enable();
    var rider = mannequin("nat");
    var bodies = Objects.requireNonNull(plugin().bodies, "bodies");
    var companion = world.spawn(new Location(world, 49, 64, 1), ArmorStand.class);
    bodies.registerMount("nat", companion);
    rider.teleport(new Location(world, 33, 64, 1));
    server.getScheduler().performTicks(1);
    assertThat(plugin().occupiedTickets)
        .containsExactlyInAnyOrder(new ChunkKey(worldKey(), 2, 0), new ChunkKey(worldKey(), 3, 0));

    rider.teleport(new Location(world, 66, 64, 1));
    companion.remove();
    server.getScheduler().performTicks(1);
    assertThat(plugin().occupiedTickets).containsExactly(new ChunkKey(worldKey(), 4, 0));

    rider.remove();
    server.getScheduler().performTicks(1);
    assertThat(plugin().occupiedTickets).isEmpty();
  }

  @Test
  void giftActionDropsItemOncePerWorldDayAndRepeatsClaimedMessage() throws IOException {
    writeContent(npc("nat", "Nat", 0.5, "hello"));
    Files.writeString(
        directory.resolve("npcs-ambience.yml"),
        """
        particleRadius: 16.0
        chatterRadius: 12.0
        banterRadius: 7.0
        giftProximityRadius: 5.0
        playerQuietSeconds: 25
        barkCooldownMinSeconds: 120
        barkCooldownMaxSeconds: 240
        banterCooldownMinSeconds: 180
        banterCooldownMaxSeconds: 300
        profiles: {}
        gifts:
          nat:
            actionId: npcs.gift.tavern_cider
            material: BREAD
            amount: 1
            spontaneous: false
            message: "Fresh bread on the house!"
            claimedMessage: "Come back tomorrow!"
        banter: []
        """);
    enable();
    var player = server.addPlayer("Alice");
    player.teleport(new Location(world, 1.5, 64, 0.5));
    var action =
        Objects.requireNonNull(plugin().actions, "actions")
            .find("npcs.gift.tavern_cider")
            .orElseThrow();
    var ref =
        new com.shepherdjerred.thestorm.npcs.app.NpcRef(
            "nat", "Nat", java.util.Set.of("test"), java.util.Optional.empty());

    action.run(player, ref);
    assertThat(messages(player)).containsExactly("[Nat]: Fresh bread on the house!");
    var drops = world.getEntitiesByClass(org.bukkit.entity.Item.class);
    assertThat(drops).hasSize(1);
    var item = drops.iterator().next();
    assertThat(item.getItemStack().getType()).isEqualTo(org.bukkit.Material.BREAD);
    assertThat(NpcGiftDrops.isFor(item, player.getUniqueId())).isTrue();
    assertThat(item.getPickupDelay()).isEqualTo(10);

    action.run(player, ref);
    assertThat(messages(player)).containsExactly("[Nat]: Come back tomorrow!");
    assertThat(world.getEntitiesByClass(org.bukkit.entity.Item.class)).hasSize(1);

    var bystander = server.addPlayer("Bob");
    var pickup = new PlayerAttemptPickupItemEvent(bystander, item, 0);
    server.getPluginManager().callEvent(pickup);
    assertThat(pickup.isCancelled()).isTrue();

    var unmarked = world.dropItem(item.getLocation(), ItemStack.of(org.bukkit.Material.BREAD));
    unmarked.setOwner(player.getUniqueId());
    var merge = new ItemMergeEvent(unmarked, item);
    server.getPluginManager().callEvent(merge);
    assertThat(merge.isCancelled()).isTrue();
  }

  @Test
  void aRiderWithoutItsHorseRemountsAtTheNextDawnOnly() throws IOException {
    writeContent(
        npc("rider", "Rider", 0.5, "none")
            .replace("pose: sneaking", "pose: standing")
            .replace("mount: none", "mount: horse:black/none/gold"));
    world.setFullTime(1000);
    enable();
    var bodies = Objects.requireNonNull(plugin().bodies, "bodies");

    server.getScheduler().performTicks(40);
    assertThat(bodies.remounted).isEmpty();

    world.setFullTime(24_000 + 1000);
    server.getScheduler().performTicks(20);
    assertThat(bodies.remounted).containsExactly("rider");
  }
}
