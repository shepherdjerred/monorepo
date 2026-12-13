package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.core.livemap.LiveMapVisibility;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.settings.SettingBinding;
import com.shepherdjerred.thestorm.core.settings.SettingsRegistry;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import com.shepherdjerred.thestorm.stats.adapter.db.JooqStatsStore;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** The shared player visibility preference for BlueMap and the Stats presence publisher. */
public final class LiveMapPrivacy implements Cancellable {
  private static final String KEY = "stats.hide_on_livemap";
  private static final String LOADING = "LiveMap privacy preferences are still loading.";

  private final ModuleContext context;
  private final JooqStatsStore store;
  private final Set<UUID> hidden = new HashSet<>();
  private final Set<UUID> resetWhileLoading = new HashSet<>();
  private final Cancellable visibility;
  private Runnable publish = () -> {};
  private boolean ready;
  private boolean stopped;

  public LiveMapPrivacy(ModuleContext context, JooqStatsStore store) {
    this.context = context;
    this.store = store;
    visibility = LiveMapVisibility.observe(context, this::visible);
    context
        .services()
        .require(SettingsRegistry.class)
        .bind(
            KEY,
            SettingBinding.of(
                player ->
                    ready
                        ? SettingBinding.available(SettingValue.of(!visible(player)))
                        : SettingBinding.unavailable(LOADING),
                (player, value) ->
                    ready
                        ? set(player, SettingBinding.on(value))
                            .thenApply(hide -> Result.ok(SettingValue.of(hide)))
                        : SettingBinding.refused(LOADING)));
    var _ =
        store
            .hiddenOnLiveMap()
            .whenCompleteAsync(
                (loaded, failure) -> {
                  if (stopped) return;
                  if (failure != null) {
                    context
                        .logger()
                        .error(
                            "LiveMap presence stays hidden because privacy preferences could not load",
                            failure);
                    return;
                  }
                  hidden.addAll(loaded);
                  hidden.removeAll(resetWhileLoading);
                  resetWhileLoading.clear();
                  ready = true;
                  context
                      .plugin()
                      .getServer()
                      .getOnlinePlayers()
                      .forEach(player ->
                          LiveMapVisibility.set(
                              context, player.getUniqueId(), visible(player.getUniqueId())));
                  publish.run();
                },
                context.scheduler().mainThread());
  }

  public boolean visible(UUID player) {
    return ready && !hidden.contains(player);
  }

  public void onChange(Runnable listener) {
    publish = listener;
  }

  public CompletableFuture<Boolean> set(UUID player, boolean hide) {
    return store
        .hideOnLiveMap(player, hide)
        .thenApplyAsync(
            saved -> {
              refresh(player, saved);
              return saved;
            },
            context.scheduler().mainThread());
  }

  /** Updates the live map after the player's stored settings have been reset. */
  public void reset(UUID player) {
    if (!ready && !stopped) resetWhileLoading.add(player);
    refresh(player, false);
  }

  private void refresh(UUID player, boolean hide) {
    if (stopped) return;
    if (hide) hidden.add(player);
    else hidden.remove(player);
    LiveMapVisibility.set(context, player, visible(player));
    publish.run();
  }

  @Override
  public void cancel() {
    stopped = true;
    visibility.cancel();
  }
}
