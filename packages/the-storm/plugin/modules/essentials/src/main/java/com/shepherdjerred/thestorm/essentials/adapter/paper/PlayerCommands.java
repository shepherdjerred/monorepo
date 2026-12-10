package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static io.papermc.paper.command.brigadier.Commands.literal;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.essentials.app.AfkTracker;
import com.shepherdjerred.thestorm.essentials.app.store.KitClaimStore;
import com.shepherdjerred.thestorm.essentials.domain.config.KitSettings;
import com.shepherdjerred.thestorm.essentials.domain.kit.KitGuide;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import net.kyori.adventure.inventory.Book;
import org.bukkit.entity.Player;

/**
 * Player reference books, {@code /kit} and AFK; starter supplies are delivered by the join
 * listener, so {@code /kit} only explains them.
 */
final class PlayerCommands {

  private final PaperRuntime runtime;
  private final Reference reference;
  private final AfkTracker afk;

  /**
   * The kits players can claim.
   *
   * @param settings the configured kits
   * @param claims when each player last claimed each kit
   * @param deliveries claims whose items are still owed
   */
  record Kits(KitSettings settings, KitClaimStore claims, KitDeliveries deliveries) {}

  /**
   * What the reference commands show.
   *
   * @param rules the {@code /rules} book
   * @param guide the {@code /guide} welcome book
   * @param kit what {@code /kit} says, from {@link KitGuide}
   */
  record Reference(Book rules, Book guide, List<String> kit) {
    Reference {
      kit = List.copyOf(kit);
    }
  }

  PlayerCommands(PaperRuntime runtime, Reference reference, AfkTracker afk) {
    this.runtime = runtime;
    this.reference = reference;
    this.afk = afk;
  }

  void register(Commands commands) {
    commands.register(
        literal("guide")
            .requires(Cmd.permission(EssentialsPermissions.GUIDE))
            .executes(context ->
                Cmd.asPlayer(
                    context,
                    player -> {
                      player.openBook(reference.guide());
                      runtime
                          .analytics()
                          .interaction(player.getUniqueId(), ProductAnalytics.Action.GUIDE_OPENED);
                    }))
            .build(),
        "Read the first-session guide",
        List.of("tutorial", "gettingstarted"));
    commands.register(
        literal("rules")
            .requires(Cmd.permission(EssentialsPermissions.RULES))
            .executes(
                context -> Cmd.asPlayer(context, player -> player.openBook(reference.rules())))
            .build(),
        "Read the server rules",
        List.of("rule"));
    commands.register(
        literal("kit")
            .requires(Cmd.permission(EssentialsPermissions.KIT))
            .executes(context -> {
              var sender = context.getSource().getSender();
              reference.kit().forEach(line -> Say.info(sender, Say.KITS, line));
              return Cmd.OK;
            })
            .build(),
        "Learn about the starter kit and minigame kits",
        List.of("kits"));
    commands.register(
        literal("afk")
            .requires(Cmd.permission(EssentialsPermissions.AFK))
            .executes(context -> Cmd.asPlayer(context, this::toggleAfk))
            .build(),
        "Mark yourself away, or back",
        List.of("away"));
  }

  /** Announces that {@code player} is now away or back. */
  void announceAfk(Player player, boolean away) {
    var message = player.getName() + (away ? " is now AFK." : " is no longer AFK.");
    runtime.server().getOnlinePlayers().forEach(online -> Say.info(online, Say.AFK, message));
  }

  private void toggleAfk(Player player) {
    announceAfk(player, afk.toggle(player.getUniqueId()));
  }
}
