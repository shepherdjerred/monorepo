package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.mojang.brigadier.arguments.IntegerArgumentType;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.commands.CommandEntry;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.UUID;
import java.util.function.Predicate;
import org.bukkit.entity.Player;

/**
 * {@code /help} and {@code /?}: the command catalog, filtered to what the sender can run and the
 * rollouts that are on for them.
 */
final class StaffGuide {

  record Flags(boolean identity, boolean staff) {}

  private final StaffCommands tools;
  private final CatalogCommands catalog;

  StaffGuide(StaffCommands tools) {
    this.tools = tools;
    this.catalog = tools.context.services().require(CatalogCommands.class);
  }

  void register(CommandRegistrar commands) {
    commands.register(
        Commands.literal("help")
            .executes(command -> {
              show(command.getSource(), "", 1);
              return 1;
            })
            .then(
                Commands.argument("topic", StringArgumentType.word())
                    .suggests((command, builder) -> {
                      var prefix = builder.getRemainingLowerCase();
                      HelpCatalog.topics(
                              catalog.catalog(),
                              visible(command.getSource(), new Flags(true, true)))
                          .stream()
                          .filter(name -> name.startsWith(prefix))
                          .forEach(builder::suggest);
                      return builder.buildFuture();
                    })
                    .executes(command -> {
                      show(command.getSource(), StringArgumentType.getString(command, "topic"), 1);
                      return 1;
                    })
                    .then(
                        Commands.argument("page", IntegerArgumentType.integer(1))
                            .executes(command -> {
                              show(
                                  command.getSource(),
                                  StringArgumentType.getString(command, "topic"),
                                  IntegerArgumentType.getInteger(command, "page"));
                              return 1;
                            })))
            .build());
  }

  /**
   * Whether the sender may see an entry: it is registered here, its command's own requirement
   * (permissions, readiness) passes, and its rollout is on for them.
   */
  Predicate<CommandEntry> visible(CommandSourceStack source, Flags flags) {
    return entry -> {
      if (HelpCatalog.IDENTITY.contains(entry.name()) && !flags.identity()) return false;
      if (tools.defines(entry.name()) && !flags.staff()) return false;
      return catalog
          .registered(entry)
          .map(node -> node.getRequirement().test(source))
          .orElse(false);
    };
  }

  private void show(CommandSourceStack source, String requested, int page) {
    var sender = source.getSender();
    var flags = tools.context.services().require(ManagedGameplay.class);
    var actor = sender instanceof Player player ? player.getUniqueId() : new UUID(0, 0);
    tools.complete(
        sender,
        flags
            .enabled(ManagedGameplay.IDENTITY, actor)
            .exceptionally(_ -> false)
            .thenCombine(
                flags.enabled(ManagedGameplay.STAFF, actor).exceptionally(_ -> false), Flags::new),
        enabled ->
            HelpCatalog.render(catalog.catalog(), visible(source, enabled), requested, page)
                .forEach(sender::sendMessage));
  }
}
