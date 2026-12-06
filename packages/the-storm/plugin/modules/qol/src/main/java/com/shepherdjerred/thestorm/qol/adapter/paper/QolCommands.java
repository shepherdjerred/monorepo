package com.shepherdjerred.thestorm.qol.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.context.CommandContext;
import com.shepherdjerred.thestorm.qol.app.GraveRegistry;
import com.shepherdjerred.thestorm.qol.domain.QolCopy;
import com.shepherdjerred.thestorm.qol.domain.grave.GravePolicy;
import com.shepherdjerred.thestorm.qol.domain.grave.GravePolicy.Status;
import com.shepherdjerred.thestorm.qol.domain.text.DurationText;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.List;
import java.util.function.Consumer;
import org.bukkit.entity.Player;

/** {@code /graves}. */
final class QolCommands {

  private final QolRuntime runtime;
  private final GraveRegistry graves;
  private final GravePolicy policy;

  QolCommands(QolRuntime runtime, GraveRegistry graves, GravePolicy policy) {
    this.runtime = runtime;
    this.graves = graves;
    this.policy = policy;
  }

  void register(Commands commands) {
    commands.register(
        Commands.literal("graves")
            .requires(source -> source.getSender().hasPermission(QolPermissions.GRAVES))
            .executes(context -> asPlayer(context, this::listGraves))
            .build(),
        QolCopy.gravesCommandDescription(),
        List.of("grave", "deathchest", "corpse"));
  }

  private void listGraves(Player player) {
    if (!graves.isLoaded()) {
      Say.error(player, Say.GRAVES, QolCopy.gravesErrorLoading());
      return;
    }
    var owned = graves.ownedBy(player.getUniqueId());
    if (owned.isEmpty()) {
      Say.info(player, Say.GRAVES, QolCopy.gravesInfoNone());
      return;
    }
    Say.info(player, Say.GRAVES, QolCopy.gravesInfoListHeader());
    var now = runtime.time().instant();
    var number = 1;
    for (var grave : owned) {
      var state =
          switch (policy.status(grave, now)) {
            case Status.Locked(var remaining) ->
                QolCopy.gravesStatusLockedSelf(DurationText.of(remaining));
            case Status.Open(var remaining) -> QolCopy.gravesStatusOpen(DurationText.of(remaining));
            case Status.Expired() -> QolCopy.gravesStatusExpiredNearby();
          };
      Say.info(
          player, Say.GRAVES, QolCopy.gravesInfoListEntry(number, grave.pos().describe(), state));
      number++;
    }
  }

  private static int asPlayer(CommandContext<CommandSourceStack> context, Consumer<Player> action) {
    if (context.getSource().getSender() instanceof Player player) {
      action.accept(player);
      return Command.SINGLE_SUCCESS;
    }
    Say.error(context.getSource().getSender(), Say.STORM, QolCopy.commandPlayersOnly());
    return 0;
  }
}
