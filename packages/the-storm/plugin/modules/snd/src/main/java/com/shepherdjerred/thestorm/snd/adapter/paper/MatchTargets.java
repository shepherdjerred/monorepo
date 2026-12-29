package com.shepherdjerred.thestorm.snd.adapter.paper;

import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.players.PlayerHandles;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.snd.domain.kit.KitBook;
import com.shepherdjerred.thestorm.snd.domain.match.Combatant;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/** Account, nickname and Citizens fighter targets, restricted to the viewer's match. */
record MatchTargets(MatchRunner runner) {

  Optional<Combatant> namedMember(CommandSender sender, String name) {
    return runner.match().members().stream()
        .filter(member -> member.name().equalsIgnoreCase(name))
        .findFirst()
        .or(() ->
            PlayerHandles.online(sender.getServer(), name)
                .flatMap(player -> runner.memberOf(player.getUniqueId())))
        .filter(member -> visibleMember(sender, member));
  }

  private boolean visibleMember(CommandSender sender, Combatant member) {
    return runner
        .entity(member.id())
        .map(player -> PlayerVisibility.visibleTo(sender, player))
        .orElse(true);
  }

  /** The living fighters {@code viewer} may jump to: every one but enemy stealth kits. */
  static List<Player> visibleFighters(MatchRunner runner, Player viewer) {
    var own = runner.memberOf(viewer.getUniqueId()).flatMap(m -> m.team());
    var anyone = viewer.hasPermission(SndPermissions.SPECTATE_ANYONE);
    var out = new ArrayList<Player>();
    for (var member : runner.match().members()) {
      if (!member.alive()) {
        continue;
      }
      var hidden =
          member.kit().filter(KitBook.HIDDEN_FROM_SPECTATORS::contains).isPresent()
              && !own.equals(member.team())
              && !anyone;
      if (!hidden) {
        runner
            .entity(member.id())
            .filter(player -> PlayerVisibility.visibleTo(viewer, player))
            .ifPresent(out::add);
      }
    }
    return out;
  }

  CompletableFuture<Suggestions> suggestMembers(
      CommandContext<CommandSourceStack> ctx, SuggestionsBuilder builder) {
    var viewer = ctx.getSource().getSender();
    for (var member : runner.match().members()) {
      if (!visibleMember(viewer, member)) continue;
      var names = runner.entity(member.id()).map(PlayerHandles::names).orElseGet(List::of);
      suggestName(builder, member.name());
      for (var name : names) suggestName(builder, name);
    }
    return builder.buildFuture();
  }

  CompletableFuture<Suggestions> suggestFighters(
      CommandContext<CommandSourceStack> ctx, SuggestionsBuilder builder) {
    if (ctx.getSource().getSender() instanceof Player viewer) {
      for (var fighter : visibleFighters(runner, viewer)) {
        for (var name : PlayerHandles.names(fighter)) suggestName(builder, name);
      }
    }
    return builder.buildFuture();
  }

  private static void suggestName(SuggestionsBuilder builder, String name) {
    if (name.toLowerCase(Locale.ROOT).startsWith(builder.getRemainingLowerCase())) {
      builder.suggest(name);
    }
  }
}
