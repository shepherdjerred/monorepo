package com.shepherdjerred.thestorm.core.commands;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.builder.RequiredArgumentBuilder;
import com.mojang.brigadier.context.CommandContext;
import com.mojang.brigadier.tree.ArgumentCommandNode;
import com.mojang.brigadier.tree.CommandNode;
import com.mojang.brigadier.tree.LiteralCommandNode;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.Optional;
import java.util.Set;

/**
 * Adds an entry's {@code help} and {@code ?} subcommands to a root node.
 *
 * <p>Brigadier only tries a root's arguments when no literal child matches the next word, so a
 * {@code help} literal would swallow {@code /ticket help I'm stuck}. When the root accepts free
 * text, the help literals pass longer input through the original command tree.
 */
final class HelpNodes {

  static final Set<String> WORDS = Set.of("help", "?");

  private HelpNodes() {}

  static LiteralCommandNode<CommandSourceStack> attach(
      LiteralCommandNode<CommandSourceStack> node, CommandEntry entry) {
    for (var word : WORDS) {
      if (node.getChild(word) != null)
        throw new CommandCatalogException(
            "/" + node.getLiteral() + " defines its own '" + word + "'; the catalog renders it");
    }
    if (node.getRedirect() != null)
      throw new CommandCatalogException("/" + node.getLiteral() + " is a redirect");
    Command<CommandSourceStack> show = context -> show(context, entry);
    var root = node.createBuilder();
    node.getChildren().forEach(root::then);
    var text = freeText(node);
    var original = new CommandDispatcher<CommandSourceStack>();
    original.getRoot().addChild(node);
    for (var word : WORDS) {
      var help = LiteralArgumentBuilder.<CommandSourceStack>literal(word).executes(show);
      text.ifPresent(argument ->
          help.then(
              RequiredArgumentBuilder.<CommandSourceStack, String>argument(
                      argument.getName(), StringArgumentType.greedyString())
                  .requires(argument.getRequirement())
                  .executes(context -> {
                    var nodes = context.getNodes();
                    var helpStart = nodes.get(nodes.size() - 2).getRange().getStart();
                    var originalInput =
                        node.getLiteral() + " " + context.getInput().substring(helpStart);
                    return original.execute(originalInput, context.getSource());
                  })));
      root.then(help);
    }
    return root.build();
  }

  private static int show(CommandContext<CommandSourceStack> context, CommandEntry entry) {
    var sender = context.getSource().getSender();
    CommandHelp.render(entry).forEach(sender::sendMessage);
    return Command.SINGLE_SUCCESS;
  }

  private static Optional<ArgumentCommandNode<CommandSourceStack, ?>> freeText(
      CommandNode<CommandSourceStack> node) {
    for (var child : node.getChildren()) {
      if (child instanceof ArgumentCommandNode<CommandSourceStack, ?> argument
          && argument.getType() instanceof StringArgumentType string
          && string.getType() == StringArgumentType.StringType.GREEDY_PHRASE) {
        return Optional.of(argument);
      }
    }
    return Optional.empty();
  }
}
