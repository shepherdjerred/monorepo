package com.shepherdjerred.thestorm.core.commands;

import com.mojang.brigadier.tree.LiteralCommandNode;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.function.Function;

/**
 * Registers root commands on Paper with the catalog's description and aliases, and adds the entry's
 * {@code help} and {@code ?} subcommands.
 *
 * <p>A root without a catalog entry is a startup error, so the catalog always covers every
 * registered label.
 */
public final class CommandRegistrar {

  private final Commands commands;
  private final CatalogCommands catalog;

  CommandRegistrar(Commands commands, CatalogCommands catalog) {
    this.commands = commands;
    this.catalog = catalog;
  }

  /**
   * Registers {@code node}, whose label must be an entry's name, with that entry's summary and
   * aliases.
   */
  public void register(LiteralCommandNode<CommandSourceStack> node) {
    var entry = entry(node.getLiteral());
    var withHelp = HelpNodes.attach(node, entry);
    var labels = commands.register(withHelp, entry.summary(), entry.aliases());
    catalog.record(labels, withHelp);
  }

  /**
   * Registers the entry's name and every alias as separate commands, each built by {@code build}.
   *
   * <p>Paper lets a command's own label replace a vanilla or other plugin command, but not an
   * alias, so labels such as {@code /tell}, {@code /w} or {@code /global} register this way.
   */
  public void registerEachLabel(
      String name, Function<String, LiteralCommandNode<CommandSourceStack>> build) {
    var entry = entry(name);
    for (var label : entry.labels()) {
      var node = build.apply(label);
      if (!node.getLiteral().equals(label))
        throw new CommandCatalogException(
            "/" + name + " built /" + node.getLiteral() + " for the label /" + label);
      var withHelp = HelpNodes.attach(node, entry);
      var labels = commands.register(withHelp, entry.summary());
      catalog.record(labels, withHelp);
    }
  }

  /** The catalog entry named {@code name}; anything else is a startup error. */
  public CommandEntry entry(String name) {
    var entry =
        catalog
            .catalog()
            .find(name)
            .orElseThrow(() ->
                new CommandCatalogException(
                    "/" + name + " has no entry in any commands/<module>.yml catalog"));
    if (!entry.name().equals(name))
      throw new CommandCatalogException(
          "/" + name + " is an alias of /" + entry.name() + "; register /" + entry.name());
    return entry;
  }
}
