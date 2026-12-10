package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.mojang.brigadier.arguments.StringArgumentType.getString;
import static com.mojang.brigadier.arguments.StringArgumentType.word;
import static java.util.stream.Collectors.joining;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.region.AdminRegion;
import com.shepherdjerred.thestorm.towns.domain.region.RegionAllowance;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.Locale;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;

/**
 * {@code /region list} and {@code /region info [id]} for staff. Regions are defined in {@code
 * towns.yml}, which the repository owns; these commands only read them.
 */
final class RegionCommands {

  static final String ADMIN_PERMISSION = "thestorm.towns.admin";

  private static final String ID = "id";

  private final TownsState state;

  RegionCommands(TownsState state) {
    this.state = state;
  }

  void register(CommandRegistrar commands) {
    commands.register(region());
  }

  private LiteralCommandNode<CommandSourceStack> region() {
    return Commands.literal("region")
        .requires(source -> source.getSender().hasPermission(ADMIN_PERMISSION))
        .then(Commands.literal("list").executes(context -> list(context.getSource().getSender())))
        .then(
            Commands.literal("info")
                .executes(context -> here(context.getSource().getSender()))
                .then(
                    Commands.argument(ID, word())
                        .suggests((context, builder) -> {
                          state.regions().all().stream()
                              .map(AdminRegion::id)
                              .filter(id -> id.startsWith(builder.getRemainingLowerCase()))
                              .forEach(builder::suggest);
                          return builder.buildFuture();
                        })
                        .executes(context ->
                            byId(context.getSource().getSender(), getString(context, ID)))))
        .build();
  }

  private int list(CommandSender sender) {
    if (state.regions().all().isEmpty()) {
      sender.sendMessage(Notices.info(Notices.PROTECTION, "No admin regions are defined."));
      return Command.SINGLE_SUCCESS;
    }
    sender.sendMessage(
        Notices.info(Notices.PROTECTION, "Admin regions, first listed wins where they overlap:"));
    for (var region : state.regions().all()) {
      sender.sendMessage(
          Notices.info(Notices.PROTECTION, region.id() + " (" + region.name() + ")"));
    }
    return Command.SINGLE_SUCCESS;
  }

  private int here(CommandSender sender) {
    if (!(sender instanceof Player player)) {
      sender.sendMessage(Notices.error(Notices.PROTECTION, "Name a region: /region info <id>"));
      return Command.SINGLE_SUCCESS;
    }
    var location = Guard.position(player);
    state
        .regions()
        .at(
            Guard.world(location).getName(),
            location.getBlockX(),
            location.getBlockY(),
            location.getBlockZ())
        .ifPresentOrElse(
            region -> describe(sender, region),
            () ->
                sender.sendMessage(
                    Notices.info(Notices.PROTECTION, "You are not in an admin region.")));
    return Command.SINGLE_SUCCESS;
  }

  private int byId(CommandSender sender, String id) {
    state
        .regions()
        .byId(id.toLowerCase(Locale.ROOT))
        .ifPresentOrElse(
            region -> describe(sender, region),
            () ->
                sender.sendMessage(
                    Notices.error(Notices.PROTECTION, "No admin region has the id " + id + ".")));
    return Command.SINGLE_SUCCESS;
  }

  private static void describe(CommandSender sender, AdminRegion region) {
    sender.sendMessage(Notices.info(Notices.PROTECTION, region.name() + " (" + region.id() + ")"));
    for (var area : region.areas().all()) {
      sender.sendMessage(Notices.info(Notices.PROTECTION, "Area: " + area));
    }
    var allowed =
        region.allow().isEmpty()
            ? "nothing"
            : region.allow().stream().map(RegionCommands::allowance).collect(joining("; "));
    sender.sendMessage(Notices.info(Notices.PROTECTION, "Players may: " + allowed));
  }

  private static String allowance(RegionAllowance allowance) {
    var subjects =
        allowance.subjects().stream()
            .map(subject -> subject.name().toLowerCase(Locale.ROOT))
            .sorted()
            .collect(joining(", "));
    return allowance.action().name().toLowerCase(Locale.ROOT) + " (" + subjects + ")";
  }
}
