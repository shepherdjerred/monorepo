package com.shepherdjerred.thestorm.discord.app;

import com.shepherdjerred.thestorm.discord.domain.DiscordCopy;
import com.shepherdjerred.thestorm.discord.domain.DiscordText;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.RankedPlayer;
import com.shepherdjerred.thestorm.towns.app.TownRead;
import java.util.List;
import java.util.stream.IntStream;

/** Bounded plain-text replies for Discord's read-only commands. */
final class DiscordCommandReplies {

  private DiscordCommandReplies() {}

  /** Every row must already be named ({@link RankedPlayer#named}); ids are never shown. */
  static String baltop(List<RankedPlayer> ranked, MoneyFormatter formatter) {
    if (ranked.isEmpty()) {
      return DiscordCopy.replyBaltopEmpty();
    }
    var page =
        DiscordCopy.replyBaltopHeader(
            String.join(
                "\n",
                IntStream.range(0, ranked.size())
                    .mapToObj(index -> {
                      var player = ranked.get(index);
                      return DiscordCopy.replyBaltopEntry(
                          index + 1,
                          DiscordText.forDiscord(player.name().orElseThrow()),
                          DiscordText.forDiscord(formatter.symbol(player.balance())));
                    })
                    .toList()));
    return DiscordText.truncate(page, DiscordText.DISCORD_LIMIT);
  }

  static String towns(TownRead.Listing listing, int number, int size) {
    if (listing.total() == 0) {
      return DiscordCopy.replyTownsEmpty();
    }
    var pages = (listing.total() + size - 1) / size;
    if (listing.towns().isEmpty()) {
      return DiscordCopy.replyTownsInvalidPage(pages);
    }
    var lines =
        listing.towns().stream()
            .map(town ->
                DiscordCopy.replyTownsEntry(
                    DiscordText.forDiscord(town.name()),
                    town.members(),
                    town.claims(),
                    town.kind(),
                    town.protectedChunks()))
            .toList();
    var page = DiscordCopy.replyTownsPage(listing.total(), number, pages, String.join("\n", lines));
    return DiscordText.truncate(page, DiscordText.DISCORD_LIMIT);
  }

  static String town(TownRead.TownSummary town) {
    var summary =
        DiscordCopy.replyTownSummary(
            town.name(),
            town.kind(),
            town.members(),
            town.claims(),
            town.protectedChunks(),
            town.custody(),
            town.boundaries());
    return DiscordText.truncate(DiscordText.forDiscord(summary), DiscordText.DISCORD_LIMIT);
  }
}
