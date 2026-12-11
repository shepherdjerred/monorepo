package com.shepherdjerred.thestorm.messages.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import com.mojang.brigadier.tree.CommandNode;
import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.messages.config.MessagesConfig;
import com.shepherdjerred.thestorm.messages.domain.VersionRanges;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.HoverEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.plugin.PluginDescriptionFile;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.command.brigadier.PaperCommandsMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class ServerInfoCommandsTest {

  private static final List<MessagesConfig.ServerLink> LINKS =
      List.of(
          new MessagesConfig.ServerLink("Website", "https://ts-mc.net/", List.of()),
          new MessagesConfig.ServerLink("Docs", "https://docs.ts-mc.net/", List.of()));

  private ServerMock server;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  @Test
  void pluginsListsEnabledPluginsByNameWithAHelpHint() throws CommandSyntaxException {
    MockBukkit.createMockPlugin("TheStorm");
    MockBukkit.createMockPlugin("bluemap");
    var disabled = MockBukkit.createMockPlugin("Retired");
    server.getPluginManager().disablePlugin(disabled);
    var player = server.addPlayer("Steve");

    run("pl", commands(new FakeVersions(Optional.empty(), Optional.empty())), player);

    var list = requireNonNull(player.nextComponentMessage());
    assertThat(plain(list)).isEqualTo("[The Storm]: Plugins (2): bluemap, TheStorm");
    assertThat(hovers(list)).contains("No description.");
    assertThat(plain(requireNonNull(player.nextComponentMessage())))
        .isEqualTo(
            "[The Storm]: Most gameplay is built into TheStorm itself. Browse it with /help.");
    assertThat(player.nextComponentMessage()).isNull();
  }

  @Test
  void versionShowsTheServerAndBothEditionsRanges() throws CommandSyntaxException {
    var versions =
        new FakeVersions(
            Optional.of(
                List.of(
                    new VersionRanges.Known(List.of("1.10", "1.10.1", "1.10.2"), true),
                    new VersionRanges.Known(List.of(server.getMinecraftVersion()), true))),
            Optional.of(
                List.of(
                    VersionRanges.Known.supported("26.40"),
                    VersionRanges.Known.supported("26.66"))));
    var player = server.addPlayer("Alex");

    run("ver", commands(versions), player);

    var mc = server.getMinecraftVersion();
    assertThat(lines(player))
        .containsExactly(
            "[The Storm]: Server: Minecraft " + mc,
            "[The Storm]: Java Edition: 1.10 – " + mc,
            "[The Storm]: Bedrock Edition: 26.40 – 26.66",
            "[The Storm]: Website: https://ts-mc.net/ · Docs: https://docs.ts-mc.net/");
  }

  @Test
  void withoutTranslatorsOnlyTheServersOwnJavaVersionCanJoin() throws CommandSyntaxException {
    var player = server.addPlayer("Alex");
    var installed = ClientVersions.installed(server.getPluginManager());

    assertThat(installed.java()).isEmpty();
    assertThat(installed.bedrock()).isEmpty();
    run("version", commands(installed), player);

    var mc = server.getMinecraftVersion();
    assertThat(lines(player))
        .startsWith(
            "[The Storm]: Server: Minecraft " + mc,
            "[The Storm]: Java Edition: " + mc,
            "[The Storm]: Bedrock Edition: not supported");
  }

  @Test
  void everyPaperLabelIsItsOwnCommand() {
    var dispatcher = dispatcher(commands(new FakeVersions(Optional.empty(), Optional.empty())));
    var catalog = CatalogCommands.load(getClass().getClassLoader()).catalog();
    var plain =
        dispatcher.getRoot().getChildren().stream()
            .filter(node -> !node.getName().contains(":"))
            .toList();
    assertThat(plain)
        .allSatisfy(node -> {
          assertThat(node.getChild("help")).isNotNull();
          assertThat(node.getChild("?")).isNotNull();
        });
    var labels = ServerInfoCommands.labels(catalog);
    assertThat(labels)
        .containsExactlyInAnyOrder("plugins", "pl", "version", "ver", "about", "icanhasbukkit");
    assertThat(plain).extracting(CommandNode::getName).containsExactlyInAnyOrderElementsOf(labels);
  }

  private ServerInfoCommands commands(ClientVersions versions) {
    return new ServerInfoCommands(server, versions, LINKS);
  }

  private static void run(String label, ServerInfoCommands commands, PlayerMock player)
      throws CommandSyntaxException {
    dispatcher(commands).execute(label, new TestCommandSource(player));
  }

  private static CommandDispatcher<CommandSourceStack> dispatcher(ServerInfoCommands commands) {
    var paper = new PaperCommandsMock();
    paper.newDispatcher();
    paper.setCurrentContext(() ->
        new PluginDescriptionFile("MessagesTest", "1.0", ServerInfoCommandsTest.class.getName()));
    commands.register(
        CatalogCommands.load(ServerInfoCommandsTest.class.getClassLoader()).on(paper));
    return paper.getDispatcher();
  }

  private static List<String> lines(PlayerMock player) {
    var lines = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      lines.add(plain(message));
    }
    return lines;
  }

  private static String plain(Component component) {
    return PlainTextComponentSerializer.plainText().serialize(component);
  }

  private static List<String> hovers(Component root) {
    var found = new ArrayList<String>();
    var hover = root.hoverEvent();
    if (hover != null && hover.action() == HoverEvent.Action.SHOW_TEXT) {
      found.add(plain((Component) hover.value()));
    }
    root.children().forEach(child -> found.addAll(hovers(child)));
    return found;
  }

  private record FakeVersions(
      Optional<List<VersionRanges.Known>> java, Optional<List<VersionRanges.Known>> bedrock)
      implements ClientVersions {}
}
