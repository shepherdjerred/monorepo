package com.shepherdjerred.thestorm.arena.adapter.paper;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.arena.testing.FakeClock;
import com.shepherdjerred.thestorm.arena.testing.Samples;
import com.shepherdjerred.thestorm.core.analytics.GameActivity;
import com.shepherdjerred.thestorm.core.hud.Hud;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityDeathEvent;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockito.Answers;

/**
 * The shared server side of an arena runner under test: made-up players, a clock, mobs that die on
 * request, and the finished runs it reported. Unlike the real context, guarded work throws, so a
 * counting mistake fails the test.
 */
final class RunFixture implements AutoCloseable {

  final ServerMock server = MockBukkit.mock();
  final FakeClock clock = new FakeClock(Samples.T0);
  final PaperContext context = mock(PaperContext.class);
  final ArenaWorld world = mock(ArenaWorld.class);
  final Snapshots snapshots = mock(Snapshots.class);
  final ArenaRunHub hub = new ArenaRunHub(context);
  final List<ArenaRun> finished = new ArrayList<>();
  final List<LivingEntity> mobs = new ArrayList<>();
  private final ComponentLogger logger = mock(ComponentLogger.class);
  private final org.bukkit.plugin.Plugin plugin = MockBukkit.createMockPlugin();

  RunFixture() {
    when(context.server()).thenReturn(server);
    when(context.plugin()).thenReturn(plugin);
    when(context.time()).thenReturn(clock);
    when(context.random()).thenReturn(new Random(1));
    when(context.scheduler()).thenReturn(mock(Scheduler.class));
    when(context.mainThread()).thenReturn(Runnable::run);
    when(context.logger()).thenReturn(logger);
    when(context.hud()).thenReturn(mock(Hud.class, Answers.RETURNS_DEEP_STUBS));
    doAnswer(
            call -> {
              throw new AssertionError(call.getArgument(0), call.getArgument(1));
            })
        .when(logger)
        .error(anyString(), any(Throwable.class));
    when(context.activity()).thenReturn(mock(GameActivity.class));
    when(context.isHuman(any())).thenCallRealMethod();
    doAnswer(
            call -> {
              call.<Runnable>getArgument(1).run();
              return null;
            })
        .when(context)
        .guarded(anyString(), any());
    doAnswer(
            call -> {
              var _ =
                  call.<CompletableFuture<Object>>getArgument(0)
                      .thenAccept(call.<Consumer<Object>>getArgument(1));
              return null;
            })
        .when(context)
        .onMain(any(), any(), anyString());
    doAnswer(
            call -> {
              call.<Consumer<Boolean>>getArgument(2).accept(true);
              return null;
            })
        .when(snapshots)
        .capture(any(), anyString(), any());
    when(world.context()).thenReturn(context);
    when(world.wolves()).thenReturn(mock(ArenaWolves.class));
    when(world.chunksReady()).thenReturn(true);
    when(world.isWaveMob(any())).thenAnswer(call -> mobs.contains(call.getArgument(0)));
    var _ = hub.subscribe(finished::add);
  }

  PlayerMock player(UUID id, String name) {
    return join(new PlayerMock(server, name, id));
  }

  /** An NPC body, marked the way Citizens marks its own. */
  PlayerMock bot(UUID id, String name) {
    return join(
        new PlayerMock(server, name, id) {
          @Override
          public boolean hasMetadata(String key) {
            return key.equals("NPC") || super.hasMetadata(key);
          }
        });
  }

  private PlayerMock join(PlayerMock player) {
    server.addPlayer(player);
    return player;
  }

  Mob spawn() {
    var mob = mock(Mob.class);
    when(mob.getUniqueId()).thenReturn(UUID.randomUUID());
    when(mob.isValid()).thenReturn(true);
    when(mob.getWorld()).thenReturn(server.getWorlds().getFirst());
    when(mob.getLocation()).thenReturn(server.getWorlds().getFirst().getSpawnLocation());
    mobs.add(mob);
    return mob;
  }

  /** The death event of {@code mob}, last hit by {@code killer}. */
  static EntityDeathEvent death(LivingEntity mob, Player killer) {
    when(mob.getKiller()).thenReturn(killer);
    var event = mock(EntityDeathEvent.class);
    when(event.getEntity()).thenReturn(mob);
    return event;
  }

  /** A registry of just {@code runner}. */
  static Arenas arenas(ArenaRunner runner) {
    var arenas = mock(Arenas.class);
    when(arenas.all()).thenReturn(List.of(runner));
    when(arenas.byId(eq(runner.id()))).thenReturn(java.util.Optional.of(runner));
    when(arenas.of(any()))
        .thenAnswer(call ->
            runner.member(call.getArgument(0)).isPresent()
                ? java.util.Optional.of(runner)
                : java.util.Optional.empty());
    return arenas;
  }

  @Override
  public void close() {
    MockBukkit.unmock();
  }
}
