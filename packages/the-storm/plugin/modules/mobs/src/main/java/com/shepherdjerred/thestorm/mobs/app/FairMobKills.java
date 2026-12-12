package com.shepherdjerred.thestorm.mobs.app;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;

/** Fair, player-attributed kills of naturally levelled mobs, delivered on the main thread. */
public final class FairMobKills {
  private final List<Consumer<Kill>> listeners = new ArrayList<>();
  private final ModuleContext context;

  public FairMobKills(ModuleContext context) {
    this.context = context;
  }

  public void subscribe(Consumer<Kill> listener) {
    listeners.add(listener);
  }

  public void publish(UUID player, int level) {
    var _ =
        context
            .database()
            .write(dsl -> {
              dsl.execute(
                  "INSERT INTO mobs_fair_kill_progress (player, kills, maximum_level) VALUES (?, 1, ?) "
                      + "ON CONFLICT(player) DO UPDATE SET kills = kills + 1, maximum_level = MAX(maximum_level, excluded.maximum_level)",
                  player.toString(),
                  level);
              var row =
                  java.util.Objects.requireNonNull(
                      dsl.fetchOne(
                          "SELECT kills, maximum_level FROM mobs_fair_kill_progress WHERE player = ?",
                          player.toString()));
              return new Kill(
                  player,
                  java.util.Objects.requireNonNull(row.get(0, Integer.class)),
                  java.util.Objects.requireNonNull(row.get(1, Integer.class)));
            })
            .whenCompleteAsync(
                (kill, failure) -> {
                  if (failure != null) {
                    context.logger().error("Could not save fair mob kill", failure);
                    return;
                  }
                  List.copyOf(listeners).forEach(listener -> listener.accept(kill));
                },
                context.scheduler().mainThread());
  }

  public CompletableFuture<Kill> progress(UUID player) {
    return context
        .database()
        .read(dsl -> {
          var row =
              dsl.fetchOne(
                  "SELECT kills, maximum_level FROM mobs_fair_kill_progress WHERE player = ?",
                  player.toString());
          return row == null
              ? new Kill(player, 0, 0)
              : new Kill(
                  player,
                  java.util.Objects.requireNonNull(row.get(0, Integer.class)),
                  java.util.Objects.requireNonNull(row.get(1, Integer.class)));
        });
  }

  public CompletableFuture<Void> reset(UUID player) {
    return context
        .database()
        .write(dsl ->
            dsl.execute("DELETE FROM mobs_fair_kill_progress WHERE player = ?", player.toString()))
        .thenAccept(ignored -> {});
  }

  public record Kill(UUID player, int count, int maximumLevel) {}
}
