package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.shepherdjerred.thestorm.snd.adapter.content.SndConfig;
import com.shepherdjerred.thestorm.snd.domain.SndCopy;
import com.shepherdjerred.thestorm.snd.domain.match.Combatant;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.UUID;
import org.bukkit.entity.Player;

/** Validates the current host's settings interactions against the live lobby session. */
final class LobbySettings {
  private final MatchRunner runner;
  private final PaperContext context;
  private final SndConfig config;

  LobbySettings(MatchRunner runner, PaperContext context, SndConfig config) {
    this.runner = runner;
    this.context = context;
    this.config = config;
  }

  void hostChanged(Optional<UUID> previous) {
    var host = runner.session().host();
    if (previous.equals(host)) return;
    host.flatMap(runner::memberOf)
        .ifPresent(member ->
            runner
                .humanEntities()
                .forEach(player -> Texts.info(player, SndCopy.lobbyHostChanged(member.name()))));
  }

  void open(Player player) {
    var session = runner.session();
    if (!runner.features().hostSettings() || runner.memberOf(player.getUniqueId()).isEmpty()) {
      return;
    }
    var host =
        session
            .host()
            .flatMap(runner::memberOf)
            .map(Combatant::name)
            .orElseGet(SndCopy::lobbyHudWaitingForPlayers);
    SettingsMenu.open(
        context.server(),
        player,
        new SettingsMenu.View(
            session.selected(),
            host,
            session.hosts(player.getUniqueId()),
            session.locked(),
            runner.features().botCheats()));
  }

  /** Opens the bot cheats submenu, which exists only while bot cheats are on. */
  void openCheats(Player player) {
    var session = runner.session();
    if (!cheatsOffered() || runner.memberOf(player.getUniqueId()).isEmpty()) {
      return;
    }
    CheatsMenu.open(
        context.server(),
        player,
        new CheatsMenu.View(
            session.selected().cheats(), session.hosts(player.getUniqueId()), session.locked()));
  }

  /** A click in the bot cheats submenu: a toggle flips one cheat, Back returns to the settings. */
  void cheatAction(Player player, int slot) {
    var session = runner.session();
    if (!cheatsOffered() || !player.isOnline() || runner.memberOf(player.getUniqueId()).isEmpty()) {
      return;
    }
    if (slot == CheatsMenu.BACK) {
      open(player);
      return;
    }
    var cheat = CheatsMenu.cheatAt(slot);
    if (cheat.isEmpty()) {
      return;
    }
    if (!session.hosts(player.getUniqueId())) {
      Texts.info(player, "Only the host can change settings.");
      openCheats(player);
      return;
    }
    var options = session.selected();
    var cheats = options.cheats();
    var toggled = cheat.orElseThrow();
    if (session.select(
        player.getUniqueId(), options.withCheats(cheats.with(toggled, !cheats.on(toggled))))) {
      saved(player);
    }
    openCheats(player);
  }

  private boolean cheatsOffered() {
    return runner.features().hostSettings() && runner.features().botCheats();
  }

  private void saved(Player player) {
    Texts.info(
        player,
        runner.session().locked()
            ? SndCopy.lobbySettingsSavedNext()
            : SndCopy.lobbySettingsSavedThis());
  }

  void change(Player player, int slot, int step) {
    var session = runner.session();
    if (!runner.features().hostSettings()
        || !player.isOnline()
        || runner.memberOf(player.getUniqueId()).isEmpty()) {
      return;
    }
    // Anyone may look at the cheats; only the host toggles them.
    if (slot == SettingsMenu.CHEATS && cheatsOffered()) {
      openCheats(player);
      return;
    }
    if (!session.hosts(player.getUniqueId())) {
      Texts.info(player, SndCopy.lobbySettingsHostOnly());
      open(player);
      return;
    }
    var options = session.selected();
    var next =
        switch (slot) {
          case SettingsMenu.AUTO -> options.withCount(OptionalInt.empty());
          case SettingsMenu.OFF -> options.withCount(OptionalInt.of(0));
          case SettingsMenu.LESS, SettingsMenu.MORE -> {
            var base =
                options
                    .count()
                    .orElseGet(() ->
                        runner
                            .match()
                            .map()
                            .map(map ->
                                Math.max(0, runner.lobbySizes().target(map) - runner.humans()))
                            .orElseGet(() ->
                                Math.max(0, config.match().targetCombatants() - runner.humans())));
            var count =
                Math.clamp(
                    base + (slot == SettingsMenu.MORE ? step : -step),
                    0,
                    Math.max(0, config.match().maxCombatants() - runner.humans()));
            yield options.withCount(OptionalInt.of(count));
          }
          case SettingsMenu.DIFFICULTY -> options.withDifficulty(options.difficulty().next());
          default -> options;
        };
    if (!next.equals(options) && session.select(player.getUniqueId(), next)) {
      saved(player);
    }
    open(player);
  }
}
