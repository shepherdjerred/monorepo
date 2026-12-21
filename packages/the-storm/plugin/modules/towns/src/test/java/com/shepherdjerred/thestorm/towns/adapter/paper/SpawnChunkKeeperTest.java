package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import java.lang.reflect.Proxy;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.util.concurrent.atomic.AtomicReference;
import org.bukkit.Chunk;
import org.bukkit.Location;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.event.world.SpawnChangeEvent;
import org.bukkit.event.world.WorldUnloadEvent;
import org.bukkit.plugin.Plugin;
import org.junit.jupiter.api.Test;
import org.slf4j.helpers.NOPLogger;

final class SpawnChunkKeeperTest {

  private static final Plugin PLUGIN =
      (Plugin)
          Proxy.newProxyInstance(
              Plugin.class.getClassLoader(),
              new Class<?>[] {Plugin.class},
              (proxy, method, args) -> {
                throw new UnsupportedOperationException(method.getName());
              });

  private static final Chunk CHUNK =
      (Chunk)
          Proxy.newProxyInstance(
              Chunk.class.getClassLoader(),
              new Class<?>[] {Chunk.class},
              (proxy, method, args) -> {
                throw new UnsupportedOperationException(method.getName());
              });

  private static final Scheduler IMMEDIATE =
      new Scheduler() {
        @Override
        public void runOnMainThread(Runnable task) {
          task.run();
        }

        @Override
        public Cancellable runOnMainThreadLater(Duration delay, Runnable task) {
          throw new UnsupportedOperationException();
        }

        @Override
        public Cancellable repeatOnMainThread(Duration delay, Duration period, Runnable task) {
          throw new UnsupportedOperationException();
        }

        @Override
        public Executor mainThread() {
          return Runnable::run;
        }
      };

  @Test
  void preparesUnloadedSpawnChunksAsynchronouslyAndReleasesOnClose() {
    var worlds = new HashMap<String, FakeWorld>();
    var frontier = new FakeWorld("frontier", World.Environment.NORMAL, 16, 0);
    var end = new FakeWorld("world_the_end", World.Environment.THE_END, 0, 0);
    var creative = new FakeWorld("creative", World.Environment.NORMAL, 0, 0);
    worlds.put("frontier", frontier);
    worlds.put("world_the_end", end);
    worlds.put("creative", creative);

    var tickets = new ChunkTickets(PLUGIN);
    var requested = new ArrayList<String>();
    var pending = new CompletableFuture<Chunk>();
    var keeper =
        new SpawnChunkKeeper(
            new SpawnChunkKeeper.Parts(server(worlds), tickets, IMMEDIATE, NOPLogger.NOP_LOGGER),
            (world, x, z) -> {
              requested.add(world.getName() + ":" + x + "," + z);
              return pending;
            });

    keeper.start();

    assertThat(requested).containsExactly("frontier:1,0");
    assertThat(tickets.holds(frontier.proxy, 1, 0)).isZero();

    pending.complete(CHUNK);

    assertThat(tickets.holds(frontier.proxy, 1, 0)).isOne();
    assertThat(frontier.ticketOps).containsExactly("add:1,0");

    keeper.close();

    assertThat(tickets.holds(frontier.proxy, 1, 0)).isZero();
    assertThat(frontier.ticketOps).containsExactly("add:1,0", "remove:1,0");
  }

  @Test
  void movesTicketWhenWorldSpawnChangesAndReleasesOnUnload() {
    var worlds = new HashMap<String, FakeWorld>();
    var frontier = new FakeWorld("frontier", World.Environment.NORMAL, 16, 0);
    frontier.loaded = true;
    worlds.put("frontier", frontier);

    var tickets = new ChunkTickets(PLUGIN);
    var keeper =
        new SpawnChunkKeeper(
            new SpawnChunkKeeper.Parts(server(worlds), tickets, IMMEDIATE, NOPLogger.NOP_LOGGER),
            (world, x, z) -> CompletableFuture.completedFuture(CHUNK));

    keeper.start();
    assertThat(tickets.holds(frontier.proxy, 1, 0)).isOne();

    frontier.spawnX = 64;
    frontier.spawnZ = -32;
    frontier.loaded = false;
    keeper.onSpawn(new SpawnChangeEvent(frontier.proxy, new Location(frontier.proxy, 16, 64, 0)));

    assertThat(tickets.holds(frontier.proxy, 1, 0)).isZero();
    assertThat(tickets.holds(frontier.proxy, 4, -2)).isOne();
    assertThat(frontier.ticketOps).containsExactly("add:1,0", "add:4,-2", "remove:1,0");

    keeper.onUnload(new WorldUnloadEvent(frontier.proxy));
    assertThat(tickets.holds(frontier.proxy, 4, -2)).isZero();
    assertThat(frontier.ticketOps)
        .containsExactly("add:1,0", "add:4,-2", "remove:1,0", "remove:4,-2");
  }

  @Test
  void ignoresStaleAsyncCompletionAfterSpawnMovesOrClose() {
    var worlds = new HashMap<String, FakeWorld>();
    var frontier = new FakeWorld("frontier", World.Environment.NORMAL, 16, 0);
    worlds.put("frontier", frontier);

    var tickets = new ChunkTickets(PLUGIN);
    var firstLoad = new CompletableFuture<Chunk>();
    var nextLoad = new AtomicReference<>(firstLoad);
    var keeper =
        new SpawnChunkKeeper(
            new SpawnChunkKeeper.Parts(server(worlds), tickets, IMMEDIATE, NOPLogger.NOP_LOGGER),
            (world, x, z) -> nextLoad.get());

    keeper.start();
    keeper.close();
    firstLoad.complete(CHUNK);

    assertThat(tickets.holds(frontier.proxy, 1, 0)).isZero();
    assertThat(frontier.ticketOps).isEmpty();
  }

  private static Server server(Map<String, FakeWorld> worlds) {
    return (Server)
        Proxy.newProxyInstance(
            Server.class.getClassLoader(),
            new Class<?>[] {Server.class},
            (proxy, method, args) ->
                switch (method.getName()) {
                  case "getWorlds" ->
                      List.copyOf(worlds.values().stream().map(w -> w.proxy).toList());
                  case "getWorld" -> {
                    var found = worlds.get((String) args[0]);
                    yield found == null ? null : found.proxy;
                  }
                  default -> throw new UnsupportedOperationException(method.getName());
                });
  }

  private static final class FakeWorld {
    final String name;
    final World.Environment environment;
    final List<String> ticketOps = new ArrayList<>();
    int spawnX;
    int spawnZ;
    boolean loaded;
    final World proxy;

    FakeWorld(String name, World.Environment environment, int spawnX, int spawnZ) {
      this.name = name;
      this.environment = environment;
      this.spawnX = spawnX;
      this.spawnZ = spawnZ;
      this.proxy =
          (World)
              Proxy.newProxyInstance(
                  World.class.getClassLoader(),
                  new Class<?>[] {World.class},
                  (p, method, args) ->
                      switch (method.getName()) {
                        case "getName" -> this.name;
                        case "getEnvironment" -> this.environment;
                        case "getSpawnLocation" ->
                            new Location((World) p, this.spawnX, 64, this.spawnZ);
                        case "isChunkLoaded" -> this.loaded;
                        case "addPluginChunkTicket" -> {
                          ticketOps.add("add:" + args[0] + "," + args[1]);
                          yield true;
                        }
                        case "removePluginChunkTicket" -> {
                          ticketOps.add("remove:" + args[0] + "," + args[1]);
                          yield true;
                        }
                        case "equals" ->
                            args[0] instanceof World other && this.name.equals(other.getName());
                        case "hashCode" -> this.name.hashCode();
                        default -> throw new UnsupportedOperationException(method.getName());
                      });
    }
  }
}
