package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.core.flight.FlightChecks;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel.Source;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotBook.Refusal;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotKeeper;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.skyplay.adapter.paper.Racer.Stage;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayCopy;
import com.shepherdjerred.thestorm.skyplay.domain.race.BestTime;
import com.shepherdjerred.thestorm.skyplay.domain.race.Course;
import com.shepherdjerred.thestorm.skyplay.domain.race.Flight;
import com.shepherdjerred.thestorm.skyplay.domain.race.Flight.Fix;
import com.shepherdjerred.thestorm.skyplay.domain.race.RacesConfig.Rules;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BiConsumer;
import java.util.function.Function;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Sound;
import org.bukkit.SoundCategory;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.Plugin;
import org.bukkit.util.Vector;

/**
 * Players racing. A racer's belongings are in the {@link SnapshotKeeper} from the first tick to the
 * last, so every way out of a race, a crash included, ends with them back at the start exactly as
 * they were, and never with the loaned glider. Main thread only.
 */
final class Races {

  private static final String SCOPE = "race";

  /** Nobody may start a race from farther away than this. */
  private static final double REACH = 16;

  /** The anti-cheat leaves the launch alone for this long, and watches the rest. */
  private static final Duration LAUNCH = Duration.ofSeconds(1);

  /** Ticks without gliding that end a race. */
  private static final int STILL = 20;

  private static final Duration SECOND = Duration.ofSeconds(1);

  /** The server side of things. */
  record Host(Plugin plugin, InstantSource time, ActionBarChannel bars, ChunkTickets tickets) {}

  /**
   * What decides who races and hears who did.
   *
   * @param refusal why a player may not race now
   * @param finished told of every finished race
   */
  record Ends(
      Function<Player, Optional<Component>> refusal, BiConsumer<Player, BestTime> finished) {}

  private final Host host;
  private final Rules rules;
  private final SnapshotKeeper keeper;
  private final Ends ends;
  private final FlightChecks checks;

  /** Concurrent, because whether someone races is also asked off the main thread. */
  private final Map<UUID, Racer> racers = new ConcurrentHashMap<>();

  Races(Host host, Rules rules, Belongings belongings, Ends ends) {
    this.host = host;
    this.rules = rules;
    this.keeper = belongings.keeper();
    this.checks = belongings.checks();
    this.ends = ends;
  }

  /** What is taken from a racer, and given back: what they carry, and the anti-cheat's checks. */
  record Belongings(SnapshotKeeper keeper, FlightChecks checks) {}

  Optional<Racer> racer(UUID player) {
    return Optional.ofNullable(racers.get(player));
  }

  SnapshotKeeper keeper() {
    return keeper;
  }

  /** Whether {@code player} stands where {@code course} starts. */
  static boolean atStart(Player player, Course course) {
    return Places.point(Places.of(player)).distance(course.start().board()) <= REACH;
  }

  /** Starts a race, or tells {@code player} why not. */
  void join(Player player, Course course) {
    var refusal = refusal(player, course);
    if (refusal.isPresent()) {
      player.sendMessage(HouseStyle.error(SkyplayCopy.raceLabel(), refusal.orElseThrow()));
      return;
    }
    var racer =
        new Racer(
            player,
            course,
            new Flight(course, rules.radius()),
            new Hoops(host.plugin(), player, course, rules.radius()));
    racers.put(player.getUniqueId(), racer);
    hold(racer);
    keeper.capture(player, SCOPE, stored -> saved(racer, stored));
  }

  private Optional<Component> refusal(Player player, Course course) {
    if (racers.containsKey(player.getUniqueId())) {
      return Optional.of(text(SkyplayCopy.raceLocked()));
    }
    var refused = ends.refusal().apply(player);
    if (refused.isPresent()) {
      return refused;
    }
    if (!atStart(player, course)) {
      return Optional.of(text(SkyplayCopy.raceGone()));
    }
    return keeper
        .refusal(player.getUniqueId())
        .map(why ->
            text(
                why == Refusal.CLEANUP_STALLED ? SkyplayCopy.raceRelog() : SkyplayCopy.raceWait()));
  }

  private void saved(Racer racer, boolean stored) {
    if (!racing(racer)) {
      return;
    }
    var player = racer.player();
    if (!stored) {
      racers.remove(player.getUniqueId());
      release(racer);
      player.sendMessage(HouseStyle.error(SkyplayCopy.raceLabel(), text(SkyplayCopy.raceFailed())));
      return;
    }
    racer.carry(() -> {
      player.setGameMode(GameMode.ADVENTURE);
      player.teleport(deck(racer));
    });
    LoanedGlider.wear(player.getInventory());
    racer.enter(Stage.COUNTDOWN, now());
    racer.hoops().show(0);
    player.sendMessage(HouseStyle.info(SkyplayCopy.raceLabel(), text(SkyplayCopy.raceTaken())));
  }

  private boolean racing(Racer racer) {
    return racers.get(racer.player().getUniqueId()) == racer;
  }

  void tick() {
    for (var racer : List.copyOf(racers.values())) {
      switch (racer.stage()) {
        case SAVING -> {}
        case COUNTDOWN -> count(racer);
        case FLYING -> watch(racer);
      }
    }
  }

  private void count(Racer racer) {
    var left = rules.countdown().minus(Duration.between(racer.since(), now()));
    if (!left.isPositive()) {
      launch(racer);
      return;
    }
    var seconds = Math.ceilDiv(left.toMillis(), SECOND.toMillis());
    if (racer.countTo(seconds)) {
      title(racer.player(), text(String.valueOf(seconds)), text(SkyplayCopy.raceCountdown()));
      sound(racer.player(), Sound.BLOCK_NOTE_BLOCK_HAT, 1);
    }
  }

  private void launch(Racer racer) {
    var player = racer.player();
    if (!checks.beginAssistance(player.getUniqueId())) {
      end(racer, SkyplayCopy.raceFailed());
      return;
    }
    var course = racer.course();
    racer.carry(() ->
        player.teleport(Places.location(racer.world(), course.start().launch(), course.heading())));
    player.setGliding(true);
    player.setVelocity(Places.vector(course.heading().times(rules.push())));
    racer.enter(Stage.FLYING, now());
    title(player, text(SkyplayCopy.raceGo()), Component.empty());
    sound(player, Sound.ENTITY_BREEZE_SHOOT, 1);
  }

  /**
   * Whether {@code racer} has only just left the deck. The server still takes them for standing on
   * it until their client says otherwise, and would fold the glider they were launched on.
   */
  boolean launching(Racer racer) {
    return racer.stage() == Stage.FLYING
        && Duration.between(racer.since(), now()).compareTo(LAUNCH) < 0;
  }

  private void watch(Racer racer) {
    var player = racer.player();
    var flown = Duration.between(racer.since(), now());
    if (!launching(racer)) {
      checks.endAssistance(player.getUniqueId());
    }
    if (racer.still(player.isGliding()) >= STILL || player.getY() < racer.world().getMinHeight()) {
      end(racer, SkyplayCopy.raceLanded());
      return;
    }
    if (flown.compareTo(rules.limit()) > 0) {
      end(racer, SkyplayCopy.raceSlow());
      return;
    }
    var flight = racer.flight();
    racer.hoops().show(flight.passed());
    host.bars()
        .show(
            player,
            Source.TRAVEL,
            text(
                flight.passed() == 0
                    ? SkyplayCopy.raceBefore()
                    : SkyplayCopy.raceProgress(
                        BestTime.text(flight.elapsed(now())),
                        flight.passed(),
                        racer.course().rings().size())));
  }

  /** {@code racer} flew from {@code from} to {@code to}. */
  void moved(Racer racer, Location from, Location to) {
    if (racer.stage() != Stage.FLYING) {
      return;
    }
    var now = now();
    var step =
        racer
            .flight()
            .move(new Fix(Places.point(from), racer.moved(now)), new Fix(Places.point(to), now));
    switch (step) {
      case NONE -> {}
      case RING -> push(racer, to);
      case FINISHED -> finish(racer, now);
      case MISSED -> end(racer, SkyplayCopy.raceMissed());
    }
  }

  private void push(Racer racer, Location at) {
    var player = racer.player();
    player.setVelocity(at.getDirection().multiply(rules.push()));
    racer.hoops().show(racer.flight().passed());
    sound(player, Sound.ENTITY_EXPERIENCE_ORB_PICKUP, 1.2f);
    sound(player, Sound.ENTITY_BREEZE_SHOOT, 1.4f);
  }

  private void finish(Racer racer, Instant now) {
    var player = racer.player();
    var course = racer.course();
    var time = new BestTime(player.getUniqueId(), course.id(), racer.flight().time(), now);
    end(racer, SkyplayCopy.raceFinished(course.name(), BestTime.text(time.time())));
    title(player, text(BestTime.text(time.time())), text(course.name()));
    sound(player, Sound.UI_TOAST_CHALLENGE_COMPLETE, 1);
    ends.finished().accept(player, time);
  }

  /** Ends a race: the glider is gone and the player is back where they began, as they were. */
  void end(Racer racer, String why) {
    var player = racer.player();
    if (!racers.remove(player.getUniqueId(), racer)) {
      return;
    }
    checks.endAssistance(player.getUniqueId());
    racer.hoops().clear();
    host.bars().clear(player.getUniqueId(), Source.TRAVEL);
    player.setGliding(false);
    player.setVelocity(new Vector());
    var gifts = player.isDead() ? List.<ItemStack>of() : LoanedGlider.gifts(player.getInventory());
    var outcome = keeper.restore(player);
    player.setFallDistance(0);
    release(racer);
    player.sendMessage(HouseStyle.info(SkyplayCopy.raceLabel(), text(why)));
    if (outcome == SnapshotKeeper.Outcome.RESTORED) {
      give(player, gifts);
    }
  }

  private static void give(Player player, List<ItemStack> gifts) {
    for (var gift : gifts) {
      for (var left : player.getInventory().addItem(gift).values()) {
        player.getWorld().dropItem(Places.of(player), left);
      }
    }
  }

  /** Keeps the start loaded, so that coming back to it is quick. */
  private void hold(Racer racer) {
    var deck = deck(racer);
    host.tickets().hold(racer.world(), deck.getBlockX() >> 4, deck.getBlockZ() >> 4);
  }

  private void release(Racer racer) {
    var deck = deck(racer);
    host.tickets().release(racer.world(), deck.getBlockX() >> 4, deck.getBlockZ() >> 4);
  }

  private static Location deck(Racer racer) {
    var course = racer.course();
    return Places.location(racer.world(), course.start().deck(), course.heading());
  }

  /** Ends every race. */
  void stop() {
    List.copyOf(racers.values()).forEach(racer -> end(racer, SkyplayCopy.raceClosed()));
    checks.stop();
  }

  private Instant now() {
    return host.time().instant();
  }

  private static Component text(String text) {
    return Component.text(text);
  }

  private static void title(Player player, Component title, Component below) {
    player.showTitle(
        Title.title(
            title.color(NamedTextColor.GOLD),
            below.color(NamedTextColor.YELLOW),
            Title.Times.times(Duration.ZERO, SECOND, Duration.ofMillis(250))));
  }

  private static void sound(Player player, Sound sound, float pitch) {
    player.playSound(player, sound, SoundCategory.PLAYERS, 0.7f, pitch);
  }
}
