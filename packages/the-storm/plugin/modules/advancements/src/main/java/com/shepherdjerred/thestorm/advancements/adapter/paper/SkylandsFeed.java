package com.shepherdjerred.thestorm.advancements.adapter.paper;

import com.shepherdjerred.thestorm.advancements.adapter.db.JourneyStore;
import com.shepherdjerred.thestorm.advancements.domain.SkylandsMilestones;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.Humans;
import com.shepherdjerred.thestorm.skylands.app.SkylandsProgress;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerJoinEvent;

/** Skylands milestones. Nothing is granted or counted before the world opens to everyone. */
public final class SkylandsFeed implements Listener, SkylandsProgress.Listener {
  private static final String WORLD = "skylands";
  private static final List<String> VISIT = List.of("a_survival/worlds/skylands");
  private static final List<String> ENTRY = List.of(SkylandsMilestones.ENTRY);

  private final ModuleContext context;
  private final AdvancementAwarder awarder;
  private final JourneyStore journeys;
  private final SkylandsProgress progress;

  public SkylandsFeed(
      ModuleContext context,
      AdvancementAwarder awarder,
      JourneyStore journeys,
      SkylandsProgress progress) {
    this.context = context;
    this.awarder = awarder;
    this.journeys = journeys;
    this.progress = progress;
    progress.subscribe(this);
    context.plugin().getServer().getPluginManager().registerEvents(this, context.plugin());
  }

  @Override
  public void opened() {
    context
        .scheduler()
        .mainThread()
        .execute(() -> context.plugin().getServer().getOnlinePlayers().forEach(this::catchUp));
  }

  @Override
  public void defeated(UUID player) {
    context
        .scheduler()
        .mainThread()
        .execute(() -> {
          var online = context.plugin().getServer().getPlayer(player);
          if (online != null && progress.hasEarnedEntry(player)) awarder.grant(online, ENTRY);
        });
  }

  @Override
  public void reached(UUID player, String id) {
    grantPlaces(player, journeys.recordFact(player, SkylandsMilestones.fact(id)), true);
  }

  @EventHandler
  void onJoin(PlayerJoinEvent event) {
    if (progress.isOpen()) catchUp(event.getPlayer());
  }

  @EventHandler
  void onWorldChange(PlayerChangedWorldEvent event) {
    if (progress.isOpen()) visit(event.getPlayer());
  }

  private void catchUp(Player player) {
    if (!Humans.isHuman(player)) return;
    if (progress.hasEarnedEntry(player.getUniqueId())) awarder.catchUp(player, ENTRY);
    visit(player);
    grantPlaces(player.getUniqueId(), journeys.facts(player.getUniqueId()), false);
  }

  private void visit(Player player) {
    if (player.getWorld().getName().equals(WORLD)) awarder.grant(player, VISIT);
  }

  private void grantPlaces(
      UUID player, CompletableFuture<Set<String>> reading, boolean justReached) {
    var _ =
        reading.whenCompleteAsync(
            (facts, failure) -> {
              if (failure != null) {
                context.logger().error("Could not count Skylands places for {}", player, failure);
                return;
              }
              var online = context.plugin().getServer().getPlayer(player);
              if (online == null) return;
              var earned = SkylandsMilestones.earned(facts);
              if (justReached) awarder.grant(online, earned);
              else awarder.catchUp(online, earned);
            },
            context.scheduler().mainThread());
  }
}
