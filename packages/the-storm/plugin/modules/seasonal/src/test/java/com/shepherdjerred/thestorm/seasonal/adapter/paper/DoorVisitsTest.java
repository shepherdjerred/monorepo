package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.seasonal.adapter.db.JooqSeasonalStore;
import com.shepherdjerred.thestorm.seasonal.app.ConfiguredCalendar;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.Door;
import com.shepherdjerred.thestorm.seasonal.domain.DoorSchedule;
import com.shepherdjerred.thestorm.seasonal.domain.EventCopy;
import com.shepherdjerred.thestorm.seasonal.domain.Outcome;
import com.shepherdjerred.thestorm.seasonal.domain.Reward;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonEvent;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.Executor;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.Player;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.PluginDescriptionFile;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class DoorVisitsTest {

  private static final EventCopy.Announcements LINES = new EventCopy.Announcements("r", "s", "l");
  private static final EventCopy COPY =
      new EventCopy("t", "m", "t", "j", LINES, LINES, new EventCopy.Forum("t", "b"));

  @TempDir Path directory;
  private ServerMock server;
  private SeasonalTestPlugin plugin;
  private StormDatabase database;
  private final MainThread main = new MainThread();

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    plugin =
        MockBukkit.loadWith(
            SeasonalTestPlugin.class,
            new PluginDescriptionFile("TheStorm", "test", SeasonalTestPlugin.class.getName()));
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("seasonal", DoorVisitsTest.class.getClassLoader());
  }

  @AfterEach
  void stop() {
    database.close();
    MockBukkit.unmock();
  }

  @Test
  void aDailyDoorGivesOneTreatPerDayAndIgnoresOtherDoorsAndWorlds() {
    var world = server.addSimpleWorld("world");
    var visits =
        visits(
            event("stormnight", "10-25", "10-31", new DoorSchedule.Daily(1)),
            "2026-10-29T19:00:00Z",
            true);
    var door = door(world, 1, Material.OAK_DOOR);
    var player = server.addPlayer();

    click(visits, player, door);
    click(visits, player, door);

    assertThat(count(player, Material.BREAD)).isEqualTo(1);

    var unlisted = door(world, 2, Material.OAK_DOOR);
    var visitor = server.addPlayer();
    click(visits, visitor, unlisted);
    assertThat(count(visitor, Material.BREAD)).isZero();

    var traveler = server.addPlayer();
    traveler.teleport(server.addSimpleWorld("wilds").getSpawnLocation());
    click(visits, traveler, door);
    assertThat(count(traveler, Material.BREAD)).isZero();
  }

  @Test
  void adventDoorsOpenOnTheirDayAcrossNewYear() {
    var world = server.addSimpleWorld("world");
    var vigil = event("winter_vigil", "12-24", "01-01", new DoorSchedule.Advent());
    var first = door(world, 1, Material.OAK_DOOR);
    var second = door(world, 2, Material.OAK_DOOR);
    var player = server.addPlayer();

    var christmasEve = visits(vigil, "2026-12-24T20:00:00Z", true);
    click(christmasEve, player, second);
    assertThat(count(player, Material.BREAD)).isZero();
    click(christmasEve, player, first);
    assertThat(count(player, Material.BREAD)).isEqualTo(1);

    var newYear = visits(vigil, "2027-01-01T20:00:00Z", true);
    click(newYear, player, first);
    click(newYear, player, second);
    assertThat(count(player, Material.BREAD)).isEqualTo(2);
  }

  @Test
  void nothingHappensWhileTheKillSwitchIsOff() {
    var world = server.addSimpleWorld("world");
    var visits =
        visits(
            event("stormnight", "10-25", "10-31", new DoorSchedule.Daily(1)),
            "2026-10-29T19:00:00Z",
            false);
    var door = door(world, 1, Material.OAK_DOOR);
    var player = server.addPlayer();

    click(visits, player, door);

    assertThat(count(player, Material.BREAD)).isZero();
  }

  private SeasonEvent event(String id, String first, String last, DoorSchedule schedule) {
    var doors =
        new Activity.Doors(
            "doors",
            "Doors",
            schedule,
            64,
            List.of(new Door(1, 0, 0, "OAK_DOOR"), new Door(2, 0, 0, "OAK_DOOR")),
            List.of(new Outcome(Outcome.Kind.TREAT, 1, new Reward.Item("BREAD", 1))));
    var activities = List.<Activity>of(doors);
    if (schedule instanceof DoorSchedule.Daily) {
      // The second door is not part of a daily event.
      activities =
          List.of(
              new Activity.Doors(
                  "doors",
                  "Doors",
                  schedule,
                  64,
                  List.of(new Door(1, 0, 0, "OAK_DOOR")),
                  doors.outcomes()));
    }
    return new SeasonEvent(
        id,
        "Event",
        "halloween",
        "lantern_sweets",
        first,
        last,
        2,
        "",
        COPY,
        "",
        "",
        0,
        activities);
  }

  private DoorVisits visits(SeasonEvent event, String now, boolean live) {
    var config = new SeasonalConfig("world", "America/Los_Angeles", List.of(event));
    var time = InstantSource.fixed(Instant.parse(now));
    var logger = ComponentLogger.logger("seasonal-test");
    var liveSwitch =
        new LiveSwitch("Seasonal events", null, new LiveSwitch.Sources(time, main, logger));
    liveSwitch.set(live);
    var store = new JooqSeasonalStore(database);
    var runtime =
        new SeasonalRuntime(
            plugin,
            config,
            new ConfiguredCalendar(config, time, liveSwitch),
            liveSwitch,
            store,
            main,
            time,
            RandomGenerator.getDefault(),
            logger,
            new com.shepherdjerred.thestorm.core.world.SealedWorlds(),
            com.shepherdjerred.thestorm.core.analytics.ProductAnalytics.disabled());
    var giver =
        new RewardGiver(
            new RewardGiver.Ports(
                Optional.empty(), Optional.empty(), Optional.empty(), Optional.empty()));
    return new DoorVisits(runtime, TestDeliveries.create(runtime, giver));
  }

  private static Block door(org.bukkit.World world, int east, Material material) {
    var spawn = world.getSpawnLocation();
    var block = world.getBlockAt(spawn.getBlockX() + east, spawn.getBlockY(), spawn.getBlockZ());
    block.setType(material);
    return block;
  }

  private void click(DoorVisits visits, Player player, Block door) {
    visits.onDoor(
        new PlayerInteractEvent(
            player,
            Action.RIGHT_CLICK_BLOCK,
            new ItemStack(Material.AIR),
            door,
            BlockFace.UP,
            EquipmentSlot.HAND));
    // The visit is a write. Reward delivery then reads pending claims on a virtual thread.
    database.write(dsl -> true).join();
    main.runReady();
    var claims = new JooqSeasonalStore(database).pending(player.getUniqueId()).join();
    if (!claims.isEmpty()) {
      main.runNext();
      claims.forEach(_ -> {
        main.runNext();
        main.runNext();
      });
    }
  }

  private static int count(Player player, Material material) {
    return player.getInventory().all(material).values().stream()
        .mapToInt(ItemStack::getAmount)
        .sum();
  }

  /** A main thread the test drives one scheduled callback at a time. */
  static final class MainThread implements Scheduler, Executor {
    private final LinkedBlockingQueue<Runnable> queue = new LinkedBlockingQueue<>();

    @Override
    public void execute(Runnable task) {
      queue.add(task);
    }

    void runReady() {
      var task = queue.poll();
      if (task != null) {
        task.run();
      }
    }

    void drain() {
      for (var task = queue.poll(); task != null; task = queue.poll()) {
        task.run();
      }
    }

    void runNext() {
      try {
        var task = queue.poll(5, TimeUnit.SECONDS);
        assertThat(task).as("the next delivery callback").isNotNull();
        task.run();
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
        throw new AssertionError(e);
      }
    }

    @Override
    public void runOnMainThread(Runnable task) {
      queue.add(task);
    }

    @Override
    public Cancellable runOnMainThreadLater(Duration delay, Runnable task) {
      queue.add(task);
      return () -> queue.remove(task);
    }

    @Override
    public Cancellable repeatOnMainThread(Duration delay, Duration period, Runnable task) {
      throw new UnsupportedOperationException("seasonal never repeats work");
    }

    @Override
    public Executor mainThread() {
      return this;
    }
  }
}
