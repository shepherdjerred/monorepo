package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.AdditionalAnswers.delegatesTo;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.protection.Decision;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.world.AuditedBlockChanges;
import com.shepherdjerred.thestorm.core.world.BlockChanges;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.creative.app.CreativeEntry;
import com.shepherdjerred.thestorm.essentials.app.TeleportGuards;
import com.shepherdjerred.thestorm.essentials.app.TeleportTravel;
import com.shepherdjerred.thestorm.mechanics.app.StargateAccess;
import com.shepherdjerred.thestorm.mechanics.app.StargateBook;
import com.shepherdjerred.thestorm.mechanics.app.StargateCounterKeys;
import com.shepherdjerred.thestorm.mechanics.app.StargateMilestones;
import com.shepherdjerred.thestorm.mechanics.app.StargateRegistry;
import com.shepherdjerred.thestorm.mechanics.app.StargateStore;
import com.shepherdjerred.thestorm.mechanics.domain.MechanicsCopy;
import com.shepherdjerred.thestorm.mechanics.domain.grid.Direction;
import com.shepherdjerred.thestorm.mechanics.domain.grid.Pos;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.NetworkAccess;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.ServerGate;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.Stargate;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateFrame;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateNetwork;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import org.bukkit.Chunk;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.WorldBorder;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.PistonMoveReaction;
import org.bukkit.block.Sign;
import org.bukkit.block.data.FaceAttachable;
import org.bukkit.block.data.type.Switch;
import org.bukkit.block.data.type.WallSign;
import org.bukkit.block.sign.Side;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.plugin.java.JavaPlugin;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;
import org.mockito.ArgumentCaptor;
import org.mockito.Captor;
import org.mockito.MockitoAnnotations;

/** Arrivals through player gates and the World Gate, up to Essentials' teleport. */
final class StargateTripCountingTest {

  private final GameCounters counters = new GameCounters(() -> Instant.EPOCH);
  private final TeleportTravel travel = mock(TeleportTravel.class);
  private final Protection protection = mock(Protection.class);
  private final CreativeEntry creative = mock(CreativeEntry.class);
  private final StargateBook book = mock(StargateBook.class);
  private final ModuleContext context = mock(ModuleContext.class);
  private final Services services = new Services();

  @Captor
  private ArgumentCaptor<Supplier<CompletableFuture<Result<TeleportTravel.Landing, Component>>>>
      prepare;

  private ServerMock server;
  private WorldMock world;
  private World read;
  private PlayerMock player;

  @BeforeEach
  void start() {
    MockitoAnnotations.openMocks(this);
    server = MockBukkit.mock();
    world = spy(server.addSimpleWorld("world"));
    doReturn(CompletableFuture.completedFuture(mock(Chunk.class)))
        .when(world)
        .getChunkAtAsync(anyInt(), anyInt());
    var named = spy(server);
    doReturn(true).when(world).isChunkLoaded(anyInt(), anyInt());
    var uid = world.getUID();
    // What the gate code reads. Blocks are built in the world behind it, which cannot say whether
    // a block is passable or how a piston moves it.
    read = mock(World.class, delegatesTo(world));
    doAnswer(call ->
            readable(
                world.getBlockAt(call.getArgument(0), call.getArgument(1), call.getArgument(2))))
        .when(read)
        .getBlockAt(anyInt(), anyInt(), anyInt());
    var border = mock(WorldBorder.class);
    when(border.isInside(any())).thenReturn(true);
    doReturn(border).when(read).getWorldBorder();
    doReturn(read).when(named).getWorld("world");
    doReturn(read).when(named).getWorld(uid);
    player = server.addPlayer("alice");
    services.provide(GameCounters.class, counters);
    services.provide(TeleportTravel.class, travel);
    services.provide(TeleportGuards.class, mock(TeleportGuards.class));
    services.provide(ChunkTickets.class, mock(ChunkTickets.class));
    services.provide(StargateMilestones.class, new StargateMilestones());
    services.provide(Protection.class, protection);
    services.provide(SealedWorlds.class, new SealedWorlds());
    services.provide(BlockChanges.class, new AuditedBlockChanges(change -> {}));
    services.provide(CreativeEntry.class, creative);
    var scheduler = mock(Scheduler.class);
    when(scheduler.mainThread()).thenReturn(Runnable::run);
    when(scheduler.runOnMainThreadLater(any(), any())).thenReturn(mock(Cancellable.class));
    var plugin = mock(JavaPlugin.class);
    when(plugin.getServer()).thenReturn(named);
    when(context.services()).thenReturn(services);
    when(context.scheduler()).thenReturn(scheduler);
    when(context.plugin()).thenReturn(plugin);
    when(book.ready()).thenReturn(true);
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void aPublicGateTripCountsItsPairOnceWhenThePlayerArrives() {
    var trip = dialAndEnter(new NetworkAccess.Public());

    assertCountedOnArrival(StargateCounterKeys.trip(trip.source(), trip.target()));
  }

  @Test
  void aPrivateGateTripRecordsNoGate() {
    dialAndEnter(new NetworkAccess.Private(player.getUniqueId(), Set.of()));

    assertCountedOnArrival("private");
  }

  @Test
  void aTownGateTripRecordsNoGate() {
    dialAndEnter(new NetworkAccess.Town(new UUID(0, 4)));

    assertCountedOnArrival("private");
  }

  private record Dialled(UUID source, UUID target) {}

  /** A player stepping into an open gate on a network with this access. */
  private Dialled dialAndEnter(NetworkAccess policy) {
    var network = new StargateNetwork(new UUID(0, 1), "Road", policy);
    var source = playerGate(new UUID(0, 2), network, "Here", 0);
    var target = playerGate(new UUID(0, 3), network, "There", 40);
    var registry =
        new StargateRegistry(new StargateStore.Snapshot(List.of(network), List.of(source, target)));
    when(book.registry()).thenReturn(registry);
    when(book.committed()).thenReturn(Optional.of(registry));
    var access = mock(StargateAccess.class);
    when(access.mayUse(any(), any())).thenReturn(true);
    build(target, network);
    var gates = new StargateTravel(context, book, access, open -> open.equals(source));

    gates.go(player, source, target);
    return new Dialled(source.id(), target.id());
  }

  @Test
  void aWorldGateTripCountsOnceWhenThePlayerArrives() {
    var gate =
        openWorldGate(
            new ServerGate.Destination("Home", "world", ServerGate.Kind.WORLD, new Pos(80, 65, 0)));
    gate.enter().run();
    assertCountedOnArrival(StargateCounterKeys.worldTrip(gate.id(), "world"));
  }

  @Test
  void aCreativeEntryCountsOnlyWhenThePlayerIsMoved() {
    var studio = server.addSimpleWorld("creative");
    var landing = new Location(studio, 0, 65, 0);
    when(creative.destination()).thenReturn(landing);
    when(protection.check(any(), any(), any())).thenReturn(Decision.allowed());
    var gate =
        openWorldGate(
            new ServerGate.Destination(
                "Studio", "creative", ServerGate.Kind.CREATIVE, new Pos(0, 65, 0)));

    // Creative refuses the visit and leaves the player where they were.
    gate.enter().run();
    assertThat(counters.drain().counts()).isEmpty();

    var arrival = new java.util.concurrent.CompletableFuture<Runnable>();
    doAnswer(call -> arrival.complete(call.getArgument(1, Runnable.class)))
        .when(creative)
        .enter(org.mockito.ArgumentMatchers.eq(player), any(Runnable.class));
    gate.hub().teleported(new PlayerTeleportEvent(player, player.getLocation(), landing));
    gate.enter().run();
    assertThat(counters.drain().counts()).isEmpty();
    assertThat(player.teleport(landing)).isTrue();
    assertThat(arrival).isCompleted();
    arrival.join().run();
    assertThat(counters.drain().counts())
        .containsExactly(
            Map.entry(
                new GameCounters.Cell(
                    GameCounter.STARGATE_TRIPS,
                    StargateCounterKeys.worldTrip(gate.id(), "creative"),
                    "creative",
                    Instant.EPOCH),
                1L));
  }

  @Test
  void staffInVanishTravelUncounted() {
    var gate =
        openWorldGate(
            new ServerGate.Destination("Home", "world", ServerGate.Kind.WORLD, new Pos(80, 65, 0)));
    gate.enter().run();
    var landing = landing();
    PlayerVisibility.set(player, true);

    landing.arrived().run();

    assertThat(counters.drain().counts()).isEmpty();
    PlayerVisibility.set(player, false);
  }

  @Test
  void aGeneratedWorldIsEnteredAtItsOwnSpawn() {
    world.setSpawnLocation(-30, 90, 12);
    var gate =
        openWorldGate(
            new ServerGate.Destination("Sky", "world", ServerGate.Kind.SPAWN, new Pos(0, 1, 2)));
    gate.enter().run();

    assertThat(landing().location().toVector())
        .isEqualTo(new org.bukkit.util.Vector(-29.5, 91, 14.5));
  }

  @Test
  void aGeneratedWorldThatStaysClosedTellsTheTravellerWhy() {
    var generated = new GeneratedWorlds();
    generated.missing("sky");
    services.provide(GeneratedWorlds.class, generated);
    var entry = new WorldEntry();
    entry.restrict(
        "sky", _ -> Optional.of(new WorldEntry.Refusal(Component.text("Under repair"), true)));
    services.provide(WorldEntry.class, entry);
    var gate =
        openWorldGate(
            new ServerGate.Destination("Sky", "sky", ServerGate.Kind.SPAWN, new Pos(0, 0, 0)));
    while (player.nextComponentMessage() != null) {}

    gate.enter().run();

    assertThat(player.nextComponentMessage()).isEqualTo(Component.text("Under repair"));
    verifyNoInteractions(travel);
  }

  private record Opened(StargateServerHub hub, UUID id, Runnable enter) {}

  /** A World Gate with its one destination dialled and its portal open. */
  private Opened openWorldGate(ServerGate.Destination destination) {
    var config =
        new ServerGate(
            "test-gate",
            "world",
            new Pos(20, 65, 0),
            Direction.EAST,
            new Pos(17, 67, -1),
            true,
            List.of(destination));
    when(book.registry())
        .thenReturn(new StargateRegistry(new StargateStore.Snapshot(List.of(), List.of())));
    var settings = new StargateSettings(java.time.Duration.ofSeconds(10), () -> true);
    var hub = new StargateServerHub(context, book, settings, List.of(config));
    var id =
        UUID.nameUUIDFromBytes(
            "thestorm:server-gate:test-gate".getBytes(java.nio.charset.StandardCharsets.UTF_8));
    var network =
        new StargateNetwork(
            id, MechanicsCopy.stargateServerGateNetwork(), new NetworkAccess.Public());
    var gate =
        gate(
            id,
            id,
            MechanicsCopy.stargateServerGateName(),
            new StargateFrame(config.origin(), config.across(), StargateFrame.Shape.CIRCLE));
    build(gate, network);

    click(hub, gate.sign());
    click(hub, gate.button());
    return new Opened(
        hub,
        id,
        () -> {
          var from = player.getLocation();
          var inside = gate.frame().interior().getFirst();
          hub.move(
              new PlayerMoveEvent(
                  player, from, new Location(world, inside.x(), inside.y(), inside.z())));
        });
  }

  private static Block readable(Block real) {
    var block = mock(Block.class, delegatesTo(real));
    doReturn(false).when(block).isPassable();
    // Nobody is watching the sign change.
    doReturn(mock(Chunk.class)).when(block).getChunk();
    doReturn(PistonMoveReaction.BLOCK).when(block).getPistonMoveReaction();
    return block;
  }

  private void assertCountedOnArrival(String subkey) {
    var landing = landing();
    assertThat(counters.drain().counts()).isEmpty();
    // A cancelled or failed teleport only releases the destination.
    landing.release().run();
    assertThat(counters.drain().counts()).isEmpty();

    landing.arrived().run();
    assertThat(counters.drain().counts()).containsExactly(trip(subkey));
  }

  private Map.Entry<GameCounters.Cell, Long> trip(String subkey) {
    return Map.entry(
        new GameCounters.Cell(GameCounter.STARGATE_TRIPS, subkey, "world", Instant.EPOCH), 1L);
  }

  private TeleportTravel.Landing landing() {
    verify(travel).complimentary(any(), anyString(), prepare.capture());
    var result = prepare.getValue().get().join();
    assertThat(result).isInstanceOf(Result.Ok.class);
    return ((Result.Ok<TeleportTravel.Landing, Component>) result).value();
  }

  private void click(StargateServerHub hub, Pos pos) {
    hub.interact(
        new PlayerInteractEvent(
            player,
            Action.RIGHT_CLICK_BLOCK,
            null,
            world.getBlockAt(pos.x(), pos.y(), pos.z()),
            BlockFace.NORTH,
            EquipmentSlot.HAND));
  }

  private Stargate playerGate(UUID id, StargateNetwork network, String name, int x) {
    var frame = new StargateFrame(new Pos(x, 65, 0), Direction.EAST);
    return gate(id, network.id(), name, frame);
  }

  private Stargate gate(UUID id, UUID network, String name, StargateFrame frame) {
    // Every frame here runs east, so its sign hangs on the north face of the first control.
    var sign = frame.controls().getFirst().offset(Direction.NORTH);
    return new Stargate(id, network, name, id, world.getUID(), sign, frame, null, false);
  }

  private void build(Stargate gate, StargateNetwork network) {
    for (var pos : gate.frame().frameBlocks()) {
      world.getBlockAt(pos.x(), pos.y(), pos.z()).setType(Material.OBSIDIAN);
    }
    var button = world.getBlockAt(gate.button().x(), gate.button().y(), gate.button().z());
    var press = (Switch) Material.STONE_BUTTON.createBlockData();
    press.setAttachedFace(FaceAttachable.AttachedFace.WALL);
    press.setFacing(BlockFace.NORTH);
    button.setBlockData(press);
    var block = world.getBlockAt(gate.sign().x(), gate.sign().y(), gate.sign().z());
    block.setType(Material.OAK_WALL_SIGN);
    var wall = (WallSign) Material.OAK_WALL_SIGN.createBlockData();
    wall.setFacing(BlockFace.NORTH);
    block.setBlockData(wall);
    var sign = (Sign) block.getState();
    var front = sign.getSide(Side.FRONT);
    front.line(0, Component.text("-" + gate.name() + "-"));
    front.line(3, Component.text("(" + network.name() + ")"));
    sign.update();
  }
}
