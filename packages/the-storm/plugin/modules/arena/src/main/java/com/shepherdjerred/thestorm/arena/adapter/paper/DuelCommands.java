package com.shepherdjerred.thestorm.arena.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.shepherdjerred.thestorm.arena.domain.ArenaCopy;
import com.shepherdjerred.thestorm.arena.domain.duel.Duel;
import com.shepherdjerred.thestorm.arena.domain.duel.DuelRules;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.Locale;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/** Literal choices provide Brigadier completions for the same courts and settings as the menu. */
final class DuelCommands {
  private DuelCommands() {}

  static void register(CommandRegistrar commands, DuelLobby lobby) {
    var root =
        Commands.literal("duel")
            .requires(source -> source.getSender().hasPermission(ArenaPermissions.PLAY))
            .executes(player(lobby::menu))
            .then(host(lobby))
            .then(settings(lobby))
            .then(join(lobby))
            .then(invite(lobby))
            .then(Commands.literal("ready").executes(player(p -> lobby.ready(p, true))))
            .then(Commands.literal("unready").executes(player(p -> lobby.ready(p, false))))
            .then(Commands.literal("leave").executes(player(lobby::leave)));
    for (var action : java.util.List.of("stats", "history", "top", "compare")) {
      var choice = Commands.literal(action);
      if (!action.equals("compare"))
        choice.executes(player(p -> lobby.records(p, action, p.getName())));
      if (action.equals("stats") || action.equals("compare"))
        choice.then(
            Commands.argument("player", StringArgumentType.word())
                .executes(ctx ->
                    player(p ->
                            lobby.records(p, action, StringArgumentType.getString(ctx, "player")))
                        .run(ctx)));
      root.then(choice);
    }
    var status = Commands.literal("status").executes(player(p -> lobby.status(p, lobby.home(p))));
    var spectate =
        Commands.literal("spectate")
            .requires(source -> source.getSender().hasPermission(ArenaPermissions.SPECTATE))
            .executes(player(lobby.spectators()::choose))
            .then(
                Commands.argument("target", StringArgumentType.greedyString())
                    .suggests((ctx, builder) -> {
                      if (ctx.getSource().getSender() instanceof Player viewer) {
                        lobby
                            .spectators()
                            .targets(viewer)
                            .filter(name ->
                                name.toLowerCase(Locale.ROOT)
                                    .startsWith(builder.getRemainingLowerCase()))
                            .forEach(builder::suggest);
                      }
                      return builder.buildFuture();
                    })
                    .executes(ctx ->
                        player(viewer ->
                                lobby
                                    .spectators()
                                    .spectate(viewer, StringArgumentType.getString(ctx, "target")))
                            .run(ctx)));
    for (var site : DuelCourt.sites()) {
      root.then(Commands.literal(site.id()).executes(player(p -> lobby.menu(p, site.id()))));
      status.then(Commands.literal(site.id()).executes(player(p -> lobby.status(p, site.id()))));
    }
    commands.register(root.then(status).then(spectate).build());
  }

  private static LiteralArgumentBuilder<CommandSourceStack> join(DuelLobby lobby) {
    var join = Commands.literal("join");
    for (var team : Duel.Team.values()) {
      var side =
          Commands.literal(team.name().toLowerCase(Locale.ROOT))
              .executes(player(p -> lobby.join(p, team, lobby.home(p))));
      for (var site : DuelCourt.sites()) {
        side.then(
            Commands.literal(site.id()).executes(player(p -> lobby.join(p, team, site.id()))));
      }
      join.then(side);
    }
    return join;
  }

  private static LiteralArgumentBuilder<CommandSourceStack> host(DuelLobby lobby) {
    var host = Commands.literal("host");
    for (var size : Duel.Size.values()) {
      var option = Commands.literal(sizeName(size));
      // Custom kits require the host's reviewed inventory, never an empty default.
      for (var gear : java.util.List.of(Duel.Gear.FAIR, Duel.Gear.BYO)) {
        var rules = DuelRules.defaults(size, gear);
        var loadout = courts(lobby, gear.name().toLowerCase(Locale.ROOT), rules);
        for (var visibility : DuelMenuSetting.VISIBILITY.choices()) {
          loadout.then(courts(lobby, visibility, rules.with("visibility", visibility)));
        }
        option.then(loadout);
      }
      host.then(option);
    }
    return host;
  }

  private static LiteralArgumentBuilder<CommandSourceStack> courts(
      DuelLobby lobby, String option, DuelRules rules) {
    var choice =
        Commands.literal(option)
            .executes(player(p -> lobby.host(p, rules, DuelLobby.DEFAULT)))
            .then(
                Commands.literal(DuelLobby.RANDOM)
                    .executes(player(p -> lobby.host(p, rules, DuelLobby.RANDOM))));
    for (var site : DuelCourt.sites()) {
      choice.then(
          Commands.literal(site.id()).executes(player(p -> lobby.host(p, rules, site.id()))));
    }
    return choice;
  }

  private static LiteralArgumentBuilder<CommandSourceStack> settings(DuelLobby lobby) {
    var set = Commands.literal("set");
    for (var setting : DuelMenuSetting.values()) {
      var key = Commands.literal(setting.key());
      for (var value : setting.choices()) {
        key.then(Commands.literal(value).executes(player(p -> lobby.set(p, setting, value))));
      }
      set.then(key);
    }
    return set;
  }

  private static LiteralArgumentBuilder<CommandSourceStack> invite(DuelLobby lobby) {
    return Commands.literal("invite")
        .then(
            Commands.argument("player", StringArgumentType.word())
                .suggests((context, builder) -> {
                  if (context.getSource().getSender() instanceof Player host) {
                    lobby.invitees(host).stream()
                        .map(Player::getName)
                        .filter(name ->
                            name.toLowerCase(Locale.ROOT)
                                .startsWith(builder.getRemainingLowerCase()))
                        .forEach(builder::suggest);
                  }
                  return builder.buildFuture();
                })
                .executes(context ->
                    player(p -> lobby.invite(p, StringArgumentType.getString(context, "player")))
                        .run(context)));
  }

  static String sizeName(Duel.Size size) {
    return size.playersPerTeam() + "v" + size.playersPerTeam();
  }

  static Component withReady(String message, boolean ready) {
    var label = ready ? ArenaCopy.duelUnready() : ArenaCopy.duelReady();
    return GameAnnouncements.line(message, label, ready ? "/duel unready" : "/duel ready")
        .appendSpace()
        .append(GameAnnouncements.button(ArenaCopy.duelMenuButton(), "/duel"));
  }

  static Component actions(String arena, String text) {
    return GameAnnouncements.line(text, ArenaCopy.duelMenuButton(), "/duel " + arena)
        .appendSpace()
        .append(GameAnnouncements.button(ArenaCopy.duelRed(), "/duel join red " + arena))
        .appendSpace()
        .append(GameAnnouncements.button(ArenaCopy.duelBlue(), "/duel join blue " + arena));
  }

  private static Command<CommandSourceStack> player(Consumer<Player> action) {
    return command -> {
      if (command.getSource().getSender() instanceof Player player) {
        action.accept(player);
        return Command.SINGLE_SUCCESS;
      }
      DuelTexts.error(command.getSource().getSender(), ArenaCopy.commandPlayersOnly());
      return 0;
    };
  }
}
