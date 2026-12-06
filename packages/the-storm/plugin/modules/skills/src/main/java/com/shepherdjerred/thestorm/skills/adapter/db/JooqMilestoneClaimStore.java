package com.shepherdjerred.thestorm.skills.adapter.db;

import static com.shepherdjerred.thestorm.skills.adapter.db.generated.Tables.SKILLS_MILESTONE_CLAIM;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.skills.app.MilestoneClaimStore;
import com.shepherdjerred.thestorm.skills.domain.MilestoneClaim;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** jOOQ-backed persistence for awarded and claimed skill milestones. */
public final class JooqMilestoneClaimStore implements MilestoneClaimStore {

  private final StormDatabase database;
  private final InstantSource clock;

  public JooqMilestoneClaimStore(StormDatabase database, InstantSource clock) {
    this.database = database;
    this.clock = clock;
  }

  @Override
  public CompletableFuture<List<MilestoneClaim>> list(UUID playerId) {
    var id = playerId.toString();
    return database.read(dsl ->
        List.copyOf(
            dsl.select(
                    SKILLS_MILESTONE_CLAIM.MILESTONE_KEY,
                    SKILLS_MILESTONE_CLAIM.AWARDED_AT,
                    SKILLS_MILESTONE_CLAIM.CLAIMED_AT)
                .from(SKILLS_MILESTONE_CLAIM)
                .where(SKILLS_MILESTONE_CLAIM.PLAYER_ID.eq(id))
                .orderBy(
                    SKILLS_MILESTONE_CLAIM.AWARDED_AT.asc(),
                    SKILLS_MILESTONE_CLAIM.MILESTONE_KEY.asc())
                .fetch(row ->
                    new MilestoneClaim(
                        row.value1(),
                        Instant.parse(row.value2()),
                        row.value3() == null ? null : Instant.parse(row.value3())))));
  }

  @Override
  public CompletableFuture<Optional<MilestoneClaim>> get(UUID playerId, String milestoneKey) {
    var id = playerId.toString();
    return database.read(dsl ->
        dsl.select(
                SKILLS_MILESTONE_CLAIM.MILESTONE_KEY,
                SKILLS_MILESTONE_CLAIM.AWARDED_AT,
                SKILLS_MILESTONE_CLAIM.CLAIMED_AT)
            .from(SKILLS_MILESTONE_CLAIM)
            .where(
                SKILLS_MILESTONE_CLAIM.PLAYER_ID.eq(id),
                SKILLS_MILESTONE_CLAIM.MILESTONE_KEY.eq(milestoneKey))
            .fetchOptional(row ->
                new MilestoneClaim(
                    row.value1(),
                    Instant.parse(row.value2()),
                    row.value3() == null ? null : Instant.parse(row.value3()))));
  }

  @Override
  public CompletableFuture<Boolean> award(UUID playerId, String milestoneKey) {
    if (milestoneKey.isBlank()) {
      throw new IllegalArgumentException("milestoneKey must not be blank");
    }
    var id = playerId.toString();
    var awardedAt = clock.instant().toString();
    return database.write(dsl -> {
      JooqSkillLevels.ensurePlayerRow(dsl, id);
      return dsl.insertInto(SKILLS_MILESTONE_CLAIM)
              .set(SKILLS_MILESTONE_CLAIM.PLAYER_ID, id)
              .set(SKILLS_MILESTONE_CLAIM.MILESTONE_KEY, milestoneKey)
              .set(SKILLS_MILESTONE_CLAIM.AWARDED_AT, awardedAt)
              .onConflictDoNothing()
              .execute()
          > 0;
    });
  }

  @Override
  public CompletableFuture<Boolean> markClaimed(UUID playerId, String milestoneKey) {
    var id = playerId.toString();
    var claimedAt = clock.instant().toString();
    return database.write(dsl ->
        dsl.update(SKILLS_MILESTONE_CLAIM)
                .set(SKILLS_MILESTONE_CLAIM.CLAIMED_AT, claimedAt)
                .where(
                    SKILLS_MILESTONE_CLAIM.PLAYER_ID.eq(id),
                    SKILLS_MILESTONE_CLAIM.MILESTONE_KEY.eq(milestoneKey),
                    SKILLS_MILESTONE_CLAIM.CLAIMED_AT.isNull())
                .execute()
            > 0);
  }
}
