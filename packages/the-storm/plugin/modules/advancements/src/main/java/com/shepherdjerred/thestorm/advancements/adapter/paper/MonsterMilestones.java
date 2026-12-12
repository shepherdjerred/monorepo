package com.shepherdjerred.thestorm.advancements.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.mobs.app.FairMobKills;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;

/** Tracks fair levelled-monster kills and restores their milestones on join. */
public final class MonsterMilestones implements Listener {
  private final ModuleContext context;
  private final AdvancementAwarder awarder;
  private final FairMobKills kills;

  public MonsterMilestones(ModuleContext context, AdvancementAwarder awarder, FairMobKills kills) {
    this.context = context;
    this.awarder = awarder;
    this.kills = kills;
    kills.subscribe(this::killed);
    context.plugin().getServer().getPluginManager().registerEvents(this, context.plugin());
  }

  private void killed(FairMobKills.Kill kill) {
    var player = context.plugin().getServer().getPlayer(kill.player());
    if (player == null) return;
    awarder.grant(player, paths(kill.count(), kill.maximumLevel()));
  }

  @EventHandler
  public void onJoin(PlayerJoinEvent event) {
    var player = event.getPlayer();
    var _ =
        kills
            .progress(player.getUniqueId())
            .whenCompleteAsync(
                (progress, failure) -> {
                  if (failure != null) {
                    context.logger().error("Could not load fair mob kills", failure);
                    return;
                  }
                  awarder.catchUp(player, paths(progress.count(), progress.maximumLevel()));
                },
                context.scheduler().mainThread());
  }

  static List<String> paths(int kills, int maximum) {
    var paths = new ArrayList<String>();
    for (var n : new int[] {10, 100}) if (kills >= n) paths.add("a_survival/monsters/kills_" + n);
    for (var n : new int[] {10, 25, 50})
      if (maximum >= n) paths.add("a_survival/monsters/level_" + n);
    return List.copyOf(paths);
  }
}
