package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.shepherdjerred.thestorm.arena.app.store.SurvivalProgress;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingState;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import java.util.concurrent.Executor;

/**
 * Binds {@code arena.survival_tips} to the stored tutorial preference {@code /survival tips}
 * changes, and applies a change at once to a player already in a survival run.
 */
final class SurvivalTipSettings {

  private SurvivalTipSettings() {}

  static void bind(
      SettingsRegistry registry, SurvivalProgress progress, Arenas arenas, Executor mainThread) {
    registry.bindOffline(
        "arena.survival_tips",
        SettingBinding.of(
            player ->
                progress
                    .tips(player)
                    .thenApply(tips -> new SettingState.Available(SettingValue.of(tips.enabled()))),
            (player, value) -> {
              var on = SettingBinding.on(value);
              return progress
                  .tipsEnabled(player, on)
                  .thenApplyAsync(
                      saved -> {
                        arenas
                            .of(player)
                            .filter(SurvivalRunner.class::isInstance)
                            .map(SurvivalRunner.class::cast)
                            .ifPresent(runner -> runner.tips().applyEnabled(player, on));
                        return Result.ok(SettingValue.of(on));
                      },
                      mainThread);
            }));
  }
}
