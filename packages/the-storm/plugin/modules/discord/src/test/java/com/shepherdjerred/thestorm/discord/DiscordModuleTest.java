package com.shepherdjerred.thestorm.discord;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.discord.app.DiscordConfig;
import com.shepherdjerred.thestorm.discord.app.DiscordMessages;
import com.shepherdjerred.thestorm.discord.app.HostPresenceConfig;
import com.shepherdjerred.thestorm.discord.app.LobbyPing;
import com.shepherdjerred.thestorm.discord.app.Milestones;
import com.shepherdjerred.thestorm.discord.app.OwnerConfig;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;

final class DiscordModuleTest {

  private static final String TOKEN = "never.print.me";
  private static final DiscordConfig CONFIG =
      new DiscordConfig(
          "DISCORD_BOT_TOKEN",
          "DISCORD_CHANNEL_ID",
          "https://discord.gg/JWwcwpfHhq",
          "Online",
          "D",
          200,
          new DiscordMessages(
              "{player}: {message}",
              "[{channel}] {player}: {message}",
              "{player} joined",
              "{player} joined for the first time!",
              "{player} left",
              "{message}",
              "{player} {advancement}",
              "up",
              "down",
              "{count}: {players}",
              "nobody",
              "New #{id} {server} {category} {priority} {reporter} at {location}: {text}",
              "Escalated #{id} {server} {category} {priority} {reporter} at {location}: {text}",
              "Reopened #{id} {server} {category} {priority} {reporter} at {location}: {text}",
              "Triaged #{id} {server} {category} {priority} {reporter} at {location}: {text}"
                  + " | {evidence}",
              "Warned {target} by {issuer} ({delivery}): {reason}",
              "**{player}** opened a Search and Destroy lobby",
              "Search and Destroy began on **{map}**: {players}",
              "S&D: {message}",
              "S&D: **{player}** is on a killstreak of **{kills}**!",
              "S&D: **{player}** is on a killstreak of **{kills}** ({reward})!",
              "S&D: **{players}** armed {target}!",
              "S&D: **{players}** defused {target}!",
              "S&D: **{team}**'s {bomb} exploded!",
              "S&D: **{player}** is last man standing for **{team}**!",
              "{map}: **{team}** won in {duration}. GG {winners}",
              "{map}: draw after {duration}: {players}",
              "**{player}** opened {arena}",
              "{arena} boss wave {wave}: {boss}",
              "{arena} ({tier}) over at {wave}: {players}",
              "{arena} ({tier}) record {wave}: {players}",
              "**{player}** founded {town}",
              "{town} claims {claims}",
              "**{player}** completed {quest}",
              "**{player}** {skill} {level}",
              "{event} until {until}"),
          new LobbyPing(List.of(), 30),
          new Milestones(List.of(25, 50), 100),
          new OwnerConfig("160509172704739328"),
          new HostPresenceConfig(
              false,
              "455dad50-64e1-45ce-a45e-550b90c1d7b0",
              "XiguaJerred",
              "America/Los_Angeles",
              "10:00",
              "23:00",
              true,
              32,
              4,
              8,
              120,
              30,
              List.of("xiguajerred", "xigua", "jerred"),
              "http://localhost:3000",
              "STORM_BRAIN_BEARER_TOKEN",
              15000),
          new com.shepherdjerred.thestorm.discord.app.DiscordRoleConfig(
              "Linked", "Town · ", java.util.Map.of()));

  @Test
  void refusesToStartWithoutSecrets() {
    assertThatThrownBy(() -> DiscordModule.credentials(CONFIG, name -> Optional.empty()))
        .isInstanceOf(IllegalStateException.class)
        .hasMessageContaining("DISCORD_BOT_TOKEN")
        .hasMessageContaining("DISCORD_CHANNEL_ID")
        .hasMessageContaining("config.yml");
  }

  @Test
  void neverPutsTheTokenInTheError() {
    var env = Map.of("DISCORD_BOT_TOKEN", TOKEN, "DISCORD_CHANNEL_ID", "general");

    assertThatThrownBy(
            () -> DiscordModule.credentials(CONFIG, name -> Optional.ofNullable(env.get(name))))
        .hasMessageContaining("not a Discord channel id")
        .message()
        .doesNotContain(TOKEN);
  }

  @Test
  void readsWiredSecrets() {
    var env = Map.of("DISCORD_BOT_TOKEN", TOKEN, "DISCORD_CHANNEL_ID", "42");

    var credentials = DiscordModule.credentials(CONFIG, name -> Optional.ofNullable(env.get(name)));

    assertThat(credentials.channelId()).isEqualTo(42);
    assertThat(new DiscordModule().id()).isEqualTo("discord");
  }

  @Test
  void relaysPublicAndMatchChannelsOnlyAndSkipsVanishedPlayers() {
    assertThat(DiscordModule.RELAYED_CHANNELS)
        .containsExactlyInAnyOrder(
            com.shepherdjerred.thestorm.chat.app.ChatChannel.GLOBAL,
            com.shepherdjerred.thestorm.chat.app.ChatChannel.WAR,
            com.shepherdjerred.thestorm.chat.app.ChatChannel.TEAM,
            com.shepherdjerred.thestorm.chat.app.ChatChannel.DEAD);

    var hidden = java.util.UUID.randomUUID();
    var visible = java.util.UUID.randomUUID();
    var relayed = new java.util.ArrayList<String>();
    var guarded = DiscordModule.guardingHidden(line -> relayed.add(line.text()));
    com.shepherdjerred.thestorm.core.players.PlayerVisibility.restore(hidden, true);
    try {
      guarded.accept(
          new com.shepherdjerred.thestorm.chat.app.ChatLine(
              java.time.Instant.EPOCH,
              new com.shepherdjerred.thestorm.chat.app.ChatAuthor.InGame(hidden, "Ghost"),
              "secret"));
      guarded.accept(
          new com.shepherdjerred.thestorm.chat.app.ChatLine(
              java.time.Instant.EPOCH,
              new com.shepherdjerred.thestorm.chat.app.ChatAuthor.InGame(visible, "Alice"),
              "hello from lobby"));
      guarded.accept(
          new com.shepherdjerred.thestorm.chat.app.ChatLine(
              java.time.Instant.EPOCH,
              new com.shepherdjerred.thestorm.chat.app.ChatAuthor.External("D", "Dave"),
              "from discord"));
      assertThat(relayed).containsExactly("hello from lobby", "from discord");
    } finally {
      com.shepherdjerred.thestorm.core.players.PlayerVisibility.restore(hidden, false);
    }
  }
}
