package com.shepherdjerred.thestorm.skills.adapter.db;

import static com.shepherdjerred.thestorm.skills.adapter.db.generated.Tables.SKILLS_LOADOUT;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.skills.app.SkillLoadoutStore;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import com.shepherdjerred.thestorm.skills.domain.SkillLoadout;
import java.time.InstantSource;
import java.util.EnumMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** jOOQ-backed persistence for per-skill active ability and specialization loadouts. */
public final class JooqSkillLoadoutStore implements SkillLoadoutStore {

  private final StormDatabase database;
  private final InstantSource clock;

  public JooqSkillLoadoutStore(StormDatabase database, InstantSource clock) {
    this.database = database;
    this.clock = clock;
  }

  @Override
  public CompletableFuture<SkillLoadout> get(UUID playerId, Skill skill) {
    var id = playerId.toString();
    return database.read(dsl ->
        dsl.select(
                SKILLS_LOADOUT.EQUIPPED_ACTIVE,
                SKILLS_LOADOUT.SPEC_TIER1,
                SKILLS_LOADOUT.SPEC_TIER2)
            .from(SKILLS_LOADOUT)
            .where(SKILLS_LOADOUT.PLAYER_ID.eq(id), SKILLS_LOADOUT.SKILL.eq(skill.name()))
            .fetchOptional(row -> new SkillLoadout(row.value1(), row.value2(), row.value3()))
            .orElseGet(SkillLoadout::empty));
  }

  @Override
  public CompletableFuture<Map<Skill, SkillLoadout>> getAll(UUID playerId) {
    var id = playerId.toString();
    return database.read(dsl -> {
      var loadouts = new EnumMap<Skill, SkillLoadout>(Skill.class);
      dsl.select(
              SKILLS_LOADOUT.SKILL,
              SKILLS_LOADOUT.EQUIPPED_ACTIVE,
              SKILLS_LOADOUT.SPEC_TIER1,
              SKILLS_LOADOUT.SPEC_TIER2)
          .from(SKILLS_LOADOUT)
          .where(SKILLS_LOADOUT.PLAYER_ID.eq(id))
          .fetch(row -> {
            loadouts.put(
                Skill.valueOf(row.value1()),
                new SkillLoadout(row.value2(), row.value3(), row.value4()));
            return row.value1();
          });
      return Map.copyOf(loadouts);
    });
  }

  @Override
  public CompletableFuture<SkillLoadout> save(UUID playerId, Skill skill, SkillLoadout loadout) {
    var id = playerId.toString();
    var updatedAt = clock.instant().toString();
    return database.write(dsl -> {
      JooqSkillLevels.ensurePlayerRow(dsl, id);
      dsl.insertInto(SKILLS_LOADOUT)
          .set(SKILLS_LOADOUT.PLAYER_ID, id)
          .set(SKILLS_LOADOUT.SKILL, skill.name())
          .set(SKILLS_LOADOUT.EQUIPPED_ACTIVE, loadout.equippedActive())
          .set(SKILLS_LOADOUT.SPEC_TIER1, loadout.specTier1())
          .set(SKILLS_LOADOUT.SPEC_TIER2, loadout.specTier2())
          .set(SKILLS_LOADOUT.UPDATED_AT, updatedAt)
          .onConflict(SKILLS_LOADOUT.PLAYER_ID, SKILLS_LOADOUT.SKILL)
          .doUpdate()
          .set(SKILLS_LOADOUT.EQUIPPED_ACTIVE, loadout.equippedActive())
          .set(SKILLS_LOADOUT.SPEC_TIER1, loadout.specTier1())
          .set(SKILLS_LOADOUT.SPEC_TIER2, loadout.specTier2())
          .set(SKILLS_LOADOUT.UPDATED_AT, updatedAt)
          .execute();
      return loadout;
    });
  }
}
