package com.shepherdjerred.thestorm.landmarks.adapter.paper;

import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Scene;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Spots;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Stage;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Tools;
import com.shepherdjerred.thestorm.landmarks.domain.Bounds;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import com.shepherdjerred.thestorm.landmarks.domain.run.Change;
import com.shepherdjerred.thestorm.landmarks.domain.run.Presence;
import com.shepherdjerred.thestorm.landmarks.domain.run.RunRules;
import com.shepherdjerred.thestorm.landmarks.domain.run.SiteRun;
import com.shepherdjerred.thestorm.landmarks.domain.step.Landmark;
import com.shepherdjerred.thestorm.mobs.app.PlaceLevels;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import java.time.Instant;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Sound;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** The event of one building in the world. */
final class SiteEvent {
  /** Ticks between two looks at who is where. */
  private static final int LOOK = 10;

  /** Told about a win, to write it down. */
  @FunctionalInterface
  interface Wins {
    void won(String site, Collection<UUID> winners, Instant ready);
  }

  /** Which building, and what happens in it. */
  record Site(SkylandsPlaces.Place place, Spots spots, Landmark landmark) {}

  private final Site site;
  private final Tools tools;
  private final Wins wins;
  private final Spot start;
  private final Bounds bounds;
  private final SiteRun run;
  private final BossBar bar =
      BossBar.bossBar(Component.empty(), 0, BossBar.Color.PURPLE, BossBar.Overlay.PROGRESS);
  private final Set<Player> viewers = new HashSet<>();
  private @Nullable Scene scene;
  private @Nullable Stage stage;
  private int tick;

  /**
   * Waits for players.
   *
   * @param ready when it can next be played
   */
  SiteEvent(Site site, Tools tools, Wins wins, Instant ready) {
    this.site = site;
    this.tools = tools;
    this.wins = wins;
    start = site.spots().one(site.landmark().start().spot());
    bounds = bounds(site.place().extent());
    var pauses = tools.config().pauses();
    run =
        new SiteRun(
            new RunRules(site.landmark().steps().size(), pauses.empty(), pauses.rest()), ready);
  }

  String id() {
    return site.place().id();
  }

  SiteRun run() {
    return run;
  }

  void tick(List<Player> players) {
    if (tick++ % LOOK == 0) apply(run.look(presence(players), now()));
    var acting = stage;
    if (acting == null || scene == null) return;
    var fighting = run.fighting();
    var fighters =
        players.stream()
            .filter(player -> fighting.contains(player.getUniqueId()) && !player.isDead())
            .toList();
    show(fighters, acting);
    // While nobody is inside, everything waits for the run to start over.
    if (fighters.isEmpty()) return;
    scene.next(fighters);
    acting.tick();
    if (acting.closed()) run.close();
    if (acting.done()) apply(run.stepDone(now()));
  }

  void fell(UUID player) {
    run.fell(player);
  }

  /** Takes everything of a run in progress out of the world. */
  void stop() {
    if (stage != null) stage.stop();
    stage = null;
    scene = null;
    viewers.forEach(player -> tools.context().hud().bossBars().hide(player, bar));
    viewers.clear();
  }

  private Instant now() {
    return tools.context().time().instant();
  }

  // ---- who is here ---------------------------------------------------------------------------

  private Presence presence(List<Player> players) {
    var starting = new HashSet<UUID>();
    var inside = new HashSet<UUID>();
    for (var player : players) {
      if (player.isDead() || player.getGameMode() == GameMode.SPECTATOR) continue;
      var at = Scene.at(player);
      if (!bounds.holds(at)) continue;
      inside.add(player.getUniqueId());
      if (at.distance(start) <= site.landmark().start().radius()) {
        starting.add(player.getUniqueId());
      }
    }
    return new Presence(starting, inside);
  }

  private static Bounds bounds(SkylandsPlaces.Extent extent) {
    return new Bounds(
        extent.areas().stream()
            .map(area ->
                new Bounds.Box(
                    new Spot(area.low().x(), area.low().y(), area.low().z()),
                    new Spot(area.high().x() + 1, area.high().y() + 1, area.high().z() + 1)))
            .toList());
  }

  // ---- what happens --------------------------------------------------------------------------

  private void apply(List<Change> changes) {
    for (var change : changes) {
      switch (change) {
        case Change.Started _ -> begin();
        case Change.Joined _ -> {
          // The boss bar and the hints show that they are in.
        }
        case Change.TooLate(var player) ->
            tell(player, LandmarksCopy.eventTooLate(), NamedTextColor.YELLOW);
        case Change.StepBegan(var step) -> step(step);
        case Change.Won(var winners, var ready) -> win(winners, ready);
        case Change.Abandoned _ -> {
          run.members()
              .forEach(player -> tell(player, LandmarksCopy.eventAbandoned(), NamedTextColor.GRAY));
          stop();
        }
      }
    }
  }

  private void begin() {
    var levels = tools.context().services().require(PlaceLevels.class);
    var at = new Location(tools.world(), start.x(), start.y(), start.z());
    scene = new Scene(tools, site.spots(), levels.levelAt(at), bounds);
  }

  private void step(int step) {
    if (scene == null) throw new IllegalStateException("a step begins after its event");
    if (stage != null) stage.stop();
    var fighting = run.fighting();
    scene.next(
        tools.world().getPlayers().stream()
            .filter(player -> fighting.contains(player.getUniqueId()))
            .toList());
    stage = Stages.of(site.landmark().steps().get(step), scene);
  }

  private void win(Set<UUID> winners, Instant ready) {
    stop();
    wins.won(id(), winners, ready);
    for (var winner : winners) {
      var player = tools.context().plugin().getServer().getPlayer(winner);
      if (player != null && tools.context().hud().sounds(winner)) {
        player.playSound(player, Sound.UI_TOAST_CHALLENGE_COMPLETE, 0.8F, 1);
      }
    }
  }

  private void tell(UUID id, String text, NamedTextColor color) {
    var player = tools.context().plugin().getServer().getPlayer(id);
    if (player != null) player.sendMessage(Component.text(text, color));
  }

  private void show(List<Player> fighters, Stage acting) {
    var status = acting.status();
    bar.name(Component.text(status.title()));
    bar.progress((float) Math.clamp(status.progress(), 0, 1));
    bar.color(status.color());
    var bars = tools.context().hud().bossBars();
    viewers.removeIf(player -> {
      if (fighters.contains(player)) return false;
      bars.hide(player, bar);
      return true;
    });
    for (var player : fighters) if (viewers.add(player)) bars.show(player, bar);
  }
}
