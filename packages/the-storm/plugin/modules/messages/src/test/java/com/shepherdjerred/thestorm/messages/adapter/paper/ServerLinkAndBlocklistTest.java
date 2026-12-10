package com.shepherdjerred.thestorm.messages.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.messages.config.MessagesConfig;
import com.shepherdjerred.thestorm.messages.domain.CommandBlocklist;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.List;
import java.util.Map;
import java.util.Set;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class ServerLinkAndBlocklistTest {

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
  void linksAndSingleLinkCommandsEmitClickableUrls() throws CommandSyntaxException {
    var commands =
        new ServerLinkCommands(
            List.of(
                new MessagesConfig.ServerLink(
                    "Website", "https://ts-mc.net/", List.of("website", "site")),
                new MessagesConfig.ServerLink(
                    "LiveMap", "https://bluemap.ts-mc.net/", List.of("map", "livemap"))));
    var dispatcher = new CommandDispatcher<CommandSourceStack>();
    dispatcher.getRoot().addChild(commands.linksNode());
    dispatcher
        .getRoot()
        .addChild(commands.singleNode("map", "LiveMap", "https://bluemap.ts-mc.net/"));

    var player = server.addPlayer("Steve");
    dispatcher.execute("links", new TestCommandSource(player));

    var first = requireNonNull(player.nextComponentMessage());
    var second = requireNonNull(player.nextComponentMessage());
    assertThat(plain(first)).isEqualTo("[Links]: Website: https://ts-mc.net/");
    assertThat(plain(second)).isEqualTo("[Links]: LiveMap: https://bluemap.ts-mc.net/");
    assertThat(player.nextComponentMessage()).isNull();

    dispatcher.execute("map", new TestCommandSource(player));
    var mapMessage = requireNonNull(player.nextComponentMessage());
    assertThat(plain(mapMessage)).isEqualTo("[LiveMap]: https://bluemap.ts-mc.net/");
    assertThat(openUrl(mapMessage)).isEqualTo("https://bluemap.ts-mc.net/");
  }

  @Test
  void blocklistListenerRedirectsNamespacedStormCommandsAndBypassesStaff() {
    var catalog = CatalogCommands.load(getClass().getClassLoader()).catalog();
    var blocklist =
        new CommandBlocklist(
            Set.of(), Set.of("?", "help"), ServerInfoCommands.labels(catalog));
    var listener =
        new CommandBlocklistListener(
            blocklist, "thestorm.messages.bypass-blocklist", Component.text("Denied"));

    var player = server.addPlayer("Alex");
    var redirects =
        Map.of(
            "/bukkit:pl", "/pl",
            "/bukkit:plugins", "/plugins",
            "/bukkit:ver", "/ver",
            "/bukkit:version", "/version",
            "/bukkit:about", "/about");
    redirects.forEach((typed, runs) -> {
      var event = new PlayerCommandPreprocessEvent(player, typed);
      listener.onCommand(event);
      assertThat(event.isCancelled()).isFalse();
      assertThat(event.getMessage()).isEqualTo(runs);
    });
    assertThat(player.nextComponentMessage()).isNull();

    var plainPl = new PlayerCommandPreprocessEvent(player, "/pl");
    listener.onCommand(plainPl);
    assertThat(plainPl.isCancelled()).isFalse();
    assertThat(plainPl.getMessage()).isEqualTo("/pl");

    var bukkitHelp = new PlayerCommandPreprocessEvent(player, "/bukkit:?");
    listener.onCommand(bukkitHelp);
    assertThat(bukkitHelp.isCancelled()).isTrue();
    assertThat(plain(requireNonNull(player.nextComponentMessage()))).isEqualTo("[Server]: Denied");

    var plainHelp = new PlayerCommandPreprocessEvent(player, "/?");
    listener.onCommand(plainHelp);
    assertThat(plainHelp.isCancelled()).isFalse();

    var staff = server.addPlayer("Admin");
    staff.setOp(true);
    var staffPl = new PlayerCommandPreprocessEvent(staff, "/bukkit:pl");
    listener.onCommand(staffPl);
    assertThat(staffPl.isCancelled()).isFalse();
    assertThat(staffPl.getMessage()).isEqualTo("/bukkit:pl");
  }

  private static String plain(Component component) {
    return PlainTextComponentSerializer.plainText().serialize(component);
  }

  private static String openUrl(Component root) {
    if (root.clickEvent() != null
        && root.clickEvent().action().equals(ClickEvent.Action.OPEN_URL)
        && root.clickEvent().payload() instanceof ClickEvent.Payload.Text text) {
      return text.value();
    }
    for (var child : root.children()) {
      var found = openUrl(child);
      if (!found.isEmpty()) {
        return found;
      }
    }
    return "";
  }
}
