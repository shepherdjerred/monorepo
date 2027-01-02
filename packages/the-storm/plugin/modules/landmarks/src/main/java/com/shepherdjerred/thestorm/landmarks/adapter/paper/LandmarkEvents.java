package com.shepherdjerred.thestorm.landmarks.adapter.paper;

import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Spots;
import com.shepherdjerred.thestorm.landmarks.adapter.paper.scene.Tools;
import com.shepherdjerred.thestorm.landmarks.app.LandmarkStore;
import com.shepherdjerred.thestorm.landmarks.domain.Guide;
import com.shepherdjerred.thestorm.landmarks.domain.LandmarksCopy;
import com.shepherdjerred.thestorm.landmarks.domain.run.SiteRun;
import com.shepherdjerred.thestorm.landmarks.domain.step.Landmark;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsSpots;
import java.time.Duration;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.jspecify.annotations.Nullable;

/** Every event in the world. */
final class LandmarkEvents implements Listener {
  private static final Duration TICK = Duration.ofMillis(50);

  /** Ticks between two looks for mobs that got out of their site. */
  private static final int LEASH = 4;

  private final Tools tools;
  private final LandmarkStore store;
  private final List<SiteEvent.Site> all;
  private List<SiteEvent> sites = List.of();
  private @Nullable Cancellable ticking;
  private int ticks;

  /** Fails when a building lacks a spot that its event needs. */
  LandmarkEvents(Tools tools, LandmarkStore store, Built built, List<Landmark> landmarks) {
    this.tools = tools;
    this.store = store;
    all =
        built.places().places().stream()
            .flatMap(place ->
                landmarks.stream()
                    .filter(landmark -> landmark.covers(place.id()))
                    .map(landmark ->
                        new SiteEvent.Site(place, new Spots(place.id(), built.spots()), landmark)))
            .toList();
    for (var site : all) site.landmark().spots().forEach(site.spots()::require);
  }

  /** Every landmark here, for whoever looks for one. */
  List<Guide.Goal> goals() {
    return all.stream()
        .map(site ->
            new Guide.Goal(
                site.place().id(),
                site.place().name(),
                site.spots().one(site.landmark().start().spot())))
        .toList();
  }

  /** Where the buildings are, and the named spots in them. */
  record Built(SkylandsPlaces places, SkylandsSpots spots) {}

  /**
   * Opens every site.
   *
   * @param rests when those that were won lately can be played again
   */
  void start(Map<String, Instant> rests) {
    sites =
        all.stream()
            .map(site ->
                new SiteEvent(
                    site, tools, this::won, rests.getOrDefault(site.place().id(), Instant.EPOCH)))
            .toList();
    ticking = tools.context().scheduler().repeatOnMainThread(TICK, TICK, this::tick);
  }

  private void tick() {
    var players = tools.world().getPlayers().stream().filter(LandmarkEvents::plays).toList();
    for (var site : sites) site.tick(players);
    if (++ticks % LEASH == 0) tools.mobs().leash();
  }

  private static boolean plays(Player player) {
    return Humans.isHuman(player);
  }

  private void won(String site, Collection<UUID> winners, Instant ready) {
    var _ =
        store
            .won(site, winners, ready)
            .whenCompleteAsync(
                (_, failure) -> {
                  if (failure != null) {
                    tools.context().logger().error("Could not save a win at {}", site, failure);
                    return;
                  }
                  for (var winner : winners) {
                    var player = tools.context().plugin().getServer().getPlayer(winner);
                    if (player == null) continue;
                    player.sendMessage(
                        Component.text(LandmarksCopy.eventWon(), NamedTextColor.GOLD));
                  }
                },
                tools.context().scheduler().mainThread());
  }

  /** The run at a site, if it has one. */
  Optional<SiteRun> run(String site) {
    return sites.stream().filter(one -> one.id().equals(site)).findFirst().map(SiteEvent::run);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDeath(PlayerDeathEvent event) {
    var player = event.getEntity().getUniqueId();
    sites.forEach(site -> site.fell(player));
  }

  void stop() {
    if (ticking != null) ticking.cancel();
    ticking = null;
    sites.forEach(SiteEvent::stop);
    sites = List.of();
  }
}
