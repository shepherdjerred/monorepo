package com.shepherdjerred.thestorm.core.commands;

import static java.util.stream.Collectors.joining;

import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.core.result.Result;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

/**
 * The merged command catalog, published as a service, and the record of which entries are
 * registered.
 *
 * <p>Modules register every root command through {@link #on(Commands)}, so each label takes its
 * description and aliases from the catalog and gains {@code help} and {@code ?} subcommands.
 */
public final class CatalogCommands {

  private final CommandCatalog catalog;
  private final Map<String, LiteralCommandNode<CommandSourceStack>> registered = new HashMap<>();

  public CatalogCommands(CommandCatalog catalog) {
    this.catalog = catalog;
  }

  /** Loads and validates every {@code commands/*.yml} the class loader can see. */
  public static CatalogCommands load(ClassLoader loader) {
    return new CatalogCommands(parse(CatalogResources.read(loader)));
  }

  static CommandCatalog parse(Map<String, String> files) {
    return switch (CommandCatalog.parse(
        CatalogResources.categories(files), CatalogResources.modules(files))) {
      case Result.Ok<CommandCatalog, List<Problem>>(var catalog) -> catalog;
      case Result.Err<CommandCatalog, List<Problem>>(var problems) ->
          throw new IllegalStateException(
              "Invalid command catalog: "
                  + problems.stream().map(Problem::toString).collect(joining("; ")));
    };
  }

  /** The merged catalog. */
  public CommandCatalog catalog() {
    return catalog;
  }

  /** A registrar that applies the catalog to Paper's {@code commands} registrar. */
  public CommandRegistrar on(Commands commands) {
    return new CommandRegistrar(commands, this);
  }

  /** The node registered under an entry's name, once registration has run. */
  public Optional<LiteralCommandNode<CommandSourceStack>> registered(CommandEntry entry) {
    return registered(entry.name());
  }

  /** The node registered under one label, once registration has run. */
  Optional<LiteralCommandNode<CommandSourceStack>> registered(String label) {
    return Optional.ofNullable(registered.get(label));
  }

  /** Whether Paper registered the plain label and its help literal is the entire argument. */
  public boolean isHelpRequest(String input) {
    var separator = input.indexOf(' ');
    return input.startsWith("/")
        && separator > 1
        && HelpNodes.WORDS.contains(input.substring(separator + 1))
        && registered.containsKey(input.substring(1, separator));
  }

  void record(Set<String> labels, LiteralCommandNode<CommandSourceStack> node) {
    for (var label : labels) {
      if (!label.contains(":")) registered.put(label, node);
    }
  }
}
