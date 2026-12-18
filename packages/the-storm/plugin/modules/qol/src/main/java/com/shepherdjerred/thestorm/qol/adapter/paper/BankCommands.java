package com.shepherdjerred.thestorm.qol.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.word;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.qol.domain.QolCopy;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/** {@code /bank} and {@code /mondo}. */
final class BankCommands {

  private static final String ITEM = "item";
  private static final String PLAYER = "player";
  private static final String ROLE = "role";
  private static final List<String> ROLES = List.of("open", "add", "remove", "manage");

  private final Banks banks;

  BankCommands(Banks banks) {
    this.banks = banks;
  }

  void register(CommandRegistrar commands) {
    var access =
        Commands.literal("access")
            .then(
                Commands.literal("add")
                    .then(
                        Commands.argument(PLAYER, word())
                            .suggests(BankCommands::suggestOnline)
                            .executes(
                                context -> player(context, actor -> grant(context, actor, null)))
                            .then(
                                Commands.argument(ROLE, word())
                                    .suggests(BankCommands::suggestRoles)
                                    .executes(context ->
                                        player(
                                            context,
                                            actor ->
                                                grant(
                                                    context,
                                                    actor,
                                                    StringArgumentType.getString(
                                                        context, ROLE)))))))
            .then(
                Commands.literal("remove")
                    .then(
                        Commands.argument(PLAYER, word())
                            .suggests(BankCommands::suggestOnline)
                            .executes(context ->
                                player(
                                    context,
                                    actor ->
                                        banks.revoke(
                                            actor,
                                            StringArgumentType.getString(context, PLAYER))))));
    var root =
        Commands.literal("bank")
            .executes(context -> player(context, banks::describe))
            .then(Commands.literal("add").executes(context -> player(context, banks::add)))
            .then(
                Commands.literal("find")
                    .then(
                        Commands.argument(ITEM, word())
                            .suggests(BankCommands::suggestItems)
                            .executes(context ->
                                player(
                                    context,
                                    actor ->
                                        banks.find(
                                            actor, StringArgumentType.getString(context, ITEM))))))
            .then(Commands.literal("list").executes(context -> player(context, banks::list)))
            .then(Commands.literal("quit").executes(context -> player(context, banks::quit)))
            .then(Commands.literal("check").executes(context -> player(context, banks::check)))
            .then(Commands.literal("reload").executes(context -> player(context, banks::reload)))
            .then(access);
    commands.register(root.build());
  }

  private static CompletableFuture<Suggestions> suggestOnline(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    var prefix = builder.getRemainingLowerCase();
    context.getSource().getSender().getServer().getOnlinePlayers().stream()
        .map(Player::getName)
        .filter(name -> name.toLowerCase(Locale.ROOT).startsWith(prefix))
        .forEach(builder::suggest);
    return builder.buildFuture();
  }

  private static CompletableFuture<Suggestions> suggestRoles(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    var prefix = builder.getRemainingLowerCase();
    ROLES.stream().filter(role -> role.startsWith(prefix)).forEach(builder::suggest);
    return builder.buildFuture();
  }

  private static CompletableFuture<Suggestions> suggestItems(
      CommandContext<CommandSourceStack> context, SuggestionsBuilder builder) {
    var prefix = builder.getRemainingLowerCase();
    Arrays.stream(Material.values())
        .filter(material -> !material.isLegacy() && material.isItem())
        .map(material -> material.name().toLowerCase(Locale.ROOT))
        .filter(item -> item.startsWith(prefix))
        .sorted()
        .forEach(builder::suggest);
    return builder.buildFuture();
  }

  private void grant(
      CommandContext<CommandSourceStack> context, Player player, @Nullable String role) {
    banks.grant(player, StringArgumentType.getString(context, PLAYER), role);
  }

  private static int player(CommandContext<CommandSourceStack> context, Consumer<Player> action) {
    if (context.getSource().getSender() instanceof Player player) {
      action.accept(player);
      return Command.SINGLE_SUCCESS;
    }
    Say.error(context.getSource().getSender(), Banks.LABEL, QolCopy.commandPlayersOnly());
    return 0;
  }
}
