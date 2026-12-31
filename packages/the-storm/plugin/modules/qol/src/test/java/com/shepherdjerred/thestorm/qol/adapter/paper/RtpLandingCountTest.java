package com.shepherdjerred.thestorm.qol.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.AdditionalAnswers.delegatesTo;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.protection.SettledLand;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.core.world.WorldExits;
import com.shepherdjerred.thestorm.essentials.app.TeleportTravel;
import com.shepherdjerred.thestorm.qol.app.LandingMemory;
import com.shepherdjerred.thestorm.qol.app.QolStore;
import com.shepherdjerred.thestorm.qol.domain.QolConfig;
import com.shepherdjerred.thestorm.world.app.WildWorlds;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Random;
import java.util.concurrent.CompletableFuture;
import java.util.function.Supplier;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Chunk;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.Biome;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockito.ArgumentCaptor;
import org.mockito.Captor;
import org.mockito.MockitoAnnotations;

final class RtpLandingCountTest {

  @Captor
  private ArgumentCaptor<Supplier<CompletableFuture<Result<TeleportTravel.Landing, Component>>>>
      prepare;

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void onlyACompletedLandingCountsItsBiome() {
    MockitoAnnotations.openMocks(this);
    var server = MockBukkit.mock();
    var world = mock(World.class, delegatesTo(server.addSimpleWorld("world")));
    var player = spy(server.addPlayer("alice"));
    var named = spy(server);
    doReturn(world).when(named).getWorld("world");
    doReturn(CompletableFuture.completedFuture(mock(Chunk.class)))
        .when(world)
        .getChunkAtAsync(anyInt(), anyInt());
    doReturn(64).when(world).getHighestBlockYAt(anyInt(), anyInt());
    var ground = mock(org.bukkit.block.Block.class);
    when(ground.isSolid()).thenReturn(true);
    when(ground.getType()).thenReturn(Material.STONE);
    var air = mock(org.bukkit.block.Block.class);
    when(air.isPassable()).thenReturn(true);
    when(air.getType()).thenReturn(Material.AIR);
    org.mockito.Mockito.doAnswer(call -> (int) call.getArgument(1) <= 64 ? ground : air)
        .when(world)
        .getBlockAt(anyInt(), anyInt(), anyInt());
    doReturn(Biome.PLAINS).when(world).getBiome(any(org.bukkit.Location.class));
    doReturn(Biome.PLAINS).when(world).getBiome(anyInt(), anyInt(), anyInt());

    var counters = new GameCounters(() -> Instant.EPOCH);
    var travel = mock(TeleportTravel.class);
    var services = new Services();
    services.provide(GameCounters.class, counters);
    services.provide(TeleportTravel.class, travel);
    services.provide(ChunkTickets.class, mock(ChunkTickets.class));
    services.provide(SealedWorlds.class, new SealedWorlds());
    services.provide(WorldExits.class, mock(WorldExits.class));
    var plugin = mock(org.bukkit.plugin.java.JavaPlugin.class);
    when(plugin.getServer()).thenReturn(named);
    var context = mock(ModuleContext.class);
    when(context.services()).thenReturn(services);
    when(context.plugin()).thenReturn(plugin);
    var scheduler = mock(Scheduler.class);
    when(scheduler.mainThread()).thenReturn(Runnable::run);
    when(context.scheduler()).thenReturn(scheduler);
    when(context.time()).thenReturn(InstantSource.fixed(Instant.EPOCH));
    when(context.random()).thenReturn(new Random(1));
    when(context.logger()).thenReturn(mock(ComponentLogger.class));
    when(context.analytics()).thenReturn(ProductAnalytics.disabled());
    var worlds = mock(WildWorlds.class);
    when(worlds.named("world"))
        .thenReturn(
            Optional.of(new com.shepherdjerred.thestorm.world.app.WildWorld("world", true, 0, 0)));
    var compass = mock(StarterCompass.class);
    when(compass.hold(player)).thenReturn(true);
    var config = new QolConfig("PT15S", "PT1H", 1, 0, 100, 0, 100, List.of("plains"), List.of());
    var flow =
        new RtpFlow(
            new RtpFlow.Ports(worlds, mock(SettledLand.class), mock(QolStore.class), compass),
            context,
            config,
            new LandingMemory(Duration.ofMinutes(5)));

    flow.start(player, "world", Optional.empty(), true);
    verify(travel).complimentary(any(), anyString(), prepare.capture());
    var result = prepare.getValue().get().join();
    assertThat(result).isInstanceOf(Result.Ok.class);
    var landing = ((Result.Ok<TeleportTravel.Landing, Component>) result).value();

    // Finding a spot is not a teleport, and a cancelled one only releases the spot.
    landing.release().run();
    assertThat(counters.drain().counts()).isEmpty();

    PlayerVisibility.set(player, true);
    landing.arrived().run();
    assertThat(counters.drain().counts()).isEmpty();

    PlayerVisibility.set(player, false);
    landing.arrived().run();
    assertThat(counters.drain().counts())
        .containsExactly(
            Map.entry(
                new GameCounters.Cell(
                    GameCounter.RANDOM_TELEPORTS, "plains", "world", Instant.EPOCH),
                1L));
  }
}
