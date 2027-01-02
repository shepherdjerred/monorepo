package com.shepherdjerred.thestorm.discord.app;

import com.shepherdjerred.thestorm.discord.domain.DiscordCopy;
import com.shepherdjerred.thestorm.discord.domain.DiscordText;
import java.util.function.Consumer;

/** Public duel posts use the existing chat bridge without any role pings. */
public final class DiscordDuels {
  private final Consumer<String> post;

  public DiscordDuels(DiscordRelay relay) {
    this(relay::post);
  }

  DiscordDuels(Consumer<String> post) {
    this.post = post;
  }

  public void onDuelStart(String match, String court) {
    post.accept(
        DiscordCopy.duelStart(DiscordText.forDiscord(match), DiscordText.forDiscord(court)));
  }

  public void onDuelResult(String result) {
    post.accept(DiscordCopy.duelResult(DiscordText.forDiscord(result)));
  }
}
