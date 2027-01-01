package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsConfig;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Actor;
import com.shepherdjerred.thestorm.towns.domain.protection.ProtectionEngine;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;

final class SpawnRegionsTest {

  private static final Act CHEST = new Act(Action.OPEN_CONTAINER, Subject.CONTAINER);

  private final TownsState state = new TownsState(new RegionIndex(List.of()));
  private ServerMock server;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    server.addSimpleWorld("frontier");
    server.addSimpleWorld("settlement");
    var config =
        ConfigFiles.load(
            Path.of("../../../server/owned/plugins/TheStorm/towns.yml"), TownsConfig.class);
    var regions = new SpawnRegions(server, state, config, new PlaceRegions(List.of()));
    assertThat(regions).isNotNull();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  @Test
  void anArrivalAreaKeepsItsDoorsPublicButNotItsChestsOrBeds() {
    assertThat(visitorMay("frontier", new Act(Action.INTERACT, Subject.DOOR))).isTrue();
    assertThat(visitorMay("frontier", CHEST)).isFalse();
    assertThat(visitorMay("frontier", new Act(Action.INTERACT, Subject.BED))).isFalse();
  }

  @Test
  void anArenaAroundItsWorldSpawnKeepsItsLootChests() {
    assertThat(visitorMay("settlement", CHEST)).isTrue();
  }

  private boolean visitorMay(String world, Act act) {
    var spawn = java.util.Objects.requireNonNull(server.getWorld(world)).getSpawnLocation();
    var land = state.landAt(world, spawn.getBlockX(), spawn.getBlockY(), spawn.getBlockZ());
    return new ProtectionEngine(state, ignored -> true)
        .decide(Actor.player(UUID.randomUUID()), act, land)
        .isAllowed();
  }
}
