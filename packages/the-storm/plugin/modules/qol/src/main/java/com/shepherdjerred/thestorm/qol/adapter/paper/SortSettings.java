package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.qol.app.SortBook;
import com.shepherdjerred.thestorm.qol.app.store.SortStore;
import com.shepherdjerred.thestorm.qol.domain.QolCopy;
import java.util.List;
import java.util.concurrent.Executor;

/**
 * Binds the nine sort switches to the shared settings registry. Changes go to the same {@link
 * SortBook} and {@link SortStore} as {@code /sort} and its switch screen.
 */
final class SortSettings {

  /** Setting keys in {@link SortSwitches#enabled(int)} order. */
  private static final List<String> KEYS =
      List.of(
          "qol.sort.containers",
          "qol.sort.inventory",
          "qol.sort.middle_click",
          "qol.sort.shift_click",
          "qol.sort.double_click",
          "qol.sort.shift_right_click",
          "qol.sort.dump",
          "qol.sort.take",
          "qol.sort.left_click_block");

  private SortSettings() {}

  static void bind(SettingsRegistry registry, SortBook book, SortStore store, Executor mainThread) {
    for (var slot = 0; slot < KEYS.size(); slot++) {
      var index = slot;
      var key = KEYS.get(index);
      registry.requireDefault(key, SettingValue.of(book.defaults().enabled(index)));
      registry.bind(
          key,
          SettingBinding.of(
              player ->
                  book.isLoaded()
                      ? SettingBinding.available(
                          SettingValue.of(book.stored(player).enabled(index)))
                      : SettingBinding.unavailable(QolCopy.settingsSortingLoading()),
              (player, value) -> {
                if (!book.isLoaded()) {
                  return SettingBinding.refused(QolCopy.settingsSortingLoading());
                }
                var current = book.get(player);
                var next =
                    current.enabled(index) == SettingBinding.on(value)
                        ? current
                        : current.toggle(index);
                book.put(player, next);
                return store
                    .save(player, next)
                    .thenApplyAsync(
                        saved -> {
                          book.committed(player, next);
                          return Result.ok(SettingValue.of(next.enabled(index)));
                        },
                        mainThread);
              }));
    }
  }
}
