package com.shepherdjerred.thestorm.messages.adapter.paper;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.messages.config.MessagesConfig;
import com.shepherdjerred.thestorm.messages.domain.PluginRoster;
import com.shepherdjerred.thestorm.messages.domain.VersionRanges;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.stream.Stream;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.JoinConfiguration;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Server;
import org.bukkit.command.CommandSender;
import org.bukkit.plugin.Plugin;

/**
 * {@code /plugins} and {@code /version}, replacing Paper's own: the enabled plugins by name, and
 * the server's Minecraft version with the Java and Bedrock client versions that can join.
 */
public final class ServerInfoCommands {

  /** Labels answered by {@code /plugins}; each replaces the Paper command of the same name. */
  public static final List<String> PLUGIN_LABELS = List.of("plugins", "pl");

  /** Labels answered by {@code /version}; each replaces the Paper command of the same name. */
  public static final List<String> VERSION_LABELS =
      List.of("version", "ver", "about", "icanhasbukkit");

  private static final String LABEL = "The Storm";
  private static final Component SEPARATOR = Component.text(" · ", NamedTextColor.DARK_GRAY);

  private final Server server;
  private final ClientVersions clients;
  private final List<MessagesConfig.ServerLink> links;

  /**
   * @param server the server whose plugins and version are shown
   * @param clients the translators' supported client versions
   * @param links the links {@code /version} ends with
   */
  public ServerInfoCommands(
      Server server, ClientVersions clients, List<MessagesConfig.ServerLink> links) {
    this.server = server;
    this.clients = clients;
    this.links = List.copyOf(links);
  }

  /** Every label The Storm answers here, for the blocklist's namespaced redirect. */
  public static List<String> labels() {
    return Stream.concat(PLUGIN_LABELS.stream(), VERSION_LABELS.stream()).toList();
  }

  /**
   * Registers each label as its own command: Paper lets a label replace a built-in command, not an
   * alias.
   */
  public void register(Commands registrar) {
    for (var label : PLUGIN_LABELS) {
      registrar.register(pluginsNode(label), "List the server's plugins");
    }
    for (var label : VERSION_LABELS) {
      registrar.register(versionNode(label), "Show the Minecraft versions that can join");
    }
  }

  /** The {@code /plugins} node under {@code label}, for testing and registration. */
  public LiteralCommandNode<CommandSourceStack> pluginsNode(String label) {
    return Commands.literal(label)
        .executes(context -> {
          send(context.getSource().getSender(), pluginLines());
          return Command.SINGLE_SUCCESS;
        })
        .build();
  }

  /** The {@code /version} node under {@code label}, for testing and registration. */
  public LiteralCommandNode<CommandSourceStack> versionNode(String label) {
    return Commands.literal(label)
        .executes(context -> {
          send(context.getSource().getSender(), versionLines());
          return Command.SINGLE_SUCCESS;
        })
        .build();
  }

  List<Component> pluginLines() {
    var roster =
        PluginRoster.of(
            Stream.of(server.getPluginManager().getPlugins())
                .filter(Plugin::isEnabled)
                .map(plugin ->
                    new PluginRoster.Entry(
                        plugin.getName(),
                        Objects.requireNonNullElse(plugin.getPluginMeta().getDescription(), "")))
                .toList());
    var names = new ArrayList<Component>();
    for (var entry : roster.entries()) {
      names.add(
          Component.text(entry.name(), HouseStyle.BRAND)
              .hoverEvent(HoverEvent.showText(Component.text(entry.hover(), NamedTextColor.GRAY))));
    }
    var list =
        Component.text(roster.heading(), NamedTextColor.GRAY)
            .append(
                Component.join(
                    JoinConfiguration.separator(Component.text(", ", NamedTextColor.GRAY)), names));
    var help =
        Component.text("/help", HouseStyle.BRAND)
            .clickEvent(ClickEvent.suggestCommand("/help"))
            .hoverEvent(
                HoverEvent.showText(Component.text("Browse commands", NamedTextColor.GRAY)));
    return List.of(
        list,
        Component.text(
                "Most gameplay is built into TheStorm itself. Browse it with ", NamedTextColor.GRAY)
            .append(help)
            .append(Component.text(".", NamedTextColor.GRAY)));
  }

  List<Component> versionLines() {
    var java = clients.java().map(VersionRanges::describe).orElseGet(server::getMinecraftVersion);
    var bedrock = clients.bedrock().map(VersionRanges::describe).orElse("not supported");
    return List.of(
        field("Server", "Minecraft " + server.getMinecraftVersion()),
        field("Java Edition", java),
        field("Bedrock Edition", bedrock),
        linkLine());
  }

  private Component linkLine() {
    var parts = new ArrayList<Component>();
    for (var link : links) {
      var label = ServerLinkCommands.plainLabel(link);
      parts.add(
          Component.text(label + ": ", NamedTextColor.GRAY)
              .append(ServerLinkCommands.clickableUrl(label, link.url())));
    }
    return Component.join(JoinConfiguration.separator(SEPARATOR), parts);
  }

  private static Component field(String name, String value) {
    return Component.text(name + ": ", NamedTextColor.GRAY)
        .append(Component.text(value, HouseStyle.BRAND));
  }

  private static void send(CommandSender sender, List<Component> lines) {
    lines.forEach(line -> sender.sendMessage(HouseStyle.info(LABEL, line)));
  }
}
