package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.skyplay.app.BestTimeStore;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayCopy;
import com.shepherdjerred.thestorm.skyplay.domain.race.BestTime;
import com.shepherdjerred.thestorm.skyplay.domain.race.BestTimes;
import com.shepherdjerred.thestorm.skyplay.domain.race.Course;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** The best times, with the names to show for them. Main thread only. */
final class Standings {

  /** Lines of fastest times shown for a course. */
  private static final int LINES = 5;

  /** Where the times live and who names their players. */
  record Sources(
      BestTimeStore store, PlayerNames names, Executor mainThread, ComponentLogger logger) {}

  private final List<Course> courses;
  private final Sources sources;
  private final BestTimes times = new BestTimes();
  private final Map<String, List<String>> lines = new HashMap<>();
  private boolean loaded;

  Standings(List<Course> courses, Sources sources) {
    this.courses = courses;
    this.sources = sources;
  }

  void load() {
    var _ =
        sources
            .store()
            .all()
            .thenAcceptAsync(
                stored -> {
                  stored.forEach(times::offer);
                  loaded = true;
                  courses.forEach(course -> write(course.id()));
                },
                sources.mainThread())
            .whenComplete((_, failure) -> report(failure));
  }

  /** Whether the times are read; before that nobody can be told where they stand. */
  boolean loaded() {
    return loaded;
  }

  Optional<BestTime> of(UUID player, Course course) {
    return times.of(player, course.id());
  }

  /** The fastest times on {@code course}, ready to show. */
  List<String> lines(Course course) {
    return lines.getOrDefault(course.id(), List.of());
  }

  /** {@code player} finished a race. */
  void finished(Player player, BestTime time) {
    if (!times.offer(time)) {
      times
          .of(time.player(), time.course())
          .ifPresent(best -> tell(player, SkyplayCopy.raceBestWas(BestTime.text(best.time()))));
      return;
    }
    var _ = sources.store().save(time).whenComplete((_, failure) -> report(failure));
    var rank = times.rank(time);
    tell(player, SkyplayCopy.raceBest(rank));
    write(time.course());
    if (rank == 1) {
      celebrate(player, time);
    }
  }

  private void celebrate(Player player, BestTime time) {
    var course =
        courses.stream().filter(one -> one.id().equals(time.course())).findFirst().orElseThrow();
    var _ =
        sources
            .names()
            .displayName(time.player())
            .thenAcceptAsync(
                name -> {
                  var news =
                      HouseStyle.info(
                          SkyplayCopy.raceLabel(),
                          Component.text(
                              SkyplayCopy.raceRecord(
                                  name, course.name(), BestTime.text(time.time()))));
                  player.getWorld().getPlayers().forEach(one -> one.sendMessage(news));
                },
                sources.mainThread())
            .whenComplete((_, failure) -> report(failure));
  }

  private static void tell(Player player, String message) {
    player.sendMessage(HouseStyle.success(SkyplayCopy.raceLabel(), Component.text(message)));
  }

  private void write(String course) {
    var fastest = times.fastest(course, LINES);
    var _ =
        sources
            .names()
            .displayNames(fastest.stream().map(BestTime::player).toList())
            .thenAcceptAsync(
                names -> {
                  var written = new ArrayList<String>();
                  for (var time : fastest) {
                    written.add(
                        SkyplayCopy.raceMenuLine(
                            written.size() + 1,
                            names.getOrDefault(time.player(), PlayerNames.UNKNOWN),
                            BestTime.text(time.time())));
                  }
                  lines.put(course, List.copyOf(written));
                },
                sources.mainThread())
            .whenComplete((_, failure) -> report(failure));
  }

  private void report(@Nullable Throwable failure) {
    if (failure != null) {
      sources.logger().error("Could not keep or show race times", failure);
    }
  }

  CompletableFuture<Void> reset(UUID player) {
    return CompletableFuture.runAsync(
            () -> {
              times.forget(player);
              courses.forEach(course -> write(course.id()));
            },
            sources.mainThread())
        .thenCompose(_ -> sources.store().reset(player));
  }
}
