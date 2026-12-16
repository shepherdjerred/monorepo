package com.shepherdjerred.thestorm.messages.adapter.paper;

import static java.util.stream.Collectors.toUnmodifiableSet;

import com.mojang.brigadier.Command;
import com.mojang.brigadier.tree.LiteralCommandNode;
import com.shepherdjerred.thestorm.core.commands.CommandCatalog;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import com.shepherdjerred.thestorm.core.text.MiniCopy;
import com.shepherdjerred.thestorm.messages.config.MessagesConfig;
import com.shepherdjerred.thestorm.messages.domain.MessagesCopy;
import com.shepherdjerred.thestorm.messages.domain.PluginRoster;
import com.shepherdjerred.thestorm.messages.domain.VersionRanges;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import io.papermc.paper.command.brigadier.Commands;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.Set;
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

  private static final String PLUGINS = "plugins";
  private static final String VERSION = "version";
  private static final String LABEL = MessagesCopy.labelTheStorm();
  private static final Component SEPARATOR =
      Component.text(MessagesCopy.serverInfoSeparator(), NamedTextColor.DARK_GRAY);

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
  public static Set<String> labels(CommandCatalog catalog) {
    return Stream.of(PLUGINS, VERSION)
        .map(name ->
            catalog
                .find(name)
                .orElseThrow(
                    () -> new IllegalStateException("Command catalog: no entry for /" + name)))
        .flatMap(entry -> entry.labels().stream())
        .collect(toUnmodifiableSet());
  }

  /**
   * Registers each label as its own command: Paper lets a label replace a built-in command, not an
   * alias.
   */
  public void register(CommandRegistrar registrar) {
    registrar.registerEachLabel(PLUGINS, this::pluginsNode);
    registrar.registerEachLabel(VERSION, this::versionNode);
  }

  private LiteralCommandNode<CommandSourceStack> pluginsNode(String label) {
    return Commands.literal(label)
        .executes(context -> {
          send(context.getSource().getSender(), pluginLines());
          return Command.SINGLE_SUCCESS;
        })
        .build();
  }

  private LiteralCommandNode<CommandSourceStack> versionNode(String label) {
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
                HoverEvent.showText(
                    Component.text(
                        MessagesCopy.serverInfoPluginsBrowseHover(), NamedTextColor.GRAY)));
    return List.of(
        list, MiniCopy.render(MessagesCopy.richPluginsFooter(), MiniCopy.component("help", help)));
  }

  List<Component> versionLines() {
    var java = clients.java().map(VersionRanges::describe).orElseGet(server::getMinecraftVersion);
    var bedrock =
        clients
            .bedrock()
            .map(VersionRanges::describe)
            .orElseGet(MessagesCopy::serverInfoBedrockUnsupported);
    return List.of(
        field(
            MessagesCopy.serverInfoVersionServerLabel(),
            MessagesCopy.serverInfoVersionServerValue(server.getMinecraftVersion())),
        field(MessagesCopy.serverInfoVersionJavaLabel(), java),
        field(MessagesCopy.serverInfoVersionBedrockLabel(), bedrock),
        linkLine());
  }

  private Component linkLine() {
    var parts = new ArrayList<Component>();
    for (var link : links) {
      var label = ServerLinkCommands.plainLabel(link);
      parts.add(
          Component.text(MessagesCopy.serverInfoFieldPrefix(label), NamedTextColor.GRAY)
              .append(ServerLinkCommands.clickableUrl(label, link.url())));
    }
    return Component.join(JoinConfiguration.separator(SEPARATOR), parts);
  }

  private static Component field(String name, String value) {
    return Component.text(MessagesCopy.serverInfoFieldPrefix(name), NamedTextColor.GRAY)
        .append(Component.text(value, HouseStyle.BRAND));
  }

  private static void send(CommandSender sender, List<Component> lines) {
    lines.forEach(line -> sender.sendMessage(HouseStyle.info(LABEL, line)));
  }
}
