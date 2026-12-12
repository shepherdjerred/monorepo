package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.towns.app.TownsSnapshot;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.area.AreaMessageMode;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageIndex;
import com.shepherdjerred.thestorm.towns.domain.heritage.HeritageSite;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlags;
import com.shepherdjerred.thestorm.towns.domain.region.BlockCorner;
import com.shepherdjerred.thestorm.towns.domain.region.Cuboid;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.region.RegionProfile;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.entity.Horse;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.vehicle.VehicleMoveEvent;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Enter and leave messages for Spawn, towns and claims, in each player's chosen place. */
final class AreaNoticesTest {

  private static final NamespacedKey KEY = new NamespacedKey("thestorm", "area_messages");

  private ServerMock server;
  private World world;
  private PlayerMock player;
  private AreaNotices notices;
  private AreaMessageModes modes;
  private SealedWorlds sealed;
  private MutableClock clock;
  private Location spawn;
  private Location wild;
  private Location aegis;
  private Location bastion;
  private Location game;
  private Location current;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    world = server.addSimpleWorld(Fixtures.WORLD);
    World arena = server.addSimpleWorld("arena");
    player = server.addPlayer("Alice");
    var state = new TownsState(new RegionIndex(List.of()));
    state.attachHeritage(new HeritageIndex(List.of(spawnSite())));
    state.reload(
        new TownsSnapshot(
            List.of(Fixtures.townA(), Fixtures.townB()),
            List.of(claim(Fixtures.TOWN_A, 10), claim(Fixtures.TOWN_B, 12))));
    sealed = new SealedWorlds();
    sealed.seal(arena);
    modes = new AreaMessageModes(KEY);
    clock = new MutableClock();
    var actionBars = new com.shepherdjerred.thestorm.core.hud.ActionBarChannel(clock, _ -> true);
    notices =
        new AreaNotices(
            new AreaNotices.Parts(state, Set.of("spawn"), sealed, modes, clock, actionBars));
    spawn = new Location(world, 8.5, 64, 8.5);
    wild = new Location(world, 80.5, 64, 8.5);
    aegis = new Location(world, 168.5, 64, 8.5);
    bastion = new Location(world, 200.5, 64, 8.5);
    game = new Location(arena, 8.5, 64, 8.5);
    player.teleport(wild);
    current = wild;
    join();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void joiningOnlyNotesWhereThePlayerIs() {
    assertThat(chat()).isEmpty();
    walk(wild);
    assertThat(chat()).isEmpty();
  }

  @Test
  void chatIsTheDefault() {
    walk(spawn);
    walk(wild);
    walk(aegis);
    walk(bastion);
    teleport(spawn);

    assertThat(chat())
        .containsExactly(
            "[Land]: Entering Spawn · safe zone",
            "[Land]: Leaving Spawn · Wilderness",
            "[Land]: Entering Aegis (town)",
            "[Land]: Leaving Aegis (town) · Entering Bastion (town)",
            "[Land]: Leaving Bastion (town) · Entering Spawn · safe zone");
    assertThat(player.getPersistentDataContainer().has(KEY)).isFalse();
  }

  @Test
  void respawningAnnouncesWhereThePlayerComesBack() {
    walk(aegis);
    chat();
    player.teleport(spawn);
    notices.onRespawn(
        new PlayerRespawnEvent(
            player, spawn, false, false, false, PlayerRespawnEvent.RespawnReason.DEATH));

    assertThat(chat()).containsExactly("[Land]: Leaving Aegis (town) · Entering Spawn · safe zone");
  }

  @Test
  void eachModeShowsTheMessageInItsOwnPlace() {
    modes.write(player, AreaMessageMode.ACTIONBAR);
    walk(spawn);
    assertThat(chat()).isEmpty();
    assertThat(plain(player.nextActionBar())).isEqualTo("Entering Spawn · safe zone");

    modes.write(player, AreaMessageMode.TITLE);
    walk(wild);
    assertThat(chat()).isEmpty();
    assertThat(player.nextActionBar()).isNull();

    modes.write(player, AreaMessageMode.OFF);
    walk(aegis);
    walk(wild);
    assertThat(chat()).isEmpty();
    assertThat(player.nextActionBar()).isNull();

    modes.write(player, AreaMessageMode.CHAT);
    walk(aegis);
    assertThat(chat()).containsExactly("[Land]: Entering Aegis (town)");
    assertThat(player.getPersistentDataContainer().get(KEY, PersistentDataType.STRING))
        .isEqualTo("chat");
  }

  @Test
  void pacingAlongABorderRepeatsACrossingOnlyAfterTheCooldown() {
    walk(spawn);
    walk(wild);
    walk(spawn);
    walk(wild);
    assertThat(chat())
        .containsExactly(
            "[Land]: Entering Spawn · safe zone", "[Land]: Leaving Spawn · Wilderness");

    clock.advance(Duration.ofSeconds(5));
    walk(spawn);
    assertThat(chat()).containsExactly("[Land]: Entering Spawn · safe zone");
  }

  @Test
  void aSealedWorldIsLeftAloneAndTheWayBackIsNotedSilently() {
    walk(spawn);
    chat();
    teleport(game);
    assertThat(chat()).isEmpty();
    teleport(wild);
    assertThat(chat()).isEmpty();
    walk(aegis);
    assertThat(chat()).containsExactly("[Land]: Entering Aegis (town)");
  }

  @Test
  void movingWithinOneBlockOrOneAreaSaysNothing() {
    walk(aegis);
    chat();
    var sameBlock = aegis.clone().add(0.2, 0, 0.2);
    notices.onMove(new PlayerMoveEvent(player, aegis, sameBlock));
    walk(aegis.clone().add(3, 0, 3));
    assertThat(chat()).isEmpty();
  }

  @Test
  void ridersAreFollowedThroughTheirVehiclesMoves() {
    var horse = world.spawn(wild, Horse.class);
    horse.addPassenger(player);
    var nextToWild = wild.clone().add(0.3, 0, 0.3);
    notices.onVehicleMove(new VehicleMoveEvent(horse, wild, nextToWild));
    assertThat(chat()).isEmpty();

    notices.onVehicleMove(new VehicleMoveEvent(horse, nextToWild, spawn));
    notices.onVehicleMove(new VehicleMoveEvent(horse, spawn, aegis));
    assertThat(chat())
        .containsExactly(
            "[Land]: Entering Spawn · safe zone", "[Land]: Leaving Spawn · Entering Aegis (town)");

    horse.removePassenger(player);
    notices.onVehicleMove(new VehicleMoveEvent(horse, aegis, wild));
    assertThat(chat()).isEmpty();
  }

  @Test
  void quittingForgetsThePlayer() {
    notices.onQuit(
        new PlayerQuitEvent(player, Component.empty(), PlayerQuitEvent.QuitReason.DISCONNECTED));
    walk(spawn);
    assertThat(chat()).isEmpty();
  }

  @Test
  void aStoredModeThatIsNotAModeFailsLoudly() {
    player.getPersistentDataContainer().set(KEY, PersistentDataType.STRING, "bossbar");
    assertThatThrownBy(() -> modes.read(player))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("bossbar");
    assertThatThrownBy(() -> walk(spawn)).isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void theCommandSetsAndShowsTheMode() {
    var commands = new AreaMessageCommands(modes);
    commands.status(player);
    assertThat(chat())
        .containsExactly(
            "[Land]: Area messages: chat. Change with /areamessages <chat|title|actionbar|off>.");
    commands.set(player, AreaMessageMode.TITLE);
    assertThat(modes.read(player)).isEqualTo(AreaMessageMode.TITLE);
    commands.set(player, AreaMessageMode.OFF);
    assertThat(chat())
        .containsExactly(
            "[Land]: Entering and leaving areas will show as a title.",
            "[Land]: Area messages are off. Turn them back on with /areamessages chat.");
    assertThat(commands.root().getChildren())
        .extracting(node -> node.getName())
        .containsExactlyInAnyOrder("chat", "title", "actionbar", "off");
  }

  private void join() {
    notices.onJoin(new PlayerJoinEvent(player, Component.empty()));
  }

  private void walk(Location to) {
    player.teleport(to);
    notices.onMove(new PlayerMoveEvent(player, current, to));
    current = to;
  }

  private void teleport(Location to) {
    player.teleport(to);
    notices.onTeleport(new PlayerTeleportEvent(player, current, to));
    current = to;
  }

  private List<String> chat() {
    var lines = new ArrayList<String>();
    for (var next = player.nextComponentMessage();
        next != null;
        next = player.nextComponentMessage()) {
      lines.add(plain(next));
    }
    return lines;
  }

  private static String plain(@Nullable Component component) {
    return component == null ? "" : PlainTextComponentSerializer.plainText().serialize(component);
  }

  private static Claim claim(UUID town, int chunkX) {
    return new Claim(new ChunkPos(Fixtures.WORLD, chunkX, 0), town, ClaimFlags.none());
  }

  private static HeritageSite spawnSite() {
    return new HeritageSite(
        "spawn",
        "Spawn",
        HeritageSite.Kind.SERVER,
        "",
        Fixtures.WORLD,
        RegionProfile.SAFE,
        Set.of(),
        List.of(
            new Cuboid(Fixtures.WORLD, new BlockCorner(0, -64, 0), new BlockCorner(31, 319, 31))),
        Set.of(),
        List.of(),
        "Fixture provenance.");
  }

  /** A clock the test moves by hand. */
  private static final class MutableClock implements InstantSource {
    private Instant now = Instant.parse("2026-12-01T00:00:00Z");

    @Override
    public Instant instant() {
      return now;
    }

    void advance(Duration by) {
      now = now.plus(by);
    }
  }
}
