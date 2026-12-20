package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillFx;
import com.shepherdjerred.thestorm.skills.adapter.paper.ui.SkillSay;
import com.shepherdjerred.thestorm.skills.app.MilestoneClaimStore;
import com.shepherdjerred.thestorm.skills.app.SkillLevelUp;
import com.shepherdjerred.thestorm.skills.domain.MilestoneCatalog;
import com.shepherdjerred.thestorm.skills.domain.SkillsCopy;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import net.kyori.adventure.title.Title;
import org.bukkit.Color;
import org.bukkit.FireworkEffect;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Firework;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.persistence.PersistentDataType;

/**
 * Listens for skill level-ups, records newly crossed milestones idempotently in {@link
 * MilestoneClaimStore}, and triggers tiered personal, server, and Grandmaster celebrations.
 */
public final class Celebrations implements Listener {

  private static final Title.Times TITLE_TIMES =
      Title.Times.times(Duration.ofMillis(300), Duration.ofSeconds(3), Duration.ofMillis(700));

  private final SkillRuntime runtime;
  private final SkillFx fx;
  private final NamespacedKey fireworkKey;

  public Celebrations(SkillRuntime runtime, SkillFx fx) {
    this.runtime = runtime;
    this.fx = fx;
    this.fireworkKey = new NamespacedKey(runtime.context().plugin(), "skill_celebration_firework");
  }

  /** Handles one forward skill level-up on the main thread. */
  public void accept(SkillLevelUp levelUp) {
    var crossed = new ArrayList<MilestoneCatalog.MilestoneReward>();
    crossed.addAll(MilestoneCatalog.crossedSkill(levelUp.skill(), levelUp.from(), levelUp.to()));
    int newPower = runtime.progress(levelUp.player()).powerLevel();
    int delta = levelUp.to() - levelUp.from();
    int oldPower = Math.max(0, newPower - delta);
    crossed.addAll(MilestoneCatalog.crossedPower(oldPower, newPower));
    if (crossed.isEmpty()) {
      return;
    }
    var storeOpt = runtime.context().services().find(MilestoneClaimStore.class);
    if (storeOpt.isEmpty()) {
      celebrateWithoutStore(levelUp, crossed);
      return;
    }
    var store = storeOpt.orElseThrow();
    for (var reward : crossed) {
      var _ =
          store
              .award(levelUp.player(), reward.key())
              .whenCompleteAsync(
                  (newlyAwarded, failure) -> {
                    if (failure != null) {
                      runtime
                          .context()
                          .logger()
                          .error("Could not award milestone {}", reward.key(), failure);
                      return;
                    }
                    if (!Boolean.TRUE.equals(newlyAwarded)) {
                      return;
                    }
                    var player = runtime.context().plugin().getServer().getPlayer(levelUp.player());
                    if (player != null && player.isOnline()) {
                      triggerCelebration(player, reward);
                    }
                  },
                  runtime.context().scheduler().mainThread());
    }
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void onFireworkDamage(EntityDamageByEntityEvent event) {
    if (event.getDamager() instanceof Firework firework
        && firework.getPersistentDataContainer().has(fireworkKey, PersistentDataType.BYTE)) {
      event.setCancelled(true);
    }
  }

  public NamespacedKey fireworkKey() {
    return fireworkKey;
  }

  private void celebrateWithoutStore(
      SkillLevelUp levelUp, List<MilestoneCatalog.MilestoneReward> crossed) {
    var player = runtime.context().plugin().getServer().getPlayer(levelUp.player());
    if (player == null || !player.isOnline()) {
      return;
    }
    for (var reward : crossed) {
      triggerCelebration(player, reward);
    }
  }

  private void triggerCelebration(Player player, MilestoneCatalog.MilestoneReward reward) {
    switch (reward.tier()) {
      case PERSONAL -> celebratePersonal(player, reward);
      case SERVER -> celebrateServer(player, reward);
      case GRANDMASTER -> celebrateGrandmaster(player, reward);
    }
  }

  private void celebratePersonal(Player player, MilestoneCatalog.MilestoneReward reward) {
    player.showTitle(
        Title.title(
            Component.text(reward.title(), NamedTextColor.GOLD),
            Component.text(SkillsCopy.celebrationPersonalSubtitle(), NamedTextColor.GRAY),
            TITLE_TIMES));
    fx.onMilestonePersonal(player);
    player.sendMessage(
        SkillSay.success(
            Component.text(SkillsCopy.celebrationPersonalChatPrefix(), NamedTextColor.GREEN)
                .append(Component.text(reward.title(), NamedTextColor.GOLD))
                .append(Component.text("  "))
                .append(SkillSay.claimGiftButton())));
  }

  private void celebrateServer(Player player, MilestoneCatalog.MilestoneReward reward) {
    celebratePersonal(player, reward);
    fx.onMilestoneServer(player);
    spawnCelebrationFirework(player, Color.AQUA, Color.YELLOW);
    var hover =
        Component.text(reward.title(), NamedTextColor.GOLD)
            .append(Component.newline())
            .append(
                Component.text(
                    SkillsCopy.celebrationServerHoverReward(
                        reward.crystals(), reward.items().size()),
                    NamedTextColor.GRAY));
    var broadcast =
        SkillSay.info(
            Component.text(player.getName(), NamedTextColor.WHITE)
                .append(
                    Component.text(
                        SkillsCopy.celebrationServerBroadcastVerb(), NamedTextColor.GRAY))
                .append(
                    Component.text(reward.title(), NamedTextColor.GOLD)
                        .hoverEvent(HoverEvent.showText(hover)))
                .append(Component.text("!", NamedTextColor.GRAY)));
    runtime.context().plugin().getServer().broadcast(broadcast);
  }

  private void celebrateGrandmaster(Player player, MilestoneCatalog.MilestoneReward reward) {
    player.showTitle(
        Title.title(
            Component.text(reward.title(), NamedTextColor.GOLD)
                .decoration(TextDecoration.BOLD, true),
            Component.text(SkillsCopy.celebrationGrandmasterSubtitle(), NamedTextColor.YELLOW),
            TITLE_TIMES));
    player.sendMessage(
        SkillSay.success(
            Component.text(SkillsCopy.celebrationGrandmasterChatPrefix(), NamedTextColor.GOLD)
                .append(Component.text(reward.title(), NamedTextColor.YELLOW))
                .append(Component.text("  "))
                .append(SkillSay.claimGiftButton())));
    var server = runtime.context().plugin().getServer();
    var banner =
        SkillSay.info(
            Component.text(SkillsCopy.celebrationGrandmasterBannerPrefix(), NamedTextColor.GOLD)
                .append(
                    Component.text(player.getName(), NamedTextColor.YELLOW)
                        .decoration(TextDecoration.BOLD, true))
                .append(
                    Component.text(
                        SkillsCopy.celebrationGrandmasterBannerVerb(), NamedTextColor.GOLD))
                .append(
                    Component.text(reward.title(), NamedTextColor.YELLOW)
                        .decoration(TextDecoration.BOLD, true))
                .append(
                    Component.text(
                        SkillsCopy.celebrationGrandmasterBannerSuffix(), NamedTextColor.GOLD)));
    server.broadcast(banner);
    for (var online : server.getOnlinePlayers()) {
      fx.onMilestoneGrandmaster(online);
    }
    spawnCelebrationFirework(player, Color.YELLOW, Color.ORANGE);
    var scheduler = runtime.context().scheduler();
    scheduler.runOnMainThreadLater(
        Duration.ofMillis(400),
        () -> {
          if (player.isOnline()) {
            spawnCelebrationFirework(player, Color.AQUA, Color.WHITE);
          }
        });
    scheduler.runOnMainThreadLater(
        Duration.ofMillis(800),
        () -> {
          if (player.isOnline()) {
            spawnCelebrationFirework(player, Color.YELLOW, Color.FUCHSIA);
          }
        });
  }

  private void spawnCelebrationFirework(Player player, Color primary, Color fade) {
    var base = player.getLocation();
    if (base == null) {
      return;
    }
    var world = player.getWorld();
    var loc = base.add(0.0, 1.0, 0.0);
    world.spawn(
        loc,
        Firework.class,
        firework -> {
          firework.getPersistentDataContainer().set(fireworkKey, PersistentDataType.BYTE, (byte) 1);
          var meta = firework.getFireworkMeta();
          meta.setPower(1);
          meta.addEffect(
              FireworkEffect.builder()
                  .with(FireworkEffect.Type.STAR)
                  .withColor(primary)
                  .withFade(fade)
                  .flicker(true)
                  .trail(true)
                  .build());
          firework.setFireworkMeta(meta);
        });
  }
}
