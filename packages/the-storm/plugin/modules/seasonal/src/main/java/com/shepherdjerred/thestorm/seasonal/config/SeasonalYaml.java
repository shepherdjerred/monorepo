package com.shepherdjerred.thestorm.seasonal.config;

import com.fasterxml.jackson.annotation.JsonSubTypes;
import com.fasterxml.jackson.annotation.JsonTypeInfo;
import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.config.Problem;
import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.seasonal.domain.Activity;
import com.shepherdjerred.thestorm.seasonal.domain.DoorSchedule;
import com.shepherdjerred.thestorm.seasonal.domain.HuntDisplay;
import com.shepherdjerred.thestorm.seasonal.domain.Metric;
import com.shepherdjerred.thestorm.seasonal.domain.Reward;
import com.shepherdjerred.thestorm.seasonal.domain.SeasonalConfig;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;

/**
 * Strict {@code seasonal.yml} parsing. Each sealed domain type is written with a {@code type} (or,
 * for metrics, {@code source}) key naming its variant; unknown variants and keys fail.
 */
public final class SeasonalYaml {

  /** The mix-ins naming each variant of the domain's sealed types. */
  public static final Map<Class<?>, Class<?>> MIX_INS =
      Map.of(
          Activity.class, ActivityMixIn.class,
          Reward.class, RewardMixIn.class,
          DoorSchedule.class, ScheduleMixIn.class,
          HuntDisplay.class, DisplayMixIn.class,
          Metric.class, MetricMixIn.class);

  private SeasonalYaml() {}

  public static SeasonalConfig load(Path file) {
    return ConfigFiles.load(file, SeasonalConfig.class, MIX_INS);
  }

  public static Result<SeasonalConfig, List<Problem>> parse(String source, String yaml) {
    return StrictYaml.parse(source, yaml, SeasonalConfig.class, MIX_INS);
  }

  @JsonTypeInfo(use = JsonTypeInfo.Id.NAME, property = "type")
  @JsonSubTypes({
    @JsonSubTypes.Type(value = Activity.Doors.class, name = "doors"),
    @JsonSubTypes.Type(value = Activity.Hunt.class, name = "hunt"),
    @JsonSubTypes.Type(value = Activity.Goal.class, name = "goal"),
    @JsonSubTypes.Type(value = Activity.Contest.class, name = "contest"),
    @JsonSubTypes.Type(value = Activity.Drops.class, name = "drops"),
    @JsonSubTypes.Type(value = Activity.XpBoost.class, name = "xpBoost"),
    @JsonSubTypes.Type(value = Activity.Quests.class, name = "quests"),
    @JsonSubTypes.Type(value = Activity.Npc.class, name = "npc"),
    @JsonSubTypes.Type(value = Activity.Shop.class, name = "shop")
  })
  interface ActivityMixIn {}

  @JsonTypeInfo(use = JsonTypeInfo.Id.NAME, property = "type")
  @JsonSubTypes({
    @JsonSubTypes.Type(value = Reward.Item.class, name = "item"),
    @JsonSubTypes.Type(value = Reward.Crystals.class, name = "crystals"),
    @JsonSubTypes.Type(value = Reward.SpellScroll.class, name = "spellScroll"),
    @JsonSubTypes.Type(value = Reward.SpellBook.class, name = "spellBook"),
    @JsonSubTypes.Type(value = Reward.Shards.class, name = "shards"),
    @JsonSubTypes.Type(value = Reward.Tokens.class, name = "tokens"),
    @JsonSubTypes.Type(value = Reward.Title.class, name = "title")
  })
  interface RewardMixIn {}

  @JsonTypeInfo(use = JsonTypeInfo.Id.NAME, property = "type")
  @JsonSubTypes({
    @JsonSubTypes.Type(value = DoorSchedule.Daily.class, name = "daily"),
    @JsonSubTypes.Type(value = DoorSchedule.Advent.class, name = "advent")
  })
  interface ScheduleMixIn {}

  @JsonTypeInfo(use = JsonTypeInfo.Id.NAME, property = "type")
  @JsonSubTypes({
    @JsonSubTypes.Type(value = HuntDisplay.Item.class, name = "item"),
    @JsonSubTypes.Type(value = HuntDisplay.Head.class, name = "head")
  })
  interface DisplayMixIn {}

  @JsonTypeInfo(use = JsonTypeInfo.Id.NAME, property = "source")
  @JsonSubTypes({
    @JsonSubTypes.Type(value = Metric.CropsHarvested.class, name = "CROPS_HARVESTED"),
    @JsonSubTypes.Type(value = Metric.FishCaught.class, name = "FISH_CAUGHT"),
    @JsonSubTypes.Type(value = Metric.IceFishCaught.class, name = "ICE_FISH_CAUGHT"),
    @JsonSubTypes.Type(value = Metric.BlocksPlaced.class, name = "BLOCKS_PLACED"),
    @JsonSubTypes.Type(value = Metric.ItemsCrafted.class, name = "ITEMS_CRAFTED"),
    @JsonSubTypes.Type(value = Metric.MobsKilled.class, name = "MOBS_KILLED"),
    @JsonSubTypes.Type(value = Metric.HuntFinds.class, name = "HUNT_FINDS"),
    @JsonSubTypes.Type(value = Metric.QuestsCompleted.class, name = "QUESTS_COMPLETED"),
    @JsonSubTypes.Type(value = Metric.Delivered.class, name = "DELIVERED")
  })
  interface MetricMixIn {}
}
