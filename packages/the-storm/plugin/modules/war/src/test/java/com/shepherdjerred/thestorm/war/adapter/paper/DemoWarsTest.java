package com.shepherdjerred.thestorm.war.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.destroystokyo.paper.event.block.BlockDestroyEvent;
import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.sndbots.app.battle.Spot;
import com.shepherdjerred.thestorm.war.domain.Gear;
import com.shepherdjerred.thestorm.war.domain.Side;
import com.shepherdjerred.thestorm.war.domain.Tile;
import com.shepherdjerred.thestorm.war.domain.Tnt;
import com.shepherdjerred.thestorm.war.domain.WarConfig;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.NoSuchElementException;
import java.util.Objects;
import java.util.Optional;
import java.util.function.Supplier;
import java.util.stream.Stream;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.command.CommandSender;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.Cow;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.TNTPrimed;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.mockbukkit.mockbukkit.command.MessageTarget;

/** Whole wars, with automatons that never fight on four chunks in a row. */
final class DemoWarsTest {

  private static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/war.yml");

  /** Where feet are in MockBukkit's flat world. */
  private static final int Y = 5;

  private static final int SECOND = 20;

  @TempDir private Path directory;

  private Grounds grounds;
  private FakeBattleBots bots;
  private DemoWars wars;

  @BeforeEach
  void start() {
    grounds = new Grounds(directory);
    bots = new FakeBattleBots(grounds.server, grounds.world, Y);
    wars = wars(true);
  }

  @AfterEach
  void stop() {
    try {
      wars.close();
    } finally {
      grounds.close();
    }
  }

  private DemoWars wars(boolean free) {
    var shipped = ConfigFiles.load(SHIPPED, WarConfig.class);
    var arms = shipped.arms();
    var explosives = arms.explosives();
    var row = new WarConfig.Area(new Tile(0, 0), new Tile(3, 0));
    return new DemoWars(
        grounds.context,
        new WarConfig(
            shipped.rules(),
            new WarConfig.Arms(
                new WarConfig.Explosives(
                    explosives.bombBow(), explosives.satchel(), new Tnt(5, free)),
                arms.turret(),
                // MockBukkit's golems have none of the attributes a war sets.
                new WarConfig.Beasts(
                    new WarConfig.Pack(0, 0), arms.beasts().everySeconds(), arms.beasts().most())),
            new WarConfig.Demo(
                shipped.demo().town(),
                new WarConfig.Ground(row, row, 100),
                new WarConfig.Walk(0, 1, 20),
                new WarConfig.Bases(new WarConfig.Block(8, Y, 8), new WarConfig.Block(56, Y, 8))),
            new WarConfig.Physics(false, 0)),
        bots);
  }

  private void begin(CommandSender sender, DemoWars.Role role, int size) {
    assertThat(wars.start(sender, new DemoWars.Request(role, size, Gear.MIXED))).isEqualTo(1);
    pass(1);
    assertThat(wars.running()).isPresent();
  }

  private void pass(int seconds) {
    grounds.server.getScheduler().performTicks((long) seconds * SECOND);
  }

  private static List<String> heard(MessageTarget listener) {
    var heard = new ArrayList<String>();
    for (var next = listener.nextComponentMessage();
        next != null;
        next = listener.nextComponentMessage()) {
      heard.add(PlainTextComponentSerializer.plainText().serialize(next));
    }
    return heard;
  }

  private Block ground() {
    return grounds.world.getBlockAt(20, 3, 3);
  }

  @Test
  void aDrillSendsOnlyAttackersAndSaysHowLongTheyTook() {
    var console = grounds.server.getConsoleSender();
    begin(console, DemoWars.Role.DRILL, 4);
    assertThat(bots.sides.values()).hasSize(10).containsOnly(Side.ATTACKERS.key());

    pass(60);

    assertThat(wars.running()).isEmpty();
    assertThat(heard(console)).last().asString().contains("unopposed in 0:");
  }

  @Test
  void attackersWinWhenTheDefendersHaveNobodyLeft() {
    var watcher = grounds.server.addPlayer();
    begin(watcher, DemoWars.Role.WATCH, 2);

    bots.fell(Side.DEFENDERS.key());
    pass(1);

    assertThat(wars.running()).isEmpty();
    assertThat(heard(watcher)).last().asString().contains("no automatons left");
  }

  @Test
  void aWarAskedForRightAfterOneIsStoppedWaitsForTheGround() {
    var console = grounds.server.getConsoleSender();
    var was = ground().getType();
    begin(console, DemoWars.Role.WATCH, 2);
    ground().setType(Material.WATER);

    wars.stop(console);
    assertThat(wars.start(console, new DemoWars.Request(DemoWars.Role.WATCH, 2, Gear.MIXED)))
        .isEqualTo(1);
    assertThat(wars.running()).isEmpty();
    pass(20);

    assertThat(wars.running()).isPresent();
    assertThat(bots.opened).isEqualTo(2);
    assertThat(bots.closed).isEqualTo(1);
    assertThat(ground().getType()).isEqualTo(was);
  }

  @Test
  void aServerStoppingMidWarPutsTheGroundBack() {
    var was = ground().getType();
    begin(grounds.server.getConsoleSender(), DemoWars.Role.WATCH, 2);
    ground().setType(Material.WATER);

    wars.close();

    assertThat(bots.closed).isEqualTo(1);
    assertThat(ground().getType()).isEqualTo(was);
  }

  @Test
  void theGroundComesBackEvenWhenAWarBreaksDownOrWillNotEnd() {
    var console = grounds.server.getConsoleSender();
    var was = ground().getType();
    begin(console, DemoWars.Role.WATCH, 2);
    ground().setType(Material.WATER);
    bots.lost = true;
    pass(20);
    assertThat(wars.stop(console)).isZero();
    assertThat(ground().getType()).isEqualTo(was);

    bots.lost = false;
    begin(console, DemoWars.Role.WATCH, 2);
    ground().setType(Material.WATER);
    bots.stuck = true;

    assertThatThrownBy(() -> wars.stop(console)).hasMessage("the bots will not go");
    pass(20);

    assertThat(ground().getType()).isEqualTo(was);
    assertThat(grounds.tickets.holds(grounds.world, 0, 0)).isZero();
  }

  static Stream<Supplier<RuntimeException>> failures() {
    return Stream.of(
        NoSuchElementException::new,
        () -> new IllegalArgumentException("nobody can stand in there"),
        () -> new UnsupportedOperationException("not simulated"));
  }

  @ParameterizedTest
  @MethodSource("failures")
  void aWarIsCalledOffWhateverElseGoesWrongInIt(Supplier<RuntimeException> failure) {
    var console = grounds.server.getConsoleSender();
    var was = ground().getType();
    begin(console, DemoWars.Role.WATCH, 2);
    ground().setType(Material.WATER);
    heard(console);

    bots.failure = Optional.of(failure);
    assertThatThrownBy(() -> pass(1)).hasStackTraceContaining(failure.get().getClass().getName());
    bots.failure = Optional.empty();
    pass(20);

    assertThat(wars.running()).isEmpty();
    assertThat(heard(console)).singleElement().asString().contains("broke down");
    assertThat(bots.closed).isEqualTo(1);
    assertThat(ground().getType()).isEqualTo(was);
  }

  @Test
  void aServerStoppingPutsTheGroundBackEvenWhenAWarWillNotEnd() {
    var was = ground().getType();
    begin(grounds.server.getConsoleSender(), DemoWars.Role.WATCH, 2);
    ground().setType(Material.WATER);
    bots.stuck = true;

    assertThatThrownBy(() -> wars.close()).hasMessage("the bots will not go");

    assertThat(ground().getType()).isEqualTo(was);
    assertThat(grounds.tickets.holds(grounds.world, 0, 0)).isZero();
  }

  @Test
  void aTurretStandsOnlyOnGroundThatIsPutBack() {
    var player = grounds.server.addPlayer();
    begin(player, DemoWars.Role.ATTACK, 2);
    heard(player);
    var arsenal = wars.running().orElseThrow().arsenal();
    player.getInventory().setHeldItemSlot(4);
    var turrets = player.getInventory().getItemInMainHand();
    var number = turrets.getAmount();

    arsenal.use(player, turrets, new Location(grounds.world, 70, Y, 8));

    assertThat(grounds.world.getBlockAt(70, Y, 8).getType()).isEqualTo(Material.AIR);
    assertThat(turrets.getAmount()).isEqualTo(number);
    assertThat(heard(player)).last().asString().contains("too far from the battlefield");

    arsenal.use(player, turrets, new Location(grounds.world, 60, Y, 12));

    assertThat(grounds.world.getBlockAt(60, Y, 12).getType()).isEqualTo(Material.DISPENSER);
    assertThat(turrets.getAmount()).isEqualTo(number - 1);
  }

  @Test
  void automatonsAreToldOfTurretsThatComeAndGo() {
    var player = grounds.server.addPlayer();
    begin(player, DemoWars.Role.ATTACK, 2);
    var arsenal = wars.running().orElseThrow().arsenal();
    var turret = grounds.world.getBlockAt(60, Y, 12);

    assertThat(arsenal.turrets().place(Side.ATTACKERS, turret)).isTrue();
    assertThat(bots.changed).last().isEqualTo(new Spot(60, Y, 12));
    bots.changed.clear();
    arsenal.turrets().taken(new Tile(3, 0), Side.DEFENDERS);
    assertThat(turret.getType()).isEqualTo(Material.AIR);
    assertThat(bots.changed).contains(new Spot(60, Y, 12));
  }

  @Test
  void whatAutomatonsDigAndBuildIsPutBackAndBeyondTheEdgeTheyMayNot() {
    listen();
    var console = grounds.server.getConsoleSender();
    begin(console, DemoWars.Role.WATCH, 2);
    var automaton = Objects.requireNonNull(grounds.server.getPlayer(bots.living.iterator().next()));
    var dug = ground();
    var was = dug.getType();
    var built = grounds.world.getBlockAt(20, Y, 3);

    assertThat(new BlockBreakEvent(grounds.world.getBlockAt(70, 3, 3), automaton).callEvent())
        .isFalse();
    assertThat(new BlockBreakEvent(dug, automaton).callEvent()).isTrue();
    dug.setType(Material.AIR);
    built.setType(Material.COBBLESTONE);
    wars.stop(console);
    pass(20);

    assertThat(dug.getType()).isEqualTo(was);
    assertThat(built.getType()).isEqualTo(Material.AIR);
  }

  @Test
  void whatHungOnADugBlockDoesNotDrop() {
    listen();
    begin(grounds.server.getConsoleSender(), DemoWars.Role.WATCH, 2);
    assertThat(drops(20)).isFalse();
    assertThat(drops(200)).isTrue();
  }

  private boolean drops(int x) {
    var torch = grounds.world.getBlockAt(x, Y, 3);
    var air = Material.AIR.createBlockData();
    var event = new BlockDestroyEvent(torch, air, air, 0, true);
    event.callEvent();
    return event.willDrop();
  }

  @Test
  void automatonsCarryToolsToMatchTheirSwords() {
    begin(grounds.server.getConsoleSender(), DemoWars.Role.WATCH, 2);
    for (var id : bots.living) {
      var items = Objects.requireNonNull(grounds.server.getPlayer(id)).getInventory();
      var sword = Objects.requireNonNull(items.getItem(0)).getType().name();
      assertThat(
              List.of(8, 7, 6).stream()
                  .map(slot -> Objects.requireNonNull(items.getItem(slot)).getType().name()))
          .containsExactly(
              sword.replace("SWORD", "PICKAXE"),
              sword.replace("SWORD", "SHOVEL"),
              sword.replace("SWORD", "AXE"));
    }
  }

  @Test
  void whoeverDoesNotFightComesToNoHarm() {
    listen();
    var cow = grounds.world.spawn(new Location(grounds.world, 20, Y, 8), Cow.class);
    begin(grounds.server.getConsoleSender(), DemoWars.Role.WATCH, 2);
    var automaton = Objects.requireNonNull(grounds.server.getPlayer(bots.living.iterator().next()));

    assertThat(hurts(cow)).isFalse();
    assertThat(hurts(automaton)).isTrue();
    wars.stop(grounds.server.getConsoleSender());
    pass(20);
    assertThat(hurts(cow)).as("the war is over").isTrue();
  }

  private static boolean hurts(LivingEntity victim) {
    var before = victim.getHealth();
    victim.setNoDamageTicks(0);
    victim.damage(1, DamageSource.builder(DamageType.EXPLOSION).build());
    return victim.getHealth() < before;
  }

  private void listen() {
    grounds
        .server
        .getPluginManager()
        .registerEvents(new GroundListener(wars), grounds.context.plugin());
  }

  @Test
  void aSatchelTakesItsPriceAndIsKept() {
    wars = wars(false);
    var player = grounds.server.addPlayer();
    begin(player, DemoWars.Role.ATTACK, 2);

    throwSatchel(player);

    assertThat(plainTnt(player)).isEqualTo(3 * 64 - 5);
    assertThat(grounds.world.getEntitiesByClass(TNTPrimed.class)).hasSize(1);

    throwSatchel(player);

    assertThat(plainTnt(player)).as("it is still cooling down").isEqualTo(3 * 64 - 5);
  }

  @Test
  void nobodyPaysWhileTntIsFree() {
    var player = grounds.server.addPlayer();
    begin(player, DemoWars.Role.ATTACK, 2);
    player.getInventory().removeItem(new ItemStack(Material.TNT, 3 * 64));

    throwSatchel(player);

    assertThat(grounds.world.getEntitiesByClass(TNTPrimed.class)).hasSize(1);
  }

  @Test
  void aBombArrowTakesItsPotencysPriceOrIsNotShot() {
    wars = wars(false);
    var player = grounds.server.addPlayer();
    begin(player, DemoWars.Role.ATTACK, 2);
    var arsenal = wars.running().orElseThrow().arsenal();
    player.getInventory().setHeldItemSlot(2);

    assertThat(arsenal.adjust(player)).isTrue();
    assertThat(shoots(player)).isTrue();
    assertThat(plainTnt(player)).isEqualTo(3 * 64 - 45);

    assertThat(arsenal.adjust(player)).isTrue();
    assertThat(shoots(player)).isTrue();
    assertThat(plainTnt(player)).isEqualTo(3 * 64 - 45 - 125);

    assertThat(shoots(player)).as("22 are left of the 125 it takes").isFalse();
    assertThat(plainTnt(player)).isEqualTo(3 * 64 - 45 - 125);
  }

  private boolean shoots(Player player) {
    var arrow = grounds.world.spawn(new Location(grounds.world, 8, Y, 8), Arrow.class);
    return wars.running()
        .orElseThrow()
        .arsenal()
        .shot(player, player.getInventory().getItemInMainHand(), arrow);
  }

  @Test
  void waterRunsInsideTheGroundAndStopsAtItsEdge() {
    listen();
    assertThat(flows(63)).as("before a war").isTrue();
    begin(grounds.server.getConsoleSender(), DemoWars.Role.WATCH, 2);

    assertThat(flows(62)).isTrue();
    assertThat(flows(63)).isFalse();
  }

  /** Whether water may run east from {@code x}; the ground ends at 63. */
  private boolean flows(int x) {
    var from = grounds.world.getBlockAt(x, Y, 8);
    var event = new BlockFromToEvent(from, grounds.world.getBlockAt(x + 1, Y, 8));
    grounds.server.getPluginManager().callEvent(event);
    return !event.isCancelled();
  }

  private void throwSatchel(Player player) {
    var satchel = player.getInventory().getItem(3);
    var arsenal = wars.running().orElseThrow().arsenal();
    assertThat(arsenal.use(player, satchel, null)).isTrue();
    assertThat(satchel).isNotNull();
    assertThat(player.getInventory().getItem(3)).isEqualTo(satchel);
  }

  private static int plainTnt(Player player) {
    var plain = new ItemStack(Material.TNT);
    return player.getInventory().all(Material.TNT).values().stream()
        .filter(plain::isSimilar)
        .mapToInt(ItemStack::getAmount)
        .sum();
  }
}
