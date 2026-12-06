package com.shepherdjerred.thestorm.discord.adapter.db;

import static com.shepherdjerred.thestorm.discord.adapter.db.generated.Tables.DISCORD_LINK;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.discord.app.DiscordLinkRead;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** {@link DiscordLinkRead} over the {@code discord_link} SQLite table. */
public final class JooqDiscordLinkRead implements DiscordLinkRead {

  private final StormDatabase database;

  public JooqDiscordLinkRead(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Boolean> isLinked(UUID player) {
    return database.read(
        dsl -> dsl.fetchExists(DISCORD_LINK, DISCORD_LINK.PLAYER.eq(player.toString())));
  }

  @Override
  public CompletableFuture<Set<UUID>> allLinkedPlayers() {
    return database.read(dsl ->
        Set.copyOf(
            dsl.select(DISCORD_LINK.PLAYER)
                .from(DISCORD_LINK)
                .fetchSet(row -> UUID.fromString(row.value1()))));
  }
}
