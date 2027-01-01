package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;

import com.shepherdjerred.thestorm.tracks.app.Track;
import java.lang.reflect.Proxy;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Location;
import org.bukkit.block.Block;
import org.bukkit.entity.Entity;
import org.bukkit.event.Event;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.plugin.PluginDescriptionFile;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.LivingEntityMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.simulate.entity.LivingEntitySimulation;
import org.mockbukkit.mockbukkit.world.WorldMock;

/**
 * A MockBukkit server for listener tests with synthetic admin regions and a real SQLite store.
 * Alice founds Aegis and claims chunks (10, 10) and (11, 10), blocks x 160..191, z 160..175; chunk
 * (9, 10), blocks x 144..159, is wilderness; spawn covers chunks -4..3.
 */
abstract class AegisServer {

  static final int Y = 64;
  static final int Z = 165;

  /** Last wilderness column before Aegis. */
  static final int WILD_X = 159;

  /** First column of Aegis. */
  static final int CLAIM_X = 160;

  @TempDir Path directory;

  ServerMock server;
  WorldMock world;
  TownsTestPlugin plugin;
  PlayerMock alice;
  PlayerMock bob;

  @BeforeEach
  void start() throws InterruptedException {
    server = MockBukkit.mock();
    world = TownsTestPlugin.addWorld(server, "world");
    TownsTestPlugin.directory = directory;
    plugin = load();
    alice = server.addPlayer("Alice");
    bob = server.addPlayer("Bob");
    plugin.know(alice.getUniqueId(), "Alice");
    plugin.know(bob.getUniqueId(), "Bob");
    alice.addAttachment(plugin, Track.GOVERNOR.permission(1), true);

    assertThat(server.dispatchCommand(alice, "town create Aegis")).isTrue();
    awaitLine(alice, "Founded Aegis");
    alice.teleport(new Location(world, 165, Y, Z));
    assertThat(server.dispatchCommand(alice, "claim")).isTrue();
    awaitLine(alice, "Claimed chunk 10, 10 for Aegis.");
    alice.teleport(new Location(world, 180, Y, Z));
    server.dispatchCommand(alice, "claim");
    awaitLine(alice, "Claimed chunk 11, 10 for Aegis.");
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
    TownsTestPlugin.lockLimit = null;
    TownsTestPlugin.heritage = null;
    TownsTestPlugin.places = null;
  }

  TownsTestPlugin load() {
    return MockBukkit.loadWith(
        TownsTestPlugin.class,
        new PluginDescriptionFile("TheStorm", "test", TownsTestPlugin.class.getName()));
  }

  void optInToPvp(PlayerMock player) throws InterruptedException {
    assertThat(server.dispatchCommand(player, "pvp on")).isTrue();
    awaitLine(player, "Your PvP is on.");
  }

  /**
   * An inventory at column {@code x}. MockBukkit's block inventories all report one fixed location,
   * so this stands in with a proxy that knows only where it is, which is all the listener asks.
   */
  Inventory container(int x, @Nullable Object holder) {
    return container(x, Y, holder);
  }

  Inventory container(int x, int y, @Nullable Object holder) {
    var location = new Location(world, x, y, Z);
    return (Inventory)
        Proxy.newProxyInstance(
            Inventory.class.getClassLoader(),
            new Class<?>[] {Inventory.class},
            (proxy, method, arguments) ->
                switch (method.getName()) {
                  case "getLocation" -> location.clone();
                  case "getHolder" -> holder;
                  default -> throw new UnsupportedOperationException(method.getName());
                });
  }

  Inventory container(int x) {
    return container(x, null);
  }

  Block block(int x, int y, int z) {
    return world.getBlockAt(x, y, z);
  }

  static String plain(Component component) {
    return PlainTextComponentSerializer.plainText().serialize(component);
  }

  /** Ticks until {@code player} receives a line containing {@code text}; returns what they saw. */
  List<String> awaitLine(PlayerMock player, String text) throws InterruptedException {
    var seen = new ArrayList<String>();
    var deadline = System.nanoTime() + Duration.ofSeconds(10).toNanos();
    while (System.nanoTime() < deadline) {
      server.getScheduler().performOneTick();
      for (var message = player.nextComponentMessage();
          message != null;
          message = player.nextComponentMessage()) {
        seen.add(plain(message));
      }
      if (seen.stream().anyMatch(line -> line.contains(text))) {
        return seen;
      }
      Thread.sleep(5);
    }
    return fail("%s never saw \"%s\"; saw %s", player.getName(), text, seen);
  }

  /** Runs the scheduler until pending lock and town saves have settled. */
  void tick() {
    for (var i = 0; i < 5; i++) {
      server.getScheduler().performOneTick();
      plugin.awaitSaves();
    }
    server.getScheduler().performOneTick();
  }

  /** Everything {@code player} has been sent since the last look, as plain text. */
  List<String> messages(PlayerMock player) {
    var seen = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      seen.add(plain(message));
    }
    return seen;
  }

  <T extends Event> T call(T event) {
    server.getPluginManager().callEvent(event);
    return event;
  }

  boolean breakAllowed(PlayerMock player, Block block) {
    return !call(new BlockBreakEvent(block, player)).isCancelled();
  }

  /**
   * Series values currently recorded on the registered {@code GameMetrics} counter {@code name}.
   */
  Map<List<String>, Long> counterValues(String name) {
    return plugin.metrics.counters().stream()
        .filter(counter -> counter.name().equals(name))
        .findFirst()
        .orElseThrow()
        .values();
  }

  /** Has MockBukkit fire the damage event for {@code attacker} hitting {@code victim}. */
  static boolean hitAllowed(Entity attacker, Entity victim) {
    var simulation = new LivingEntitySimulation((LivingEntityMock) victim);
    return !simulation.simulateDamage(1.0, attacker).isCancelled();
  }
}
