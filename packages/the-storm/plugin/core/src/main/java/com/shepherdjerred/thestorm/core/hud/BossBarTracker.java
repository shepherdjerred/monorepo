package com.shepherdjerred.thestorm.core.hud;

import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Predicate;
import net.kyori.adventure.bossbar.BossBar;
import org.bukkit.entity.Player;

/** Tracks requested boss bars even when a player hides them. Main thread only. */
public final class BossBarTracker {
  private static final class View {
    private final Player player;
    private final Set<BossBar> bars = new LinkedHashSet<>();
    private boolean showing;

    private View(Player player, boolean showing) {
      this.player = player;
      this.showing = showing;
    }
  }

  private final Predicate<UUID> visible;
  private final Map<UUID, View> viewers = new HashMap<>();

  public BossBarTracker(Predicate<UUID> visible) {
    this.visible = visible;
  }

  public void show(Player player, BossBar bar) {
    var id = player.getUniqueId();
    var view = viewers.computeIfAbsent(id, ignored -> new View(player, visible.test(id)));
    if (view.bars.add(bar) && view.showing) player.showBossBar(bar);
  }

  public void hide(Player player, BossBar bar) {
    var id = player.getUniqueId();
    var view = viewers.get(id);
    if (view != null && view.bars.remove(bar)) {
      if (view.showing) player.hideBossBar(bar);
      if (view.bars.isEmpty()) viewers.remove(id);
    }
  }

  void refresh(UUID player) {
    var view = viewers.get(player);
    if (view == null) return;
    var show = visible.test(player);
    if (show == view.showing) return;
    view.showing = show;
    view.bars.forEach(show ? view.player::showBossBar : view.player::hideBossBar);
  }

  void forget(UUID player) {
    var view = viewers.remove(player);
    if (view != null) remove(view);
  }

  void close() {
    viewers.values().forEach(BossBarTracker::remove);
    viewers.clear();
  }

  private static void remove(View view) {
    if (view.showing) view.bars.forEach(view.player::hideBossBar);
  }
}
