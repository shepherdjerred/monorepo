package com.shepherdjerred.thestorm.skills.adapter.db;

import static com.shepherdjerred.thestorm.skills.adapter.db.generated.Tables.SKILLS_EXPERIENCE;
import static com.shepherdjerred.thestorm.skills.adapter.db.generated.Tables.SKILLS_LOADOUT;
import static com.shepherdjerred.thestorm.skills.adapter.db.generated.Tables.SKILLS_PLAYER;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.skills.app.SkillStatsRead;
import com.shepherdjerred.thestorm.skills.domain.Experience;
import com.shepherdjerred.thestorm.skills.domain.Skill;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;

/** {@link SkillStatsRead} over the skills SQLite tables. */
public final class JooqSkillStatsRead implements SkillStatsRead {

  private final StormDatabase database;

  public JooqSkillStatsRead(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<List<RecordedName>> recordedNames() {
    return database.read(dsl ->
        dsl.select(SKILLS_PLAYER.PLAYER_ID, SKILLS_PLAYER.LAST_NAME)
            .from(SKILLS_PLAYER)
            .fetch(row -> new RecordedName(UUID.fromString(row.value1()), row.value2(), null)));
  }

  @Override
  public CompletableFuture<DetailedSkillProgress> detailedProgress(UUID player) {
    return database.read(dsl -> readDetailed(dsl, player.toString()));
  }

  @Override
  public CompletableFuture<Set<UUID>> knownPlayers() {
    return database.read(dsl ->
        Set.copyOf(
            dsl.select(SKILLS_PLAYER.PLAYER_ID)
                .from(SKILLS_PLAYER)
                .fetchSet(row -> UUID.fromString(row.value1()))));
  }

  @Override
  public CompletableFuture<List<PlayerSpecializations>> specializations() {
    return database.read(JooqSkillStatsRead::readSpecializations);
  }

  private static List<PlayerSpecializations> readSpecializations(DSLContext dsl) {
    var players = new LinkedHashMap<UUID, List<Specialization>>();
    dsl.select(
            SKILLS_LOADOUT.PLAYER_ID,
            SKILLS_LOADOUT.SKILL,
            SKILLS_LOADOUT.SPEC_TIER1,
            SKILLS_LOADOUT.SPEC_TIER2)
        .from(SKILLS_LOADOUT)
        .orderBy(SKILLS_LOADOUT.PLAYER_ID, SKILLS_LOADOUT.SKILL)
        .forEach(row -> {
          var choices =
              players.computeIfAbsent(UUID.fromString(row.value1()), id -> new ArrayList<>());
          if (row.value3() != null || row.value4() != null) {
            var skill = Skill.valueOf(row.value2()).name().toLowerCase(Locale.ROOT);
            choices.add(new Specialization(skill, row.value3(), row.value4()));
          }
        });
    return players.entrySet().stream()
        .map(entry -> new PlayerSpecializations(entry.getKey(), entry.getValue()))
        .toList();
  }

  private static DetailedSkillProgress readDetailed(DSLContext dsl, String id) {
    var storedXp = new EnumMap<Skill, Long>(Skill.class);
    dsl.select(SKILLS_EXPERIENCE.SKILL, SKILLS_EXPERIENCE.EXPERIENCE)
        .from(SKILLS_EXPERIENCE)
        .where(SKILLS_EXPERIENCE.PLAYER_ID.eq(id))
        .forEach(row -> storedXp.put(Skill.valueOf(row.value1()), row.value2()));
    var levels = new LinkedHashMap<String, Integer>();
    var experience = new LinkedHashMap<String, Long>();
    var powerLevel = 0;
    for (var skill : Skill.values()) {
      var key = skill.name().toLowerCase(Locale.ROOT);
      var xp = storedXp.getOrDefault(skill, 0L);
      var level = Experience.level(xp);
      levels.put(key, level);
      experience.put(key, xp);
      powerLevel += level;
    }
    return new DetailedSkillProgress(powerLevel, levels, experience);
  }
}
