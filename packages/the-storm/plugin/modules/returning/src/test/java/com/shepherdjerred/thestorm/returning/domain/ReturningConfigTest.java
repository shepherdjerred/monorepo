package com.shepherdjerred.thestorm.returning.domain;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;

final class ReturningConfigTest {

  private static final Path SHIPPED =
      Path.of("../../../server/owned/plugins/TheStorm/returning.yml");

  @Test
  void theShippedConfigUsesTheInGameInviteAndTheForumRegistration() {
    var config = ConfigFiles.load(SHIPPED, ReturningConfig.class);

    assertThat(config.discordInviteUrl()).isEqualTo("https://discord.gg/JWwcwpfHhq");
    assertThat(config.forumRegisterUrl()).isEqualTo("https://ts-mc.net/register/");
  }

  @Test
  void missingUnknownAndInvalidUrlsFail() {
    var valid =
        "discordInviteUrl: https://discord.gg/abc\nforumRegisterUrl: https://ts-mc.net/register/\n";
    assertThat(parses(valid)).isTrue();
    assertThat(parses("discordInviteUrl: https://discord.gg/abc\n")).isFalse();
    assertThat(parses(valid + "extra: true\n")).isFalse();
    assertThat(parses(valid.replace("https://discord.gg/abc", "https://example.com/abc")))
        .isFalse();
    assertThat(parses(valid.replace("https://ts-mc.net/register/", "http://ts-mc.net/register/")))
        .isFalse();
    assertThat(parses(valid.replace("https://ts-mc.net/register/", "https://ts-mc.net/<b>")))
        .isFalse();
  }

  private static boolean parses(String yaml) {
    return StrictYaml.parse("returning.yml", yaml, ReturningConfig.class).isOk();
  }
}
