package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.skyplay.adapter.paper.Racer.Stage;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayCopy;
import com.shepherdjerred.thestorm.skyplay.domain.race.Point;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.lang.reflect.Proxy;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.function.Consumer;
import java.util.stream.Stream;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.BlockDisplay;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Interaction;
import org.bukkit.entity.Item;
import org.bukkit.entity.TextDisplay;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.entity.EntityToggleGlideEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerCommandSendEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class RacesTest {

  private final Track track = new Track();
  private final Body player = new Body(track);
  private Location home = player.getLocation();

  /** A mock player who, as on a server, is dead while their death is announced. */
  private static final class Body extends PlayerMock {
    boolean dying;
    int commandsSent;

    Body(Track track) {
      super(track.server, "Alice");
      track.server.addPlayer(this);
    }

    @Override
    public void updateCommands() {
      commandsSent++;
    }

    @Override
    public boolean isDead() {
      return dying || super.isDead();
    }
  }

  /** A command run by {@code player}: all a command asks before it shows is who runs it. */
  private static CommandSourceStack source(PlayerMock player) {
    return (CommandSourceStack)
        Proxy.newProxyInstance(
            CommandSourceStack.class.getClassLoader(),
            new Class<?>[] {CommandSourceStack.class},
            (_, method, _) -> {
              assertThat(method.getName()).isEqualTo("getExecutor");
              return player;
            });
  }

  @BeforeEach
  void arrive() {
    var board = track.course.start().board();
    home = new Location(track.skylands, board.x() + 2, board.y(), board.z() + 1, 45, 10);
    player.teleport(home);
    player.setGameMode(GameMode.SURVIVAL);
    var inventory = player.getInventory();
    inventory.setItem(0, ItemStack.of(Material.DIAMOND, 7));
    inventory.setChestplate(ItemStack.of(Material.NETHERITE_CHESTPLATE));
    player.setLevel(30);
    player.setHealth(9);
  }

  @AfterEach
  void close() {
    track.close();
  }

  private Optional<Racer> racer() {
    return track.races().racer(player.getUniqueId());
  }

  private void join() {
    track.races().join(player, track.course);
    track.settle();
  }

  private void launch() {
    join();
    track.pass(track.config.rules().countdown());
    assertThat(racer()).map(Racer::stage).contains(Stage.FLYING);
  }

  private PlayerMoveEvent move(Point to) {
    var event =
        new PlayerMoveEvent(
            player, player.getLocation(), new Location(track.skylands, to.x(), to.y(), to.z()));
    event.callEvent();
    if (racer().isPresent() && !event.isCancelled()) {
      player.setLocation(event.getTo());
    }
    return event;
  }

  /** Flies straight from ring to ring, ten blocks at a time. */
  private void flyThrough(int rings) {
    var at = Places.point(player.getLocation());
    for (var ring : track.course.rings().subList(0, rings)) {
      var way = ring.minus(at).unit();
      while (at.distance(ring) > 10) {
        at = at.plus(way.times(10));
        track.now = track.now.plusMillis(300);
        move(at);
      }
      at = ring.plus(way);
      track.now = track.now.plusMillis(300);
      move(at);
    }
  }

  private void assertUntouched() {
    assertThat(racer()).isEmpty();
    var inventory = player.getInventory();
    assertThat(inventory.getItem(0)).isEqualTo(ItemStack.of(Material.DIAMOND, 7));
    assertThat(inventory.getChestplate()).isEqualTo(ItemStack.of(Material.NETHERITE_CHESTPLATE));
    assertThat(Stream.of(inventory.getContents()).filter(LoanedGlider::is)).isEmpty();
    assertThat(player.getLevel()).isEqualTo(30);
    assertThat(player.getHealth()).isEqualTo(9);
    assertThat(player.getGameMode()).isEqualTo(GameMode.SURVIVAL);
    assertThat(player.getLocation().distance(home)).isLessThan(0.01);
    assertThat(track.skylands.getEntitiesByClass(BlockDisplay.class)).isEmpty();
    assertThat(track.tickets.holds(track.skylands, deckChunk(0), deckChunk(1))).isZero();
  }

  private int deckChunk(int axis) {
    var deck = track.course.start().deck();
    return (int) Math.floor(axis == 0 ? deck.x() : deck.z()) >> 4;
  }

  private String said() {
    var said = new StringBuilder();
    for (var line = player.nextComponentMessage();
        line != null;
        line = player.nextComponentMessage()) {
      said.append(PlainTextComponentSerializer.plainText().serialize(line)).append('\n');
    }
    return said.toString();
  }

  @Test
  void aRacerCarriesNothingButTheGliderAndWaitsForTheStart() {
    join();
    assertThat(player.getGameMode()).isEqualTo(GameMode.ADVENTURE);
    assertThat(
            Stream.of(player.getInventory().getContents())
                .filter(item -> item != null && !item.isEmpty()))
        .singleElement()
        .satisfies(item -> assertThat(LoanedGlider.is(item)).isTrue());
    assertThat(LoanedGlider.is(player.getInventory().getChestplate())).isTrue();
    assertThat(track.belongings.held).containsKey(player.getUniqueId());
    var deck = player.getLocation();
    var event = move(Places.point(deck).plus(new Point(1, 0, 0)));
    assertThat(event.getTo().toVector()).isEqualTo(deck.toVector());
    track.pass(track.config.rules().countdown());
    assertThat(player.isGliding()).isTrue();
    assertThat(Places.point(player.getLocation())).isEqualTo(track.course.start().launch());
  }

  @Test
  void aFinishedRaceCountsAndGivesEverythingBack() {
    launch();
    flyThrough(track.course.rings().size());
    assertUntouched();
    track.settle();
    assertThat(track.belongings.held).isEmpty();
    var time = track.times.saved.getFirst();
    assertThat(time.course()).isEqualTo(track.course.id());
    assertThat(time.time()).isBetween(Duration.ofSeconds(5), Duration.ofSeconds(40));
    assertThat(said()).contains("You are number 1", "the fastest anyone has");
    assertThat(track.running.standings().lines(track.course)).hasSize(1);

    // Again, and slower: the best time stands.
    launch();
    track.now = track.now.plusSeconds(1);
    flyThrough(2);
    track.now = track.now.plusSeconds(30);
    for (var ring : track.course.rings().subList(2, track.course.rings().size())) {
      var at = Places.point(player.getLocation());
      var way = ring.minus(at).unit();
      move(ring.minus(way));
      move(ring.plus(way));
    }
    assertUntouched();
    assertThat(track.times.saved).containsExactly(time);
    assertThat(said()).contains("Your best time is");
  }

  static Stream<Consumer<RacesTest>> endings() {
    return Stream.of(
        test -> test.track.races().end(test.racer().orElseThrow(), SkyplayCopy.raceLeft()),
        test -> {
          var ring = test.track.course.ring(1, 6);
          test.move(ring.center().plus(ring.facing().times(25)).plus(new Point(0, 30, 0)));
        },
        test -> {
          test.player.setGliding(false);
          for (var tick = 0; tick < 20; tick++) {
            test.track.pass(Duration.ofMillis(50));
          }
        },
        test -> test.track.pass(test.track.config.rules().limit().plusSeconds(1)),
        test -> test.track.races().stop());
  }

  @ParameterizedTest
  @MethodSource("endings")
  void everyOtherEndingGivesEverythingBackAndCountsNothing(Consumer<RacesTest> ending) {
    launch();
    flyThrough(1);
    ending.accept(this);
    assertUntouched();
    assertThat(track.times.saved).isEmpty();
  }

  @Test
  void quittingAtAnyMomentGivesEverythingBack() {
    track.races().join(player, track.course);
    player.disconnect();
    assertUntouched();
    track.settle();
    player.reconnect();
    track.settle();
    assertUntouched();
    launch();
    player.disconnect();
    assertUntouched();
  }

  @Test
  void aKilledRacerDropsNothingAndHasEverythingAfterRespawning() {
    launch();
    player.dying = true;
    player.setHealth(0);
    player.dying = false;
    assertThat(racer()).isEmpty();
    assertThat(track.skylands.getEntitiesByClass(Item.class)).isEmpty();
    player.respawn();
    track.settle();
    assertUntouched();
  }

  @Test
  void aCrashMidRaceGivesEverythingBackOnTheNextJoin() {
    launch();
    track.crash();
    player.disconnect();
    assertThat(LoanedGlider.is(player.getInventory().getChestplate())).isTrue();
    track.restart();
    player.reconnect();
    track.settle();
    for (var display : track.skylands.getEntitiesByClass(BlockDisplay.class)) {
      // Not saved with the world, so a real restart has none.
      assertThat(display.isPersistent()).isFalse();
      display.remove();
    }
    track.tickets.release(track.skylands, deckChunk(0), deckChunk(1));
    assertUntouched();
  }

  @Test
  void nothingEntersOrLeavesARacersHandsAndNobodyMovesThem() {
    launch();
    var glider = player.getInventory().getChestplate();
    assertThat(glider).isNotNull();
    var item = track.skylands.dropItem(player.getLocation(), ItemStack.of(Material.DIRT));
    assertThat(new PlayerDropItemEvent(player, item).callEvent()).isFalse();
    assertThat(new EntityPickupItemEvent(player, item, 0).callEvent()).isFalse();
    assertThat(new PlayerCommandPreprocessEvent(player, "/home", Set.of()).callEvent()).isFalse();
    assertThat(new PlayerCommandPreprocessEvent(player, "/race leave", Set.of()).callEvent())
        .isTrue();
    assertThat(player.teleport(home)).isFalse();
    player.setGameMode(GameMode.CREATIVE);
    assertThat(player.getGameMode()).isEqualTo(GameMode.ADVENTURE);
    var source = DamageSource.builder(DamageType.FLY_INTO_WALL).build();
    assertThat(player.simulateDamage(5, source).isCancelled()).isTrue();
  }

  @Test
  void theGliderStaysOpenUntilTheClientHasLeftTheDeck() {
    launch();
    assertThat(new EntityToggleGlideEvent(player, false).callEvent()).isFalse();
    track.pass(Duration.ofSeconds(1));
    assertThat(new EntityToggleGlideEvent(player, false).callEvent()).isTrue();
  }

  @Test
  void whatAnotherModuleGivesDuringARaceIsKept() {
    launch();
    player.getInventory().addItem(ItemStack.of(Material.EMERALD, 3));
    track.races().end(racer().orElseThrow(), SkyplayCopy.raceLeft());
    // The mock finds no room in an inventory that was put back, so it lands at their feet.
    assertThat(track.skylands.getEntitiesByClass(Item.class))
        .extracting(Item::getItemStack)
        .containsExactly(ItemStack.of(Material.EMERALD, 3));
    assertUntouched();
  }

  @Test
  void nobodyRacesWithoutStandingAtTheStartOrWithBelongingsThatCannotBeKept() {
    player.teleport(home.clone().add(40, 0, 0));
    home = player.getLocation();
    join();
    assertThat(said()).contains("does not start here");
    assertUntouched();

    player.teleport(home.clone().add(-40, 0, 0));
    home = player.getLocation();
    track.closed = Optional.of("No.");
    join();
    assertThat(said()).contains("No.");
    assertUntouched();

    track.closed = Optional.empty();
    track.belongings.broken = true;
    join();
    assertThat(said()).contains("could not start");
    assertUntouched();
  }

  @Test
  void theRacesAreAnOpenSecretOfThoseWhoMayEnterTheSkylands() {
    var access = new RaceAccess(track.entry, "skylands", track.races());
    track.server.getPluginManager().registerEvents(access, track.plugin);
    var commands =
        new RaceCommand(track.races(), track.running.desk(), access).node().getRequirement();
    var source = source(player);
    track.closed = Optional.of("Under repair");
    assertThat(commands.test(source)).isFalse();
    new PlayerCommandSendEvent(player, new ArrayList<>(List.of("help"))).callEvent();
    access.refresh(track.server);
    assertThat(player.commandsSent).isZero();
    join();
    assertThat(said()).contains("Under repair");
    assertUntouched();

    // The launch: the command is sent to everyone who lacks it.
    track.closed = Optional.empty();
    access.refresh(track.server);
    assertThat(player.commandsSent).isEqualTo(1);
    assertThat(commands.test(source)).isTrue();

    // Losing access in the middle of a race leaves the way out.
    launch();
    track.closed = Optional.of("Under repair");
    assertThat(commands.test(source)).isTrue();
    track.races().end(racer().orElseThrow(), SkyplayCopy.raceLeft());
    assertThat(commands.test(source)).isFalse();
  }

  @Test
  void theLineOfACourseStaysClear() {
    var ring = track.course.rings().get(2);
    for (var away : List.of(0, 9, 14)) {
      var block = track.skylands.getBlockAt((int) ring.x(), (int) ring.y() + away, (int) ring.z());
      var event =
          new BlockPlaceEvent(
              block,
              block.getState(),
              block,
              ItemStack.of(Material.STONE),
              player,
              true,
              EquipmentSlot.HAND);
      assertThat(event.callEvent()).as("%s above", away).isEqualTo(away == 14);
    }
  }

  @Test
  void theBoardShowsTheTimesAndOpensTheCourses() {
    for (var course : track.config.courses()) {
      Places.location(track.skylands, course.start().board()).getChunk().load();
    }
    track.running.boards().refresh(track.server, "skylands");
    track.running.boards().refresh(track.server, "skylands");
    assertThat(track.skylands.getEntitiesByClass(TextDisplay.class))
        .hasSameSizeAs(track.config.courses());
    Entity touch =
        track.skylands.getEntitiesByClass(Interaction.class).stream()
            .filter(one -> one.getLocation().distance(home) < 5)
            .findFirst()
            .orElseThrow();
    new PlayerInteractEntityEvent(player, touch, EquipmentSlot.HAND).callEvent();
    assertThat(player.getOpenInventory().getTopInventory().contains(Material.ELYTRA)).isTrue();
    track.running.boards().clear();
    assertThat(track.skylands.getEntitiesByClass(TextDisplay.class)).isEmpty();
  }
}
