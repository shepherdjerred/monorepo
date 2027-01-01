package com.shepherdjerred.thestorm.settings.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.exceptions.CommandSyntaxException;
import com.mojang.brigadier.suggestion.Suggestion;
import com.shepherdjerred.thestorm.core.players.DelegatedCommand;
import com.shepherdjerred.thestorm.core.settings.domain.SettingValue;
import io.papermc.paper.command.brigadier.CommandSourceStack;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class SettingsCommandTest {

  private final SettingsFixture fixture = new SettingsFixture();
  private final CommandDispatcher<CommandSourceStack> dispatcher = new CommandDispatcher<>();

  {
    dispatcher.getRoot().addChild(fixture.command.tree());
  }

  @AfterEach
  void tearDown() {
    fixture.close();
  }

  @Test
  void showsChangesAndResetsASetting() throws CommandSyntaxException {
    var player = fixture.server.addPlayer();

    run(player, "settings chat.messages");
    assertThat(next(player)).isEqualTo("[Settings]: Messages: On. Get messages.");

    run(player, "settings chat.messages off");
    assertThat(next(player)).isEqualTo("[Settings]: Messages is now Off.");
    assertThat(fixture.values).containsEntry("chat.messages", SettingValue.of(false));

    run(player, "settings skills.view CHAT");
    assertThat(next(player)).isEqualTo("[Settings]: View is now Chat.");

    run(player, "settings reset chat.messages");
    assertThat(next(player)).isEqualTo("[Settings]: Messages is back to On.");
    assertThat(fixture.values).containsEntry("chat.messages", SettingValue.of(true));
  }

  @Test
  void explainsBadInputUnknownKeysAndUnavailableSettings() throws CommandSyntaxException {
    var player = fixture.server.addPlayer();

    run(player, "settings chat.messages maybe");
    assertThat(next(player)).isEqualTo("[Settings]: Messages is on or off.");

    run(player, "settings chat.spy on");
    assertThat(next(player))
        .isEqualTo(
            "[Settings]: There is no setting called chat.spy. Type /settings to browse them.");

    run(player, "settings chat.link");
    assertThat(next(player))
        .isEqualTo("[Settings]: Discord is not available: Link your account first.");

    run(player, "settings chat.link on");
    assertThat(next(player)).isEqualTo("[Settings]: Link your account first.");
  }

  @Test
  void suggestsOnlyVisibleKeysAndTheirValues() throws Exception {
    var player = fixture.server.addPlayer();
    var source = new TestCommandSource(player);

    assertThat(suggest("settings chat.", source)).containsExactly("chat.link", "chat.messages");
    assertThat(suggest("settings skills.view ", source)).containsExactly("chat", "gui");
    assertThat(suggest("settings reset sk", source)).containsExactly("skills.view");

    player.addAttachment(fixture.plugin, "thestorm.test.spy", true);
    assertThat(suggest("settings chat.", source)).contains("chat.spy");
  }

  @Test
  void staffCannotGetAPlayersLinkOrCodeWithSudo() throws CommandSyntaxException {
    var player = fixture.server.addPlayer();
    DelegatedCommand.run(() -> {
      try {
        run(player, "settings web");
      } catch (CommandSyntaxException failure) {
        throw new IllegalStateException(failure);
      }
    });
    assertThat(player.nextComponentMessage()).isNull();

    run(player, "settings web");
    assertThat(next(player)).startsWith("[Settings]: Storm Account is unavailable");
  }

  @Test
  void theConsoleHasNoSettings() throws CommandSyntaxException {
    var console = fixture.server.getConsoleSender();
    dispatcher.execute("settings chat.messages", new TestCommandSource(console));
    assertThat(plain(console.nextComponentMessage()))
        .isEqualTo("[Settings]: Only players have settings.");
  }

  private void run(PlayerMock player, String command) throws CommandSyntaxException {
    dispatcher.execute(command, new TestCommandSource(player));
  }

  private java.util.List<String> suggest(String input, CommandSourceStack source) throws Exception {
    return dispatcher
        .getCompletionSuggestions(dispatcher.parse(input, source))
        .get()
        .getList()
        .stream()
        .map(Suggestion::getText)
        .sorted()
        .toList();
  }

  private static String next(PlayerMock player) {
    return plain(player.nextComponentMessage());
  }

  private static String plain(@Nullable Component message) {
    return PlainTextComponentSerializer.plainText()
        .serialize(requireNonNull(message, "no message was sent"));
  }
}
