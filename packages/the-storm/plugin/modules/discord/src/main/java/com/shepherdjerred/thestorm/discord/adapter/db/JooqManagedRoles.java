package com.shepherdjerred.thestorm.discord.adapter.db;

import static com.shepherdjerred.thestorm.discord.adapter.db.generated.Tables.DISCORD_MANAGED_MEMBER;
import static com.shepherdjerred.thestorm.discord.adapter.db.generated.Tables.DISCORD_MANAGED_ROLE;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;

/** Only roles the bridge created can be changed or deleted by a later reconcile. */
public final class JooqManagedRoles {
  public record StoredRole(Optional<String> id, String pendingName) {}

  private final StormDatabase database;

  public JooqManagedRoles(StormDatabase database) {
    this.database = database;
  }

  public CompletableFuture<Map<String, StoredRole>> roles(String guild) {
    return database.read(dsl ->
        dsl.select(
                DISCORD_MANAGED_ROLE.ROLE_KEY,
                DISCORD_MANAGED_ROLE.ROLE_ID,
                DISCORD_MANAGED_ROLE.PENDING_NAME)
            .from(DISCORD_MANAGED_ROLE)
            .where(DISCORD_MANAGED_ROLE.GUILD_ID.eq(guild))
            .fetchMap(
                row -> row.value1(),
                row -> new StoredRole(Optional.ofNullable(row.value2()), row.value3())));
  }

  public CompletableFuture<StoredRole> reserveRole(String guild, String key) {
    return database.write(dsl -> {
      var pendingName = "Storm pending " + UUID.randomUUID();
      dsl.insertInto(DISCORD_MANAGED_ROLE)
          .set(DISCORD_MANAGED_ROLE.GUILD_ID, guild)
          .set(DISCORD_MANAGED_ROLE.ROLE_KEY, key)
          .set(DISCORD_MANAGED_ROLE.PENDING_NAME, pendingName)
          .execute();
      return new StoredRole(Optional.empty(), pendingName);
    });
  }

  public CompletableFuture<Integer> saveRole(String guild, String key, String id) {
    return database.write(dsl ->
        dsl.update(DISCORD_MANAGED_ROLE)
            .set(DISCORD_MANAGED_ROLE.ROLE_ID, id)
            .where(
                DISCORD_MANAGED_ROLE.GUILD_ID.eq(guild).and(DISCORD_MANAGED_ROLE.ROLE_KEY.eq(key)))
            .execute());
  }

  public CompletableFuture<Integer> forgetRole(String guild, String key) {
    return database.write(dsl ->
        dsl.deleteFrom(DISCORD_MANAGED_ROLE)
            .where(
                DISCORD_MANAGED_ROLE.GUILD_ID.eq(guild).and(DISCORD_MANAGED_ROLE.ROLE_KEY.eq(key)))
            .execute());
  }

  public CompletableFuture<Set<Long>> members(String guild) {
    return database.read(dsl ->
        dsl
            .select(DISCORD_MANAGED_MEMBER.USER_ID)
            .from(DISCORD_MANAGED_MEMBER)
            .where(DISCORD_MANAGED_MEMBER.GUILD_ID.eq(guild))
            .fetch(DISCORD_MANAGED_MEMBER.USER_ID)
            .stream()
            .map(Long::parseLong)
            .collect(Collectors.toUnmodifiableSet()));
  }

  public CompletableFuture<Integer> trackMember(String guild, long user) {
    return database.write(dsl ->
        dsl.insertInto(DISCORD_MANAGED_MEMBER)
            .set(DISCORD_MANAGED_MEMBER.GUILD_ID, guild)
            .set(DISCORD_MANAGED_MEMBER.USER_ID, Long.toString(user))
            .onConflictDoNothing()
            .execute());
  }

  public CompletableFuture<Integer> forgetMember(String guild, long user) {
    return database.write(dsl ->
        dsl.deleteFrom(DISCORD_MANAGED_MEMBER)
            .where(
                DISCORD_MANAGED_MEMBER
                    .GUILD_ID
                    .eq(guild)
                    .and(DISCORD_MANAGED_MEMBER.USER_ID.eq(Long.toString(user))))
            .execute());
  }
}
