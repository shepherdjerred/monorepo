package com.shepherdjerred.thestorm.discord.app;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import org.junit.jupiter.api.Test;

final class DiscordDuelsTest {
  @Test
  void publicDuelPostsUseTheChatFeedWithoutRolePings() {
    var posts = new ArrayList<String>();
    var relay = new DiscordDuels(posts::add);
    relay.onDuelStart("red_team vs Blue", "fort-ember");
    relay.onDuelResult("red_team wins 2–0");
    assertThat(posts)
        .containsExactly(
            "⚔️ **Duel started** • red\\_team vs Blue\nWatch with `/duel spectate fort-ember`",
            "🏆 **Duel result** • red\\_team wins 2–0");
  }
}
