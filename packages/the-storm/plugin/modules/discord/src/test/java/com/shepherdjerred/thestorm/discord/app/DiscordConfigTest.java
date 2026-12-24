package com.shepherdjerred.thestorm.discord.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;

final class DiscordConfigTest {

  /** The file the server runs with, relative to this module's directory. */
  static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/discord.yml");

  private static Result<DiscordConfig, List<Problem>> parse(String yaml) {
    return StrictYaml.parse("discord.yml", yaml, DiscordConfig.class);
  }

  private static String problems(Result<DiscordConfig, List<Problem>> result) {
    return switch (result) {
      case Result.Ok<DiscordConfig, List<Problem>>(var value) ->
          throw new AssertionError("expected problems, parsed " + value);
      case Result.Err<DiscordConfig, List<Problem>>(var problems) -> problems.toString();
    };
  }

  @Test
  void theShippedFileIsValid() throws Exception {
    var config =
        switch (parse(Files.readString(SHIPPED))) {
          case Result.Ok<DiscordConfig, List<Problem>>(var value) -> value;
          case Result.Err<DiscordConfig, List<Problem>>(var problems) ->
              throw new AssertionError(problems.toString());
        };

    assertThat(config.tokenEnv()).isEqualTo("DISCORD_BOT_TOKEN");
    assertThat(config.channelEnv()).isEqualTo("DISCORD_CHANNEL_ID");
    assertThat(config.inviteUrl()).isEqualTo("https://discord.gg/JWwcwpfHhq");
    assertThat(config.messages().firstJoin())
        .isEqualTo("**{player}** joined the server for the first time!");
    assertThat(config.messages().start()).isEqualTo("The Storm is online");
    assertThat(config.messages().stop())
        .isEqualTo("The Storm is restarting for an update — back in a few minutes on ts-mc.net");
    assertThat(config.hostPresence().enabled()).isTrue();
    assertThat(config.hostPresence().playerName()).isEqualTo("XiguaJerred");
    assertThat(config.owner().discordUserIdLong()).isEqualTo(160509172704739328L);
    assertThat(config.hostPresence().startTime()).isEqualTo("10:00");
    assertThat(config.hostPresence().endTime()).isEqualTo("23:00");
  }

  @Test
  void rejectsSomethingThatIsNotAVariableName() throws Exception {
    var yaml =
        Files.readString(SHIPPED).replace("tokenEnv: DISCORD_BOT_TOKEN", "tokenEnv: \"abc.def\"");

    assertThat(problems(parse(yaml))).contains("environment variable");
  }

  @Test
  void rejectsATemplateMissingItsPlaceholder() throws Exception {
    var yaml = Files.readString(SHIPPED).replace("{player}** joined", "someone** joined");

    assertThat(problems(parse(yaml))).contains("{player}");
  }

  @Test
  void rejectsAnInboundLimitAboveMinecrafts() throws Exception {
    var yaml = Files.readString(SHIPPED).replace("maxInboundLength: 200", "maxInboundLength: 1000");

    assertThat(problems(parse(yaml))).contains("maxInboundLength");
  }

  @Test
  void rejectsAnOwnerIdTooLargeForADiscordSnowflake() throws Exception {
    var yaml =
        Files.readString(SHIPPED)
            .replace(
                "discordUserId: \"160509172704739328\"", "discordUserId: \"99999999999999999999\"");

    assertThat(problems(parse(yaml))).contains("owner.discordUserId");
  }

  @Test
  void rejectsAnOwnerThatIsNotADiscordUserId() throws Exception {
    var yaml =
        Files.readString(SHIPPED)
            .replace("discordUserId: \"160509172704739328\"", "discordUserId: \"jerred\"");

    assertThat(problems(parse(yaml))).contains("owner.discordUserId");
  }

  @Test
  void rejectsTheOldHostPresenceOwnerKey() throws Exception {
    var yaml =
        Files.readString(SHIPPED)
            .replace(
                "  playerName: \"XiguaJerred\"\n",
                "  playerName: \"XiguaJerred\"\n  ownerSnowflake: \"160509172704739328\"\n");

    assertThat(problems(parse(yaml))).contains("ownerSnowflake");
  }

  @Test
  void rejectsATicketDmMissingTheReportText() throws Exception {
    var yaml = Files.readString(SHIPPED).replaceFirst("    > \\{text\\}\n", "");

    assertThat(problems(parse(yaml))).contains("{text}");
  }

  @Test
  void rejectsAnInvalidInviteUrl() throws Exception {
    var yaml =
        Files.readString(SHIPPED)
            .replace("https://discord.gg/JWwcwpfHhq", "https://example.com/discord");

    assertThat(problems(parse(yaml))).contains("inviteUrl");
  }
}
