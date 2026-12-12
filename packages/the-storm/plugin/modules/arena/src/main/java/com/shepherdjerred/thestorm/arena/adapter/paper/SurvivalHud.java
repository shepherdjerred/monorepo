package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.core.hud.ActionBarChannel.Source;
import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/** Round information stays visible while short interaction messages take action-bar priority. */
final class SurvivalHud {
  private static final Duration CONTEXT_HOLD = Duration.ofMillis(400);

  record Hint(long sequence, Instant expires) {}

  private final SurvivalRunner runner;
  private final SurvivalSidebar sidebar;
  private final BossBar rounds;
  private final Map<UUID, Hint> hints = new HashMap<>();
  private long nextHint;

  boolean busy(Player player) {
    var hint = hints.get(player.getUniqueId());
    return hint != null && runner.context().time().instant().isBefore(hint.expires());
  }

  boolean ownsHint(UUID player, Hint hint) {
    return hint.equals(hints.get(player));
  }

  void clearHint(UUID player, Hint hint) {
    if (ownsHint(player, hint)) {
      hints.remove(player);
      runner.context().hud().actionBars().clear(player, Source.ARENA_HINT);
    }
  }

  private final Map<UUID, org.bukkit.entity.TextDisplay> downed = new HashMap<>();

  SurvivalHud(SurvivalRunner runner) {
    this.runner = runner;
    sidebar = new SurvivalSidebar(runner);
    rounds =
        BossBar.bossBar(
            Component.text(runner.world().definition().name()),
            0,
            BossBar.Color.GREEN,
            BossBar.Overlay.PROGRESS);
  }

  Hint hint(Player player, String message, int seconds) {
    var hint = new Hint(nextHint++, runner.context().time().instant().plusSeconds(seconds));
    hints.put(player.getUniqueId(), hint);
    runner
        .context()
        .hud()
        .actionBars()
        .show(player, Source.ARENA_HINT, Component.text(message), Duration.ofSeconds(seconds));
    return hint;
  }

  void context(Player player, String message) {
    runner
        .context()
        .hud()
        .actionBars()
        .show(player, Source.ARENA, Component.text(message), CONTEXT_HOLD);
  }

  void tick() {
    var combat = runner.combat();
    var remaining = combat.remaining();
    rounds.name(
        Component.text(
            (runner.game().debug() ? "DEBUG · " : "")
                + "Round "
                + runner.game().round()
                + " · "
                + phase(remaining)));
    rounds.progress(
        (float)
            (combat.total() == 0
                ? 0
                : Math.clamp(1.0 - (double) remaining / combat.total(), 0, 1)));
    for (var player : runner.online()) {
      var id = player.getUniqueId();
      sidebar.tick(player);
      runner.context().hud().bossBars().show(player, rounds);
      if (runner.downed(id)) {
        var survivor = runner.game().player(id).orElseThrow();
        var left =
            Math.max(
                0,
                java.time.Duration.between(
                        runner.context().time().instant(), survivor.bleedout().orElseThrow())
                    .toSeconds());
        var label =
            downed.computeIfAbsent(
                id,
                _ -> {
                  var display =
                      player
                          .getWorld()
                          .spawn(
                              Places.at(player).add(0, 2.3, 0),
                              org.bukkit.entity.TextDisplay.class);
                  display.setBillboard(org.bukkit.entity.Display.Billboard.CENTER);
                  display.setPersistent(false);
                  runner.tag(display);
                  return display;
                });
        label.text(
            Component.text(
                player.getName()
                    + " · DOWNED "
                    + left
                    + "s\nHold sneak within 3 blocks · keep line of sight"));
        if (!busy(player))
          hint(player, "DOWNED " + left + "s · Teammate: hold sneak within 3 blocks", 1);
      } else {
        removeLabel(id);
      }
    }
  }

  private String phase(int remaining) {
    return switch (runner.game().phase()) {
      case LOBBY -> "Choose a class · click the ready block";
      case COUNTDOWN ->
          "Starting in " + runner.game().secondsLeft(runner.context().time().instant()) + "s";
      case INTERMISSION ->
          "Resupply · " + runner.game().secondsLeft(runner.context().time().instant()) + "s";
      case FIGHTING -> remaining + " enemies left";
    };
  }

  private void removeLabel(UUID id) {
    var label = downed.remove(id);
    if (label != null) label.remove();
  }

  void leave(Player player) {
    sidebar.leave(player);
    var hud = runner.context().hud();
    hud.bossBars().hide(player, rounds);
    hud.actionBars().clear(player.getUniqueId(), Source.ARENA);
    hud.actionBars().clear(player.getUniqueId(), Source.ARENA_HINT);
    hints.remove(player.getUniqueId());
    removeLabel(player.getUniqueId());
  }
}
