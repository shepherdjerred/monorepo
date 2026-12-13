package com.shepherdjerred.thestorm.returning.adapter.db;

import static com.shepherdjerred.thestorm.returning.adapter.db.generated.Tables.RETURNING_LEGACY_GRANTS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.returning.app.LegacyGrants;
import com.shepherdjerred.thestorm.returning.domain.LegacyGrant;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** jOOQ-backed staff legacy grants. */
public final class JooqLegacyGrants implements LegacyGrants {

  private final StormDatabase database;

  public JooqLegacyGrants(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<List<LegacyGrant>> all() {
    return database.read(dsl ->
        dsl.selectFrom(RETURNING_LEGACY_GRANTS)
            .orderBy(RETURNING_LEGACY_GRANTS.PLAYER_ID)
            .fetch(row ->
                new LegacyGrant(
                    UUID.fromString(row.getPlayerId()),
                    row.getName(),
                    Optional.ofNullable(row.getReason()),
                    row.getGrantedBy(),
                    Instant.ofEpochMilli(row.getGrantedAt()))));
  }

  @Override
  public CompletableFuture<Boolean> grant(LegacyGrant grant) {
    return database.write(dsl ->
        dsl.insertInto(RETURNING_LEGACY_GRANTS)
                .set(RETURNING_LEGACY_GRANTS.PLAYER_ID, grant.player().toString())
                .set(RETURNING_LEGACY_GRANTS.NAME, grant.name())
                .set(RETURNING_LEGACY_GRANTS.REASON, grant.reason().orElse(null))
                .set(RETURNING_LEGACY_GRANTS.GRANTED_BY, grant.grantedBy())
                .set(RETURNING_LEGACY_GRANTS.GRANTED_AT, grant.grantedAt().toEpochMilli())
                .onConflictDoNothing()
                .execute()
            == 1);
  }

  @Override
  public CompletableFuture<Boolean> revoke(UUID player) {
    return database.write(dsl ->
        dsl.deleteFrom(RETURNING_LEGACY_GRANTS)
                .where(RETURNING_LEGACY_GRANTS.PLAYER_ID.eq(player.toString()))
                .execute()
            == 1);
  }
}
