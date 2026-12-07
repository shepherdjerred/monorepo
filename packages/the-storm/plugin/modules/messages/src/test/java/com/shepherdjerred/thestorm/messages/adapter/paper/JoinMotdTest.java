package com.shepherdjerred.thestorm.messages.adapter.paper;

import static java.util.Objects.requireNonNull;
import static java.util.UUID.randomUUID;
import static org.assertj.core.api.Assertions.assertThat;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import com.shepherdjerred.thestorm.core.text.HouseStyle;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.event.player.PlayerJoinEvent;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class JoinMotdTest {

  private static final String FIRST_JOIN = "<#4DCCC4><player></#4DCCC4> joined for the first time!";

  private static final List<Component> LINES =
      List.of(
          HouseStyle.info(
              "The Storm",
              MiniText.parse(
                  "<gray>Site:</gray> <click:open_url:'https://ts-mc.net/'><#4DCCC4>https://ts-mc.net/</#4DCCC4></click>",
                  "joinMotd")),
          HouseStyle.info(
              "The Storm",
              MiniText.parse(
                  "<gray>Discord:</gray> <click:open_url:'https://discord.gg/TvTCcWnYUT'><#4DCCC4>https://discord.gg/TvTCcWnYUT</#4DCCC4></click>",
                  "joinMotd")));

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
  void sendsJoinMotdToHumanPlayersOnJoin() {
    var presentation =
        new PlayerPresentation(
            Component.text("header"), Component.text("footer"), LINES, FIRST_JOIN);
    var player = server.addPlayer("Steve");

    presentation.onJoin(new PlayerJoinEvent(player, Component.empty()));

    assertThat(plain(player.nextComponentMessage()))
        .isEqualTo("[The Storm]: Site: https://ts-mc.net/");
    assertThat(plain(player.nextComponentMessage()))
        .isEqualTo("[The Storm]: Discord: https://discord.gg/TvTCcWnYUT");
    assertThat(player.nextComponentMessage()).isNull();
  }

  @Test
  void replacesJoinMessageOnlyOnFirstJoin() {
    var presentation =
        new PlayerPresentation(
            Component.text("header"), Component.text("footer"), LINES, FIRST_JOIN);
    var newcomer = new PlayerMock(server, "Newcomer", randomUUID());
    var firstJoin = new PlayerJoinEvent(newcomer, Component.text("Newcomer joined the game"));

    presentation.onJoin(firstJoin);

    assertThat(plain(firstJoin.joinMessage())).isEqualTo("Newcomer joined for the first time!");
    var framed = HouseStyle.announcement("Server", requireNonNull(firstJoin.joinMessage()));
    assertThat(plain(framed)).isEqualTo("[Server]: Newcomer joined for the first time!");

    var suppressed = new PlayerJoinEvent(newcomer, (Component) null);
    presentation.onJoin(suppressed);
    assertThat(suppressed.joinMessage()).isNull();

    var returning = new PlayerMock(server, "Veteran", randomUUID());
    server.getPlayerList().addOfflinePlayer(returning);
    server.getPlayerList().setFirstPlayed(returning.getUniqueId(), 1);
    var returningJoin = new PlayerJoinEvent(returning, Component.text("Veteran joined the game"));

    presentation.onJoin(returningJoin);

    assertThat(plain(returningJoin.joinMessage())).isEqualTo("Veteran joined the game");
  }

  @Test
  void escapesPlayerNamesInFirstJoinMessage() {
    var presentation =
        new PlayerPresentation(
            Component.text("header"), Component.text("footer"), LINES, FIRST_JOIN);
    var player = new PlayerMock(server, "<red>Alex", randomUUID());
    var event = new PlayerJoinEvent(player, Component.text("joined"));

    presentation.onJoin(event);

    assertThat(plain(event.joinMessage())).isEqualTo("<red>Alex joined for the first time!");
  }

  @Test
  void skipsJoinMotdForCitizensNpcs() {
    var presentation =
        new PlayerPresentation(
            Component.text("header"), Component.text("footer"), LINES, FIRST_JOIN);
    var npc =
        new PlayerMock(server, "Bot", randomUUID()) {
          @Override
          public boolean hasMetadata(String metadataKey) {
            return "NPC".equals(metadataKey);
          }
        };
    var event = new PlayerJoinEvent(npc, Component.text("Bot joined the game"));

    presentation.onJoin(event);

    assertThat(plain(event.joinMessage())).isEqualTo("Bot joined the game");
    assertThat(npc.nextComponentMessage()).isNull();
  }

  @Test
  void motdCommandShowsJoinMotdToPlayerAndConsole() throws CommandSyntaxException {
    var dispatcher = new CommandDispatcher<CommandSourceStack>();
    dispatcher.getRoot().addChild(new MotdCommand(LINES).node());
    var player = server.addPlayer("Alex");

    dispatcher.execute("motd", new TestCommandSource(player));

    assertThat(plain(player.nextComponentMessage()))
        .isEqualTo("[The Storm]: Site: https://ts-mc.net/");
    assertThat(plain(player.nextComponentMessage()))
        .isEqualTo("[The Storm]: Discord: https://discord.gg/TvTCcWnYUT");

    var console = server.getConsoleSender();
    dispatcher.execute("motd", new TestCommandSource(console));

    assertThat(plain(console.nextComponentMessage()))
        .isEqualTo("[The Storm]: Site: https://ts-mc.net/");
    assertThat(plain(console.nextComponentMessage()))
        .isEqualTo("[The Storm]: Discord: https://discord.gg/TvTCcWnYUT");
  }

  private static String plain(@Nullable Component message) {
    return PlainTextComponentSerializer.plainText()
        .serialize(requireNonNull(message, "no message was sent"));
  }
}
