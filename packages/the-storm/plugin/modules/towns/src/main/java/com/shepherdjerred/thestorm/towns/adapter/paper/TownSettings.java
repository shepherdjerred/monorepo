package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.towns.app.Change;
import com.shepherdjerred.thestorm.towns.app.LockService;
import com.shepherdjerred.thestorm.towns.app.PvpService;
import com.shepherdjerred.thestorm.towns.domain.Explanations;
import com.shepherdjerred.thestorm.towns.domain.lock.LockModes;
import com.shepherdjerred.thestorm.towns.domain.pvp.PvpProblem;
import com.shepherdjerred.thestorm.towns.domain.pvp.PvpRules;
import com.shepherdjerred.thestorm.towns.domain.pvp.PvpSetting;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/**
 * Binds the personal PvP switch and the sticky lock modes to the shared settings registry, through
 * the same {@link PvpService} and {@link LockService} as {@code /pvp} and {@code /lock}. Persist
 * stays a command: it copies the lock the player is looking at.
 */
public final class TownSettings {

  private static final Map<String, LockModes.Mode> MODES =
      Map.of(
          "towns.lock.drop_transfer", LockModes.Mode.DROP_TRANSFER,
          "towns.lock.quiet", LockModes.Mode.QUIET);

  private TownSettings() {}

  public static void bind(SettingsRegistry registry, PvpService pvp, LockService locks) {
    registry.requireDefault("towns.pvp", SettingValue.of(PvpRules.isOn(Optional.empty())));
    registry.bind(
        "towns.pvp",
        SettingBinding.of(
            player -> SettingBinding.available(SettingValue.of(pvp.pvpOn(player))),
            (player, value) -> pvp(pvp, player, SettingBinding.on(value))));
    registry.requireDefault("towns.lock.nolock", SettingValue.of(!LockModes.NONE.autoLock()));
    registry.bind(
        "towns.lock.nolock",
        SettingBinding.of(
            player ->
                SettingBinding.available(SettingValue.of(!locks.modes().get(player).autoLock())),
            (player, value) -> {
              var next =
                  locks.setMode(
                      player,
                      LockModes.Mode.AUTO_LOCK,
                      !SettingBinding.on(value),
                      Optional.empty());
              return SettingBinding.saved(SettingValue.of(!next.autoLock()));
            }));
    MODES.forEach((key, mode) -> {
      registry.requireDefault(key, SettingValue.of(LockModes.NONE.on(mode)));
      registry.bind(
          key,
          SettingBinding.of(
              player ->
                  SettingBinding.available(SettingValue.of(locks.modes().get(player).on(mode))),
              (player, value) -> {
                var on = SettingBinding.on(value);
                var current = locks.modes().get(player);
                var next =
                    current.on(mode) == on
                        ? current
                        : locks.toggleMode(player, mode, Optional.empty());
                return SettingBinding.saved(SettingValue.of(next.on(mode)));
              }));
    });
  }

  private static CompletableFuture<Result<SettingValue, String>> pvp(
      PvpService pvp, UUID player, boolean on) {
    return switch (pvp.set(player, on)) {
      case Result.Ok<Change<PvpSetting>, PvpProblem>(var change) ->
          change.saved().thenApply(saved -> Result.ok(SettingValue.of(on)));
      case Result.Err<Change<PvpSetting>, PvpProblem>(PvpProblem.AlreadySet already) ->
          SettingBinding.saved(SettingValue.of(already.on()));
      case Result.Err<Change<PvpSetting>, PvpProblem>(var problem) ->
          SettingBinding.refused(Explanations.explain(problem, pvp.now()));
    };
  }
}
