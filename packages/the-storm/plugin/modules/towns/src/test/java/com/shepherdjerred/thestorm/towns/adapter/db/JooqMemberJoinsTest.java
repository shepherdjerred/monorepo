package com.shepherdjerred.thestorm.towns.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.NationEntry;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.Resident;
import com.shepherdjerred.thestorm.towns.app.TownAnalyticsRead.Roster;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqMemberJoinsTest {

  private static final Instant FOUNDED = Instant.parse("2027-01-02T12:00:00Z");
  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final UUID CAROL = new UUID(0, 3);
  private static final UUID TOWN_ID = new UUID(1, 1);
  private static final UUID OTHER_ID = new UUID(1, 2);

  @TempDir Path directory;

  private Instant now = FOUNDED;
  private StormDatabase database;
  private JooqTownsStore store;
  private JooqTownAnalyticsRead read;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("joins.db"));
    database.migrate("towns", JooqMemberJoinsTest.class.getClassLoader());
    store = new JooqTownsStore(database, () -> now);
    read = new JooqTownAnalyticsRead(database, () -> now);
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(30, TimeUnit.SECONDS);
  }

  private Roster roster() throws Exception {
    return await(read.roster());
  }

  @Test
  void recordingBeginsWithTheMigration() throws Exception {
    assertThat(roster().joinsSince())
        .isBetween(
            InstantSource.system().instant().minus(Duration.ofMinutes(5)),
            InstantSource.system().instant());
  }

  @Test
  void joinTimesStayWithMembersWhoStayAndRestartWhenTheyMove() throws Exception {
    var town = Town.found(TOWN_ID, "Riverdale", FOUNDED, ALICE);
    await(store.createTown(town));

    now = FOUNDED.plusSeconds(60);
    town = town.withMember(BOB, TownRole.MEMBER);
    await(store.saveTown(town));

    now = FOUNDED.plusSeconds(120);
    town = town.withMember(BOB, TownRole.ASSISTANT);
    await(store.saveTown(town));

    assertThat(roster().settlements().getFirst().members())
        .containsExactly(
            new Resident(ALICE, "owner", FOUNDED),
            new Resident(BOB, "assistant", FOUNDED.plusSeconds(60)));

    var other = Town.found(OTHER_ID, "Hillside", now, CAROL);
    await(store.createTown(other));
    now = FOUNDED.plusSeconds(180);
    await(store.saveDeparture(town.withoutMember(BOB), BOB));
    await(store.saveTown(other.withMember(BOB, TownRole.MEMBER)));

    assertThat(roster().settlements())
        .flatExtracting(settlement -> settlement.members())
        .containsExactly(
            new Resident(ALICE, "owner", FOUNDED),
            new Resident(BOB, "member", FOUNDED.plusSeconds(180)),
            new Resident(CAROL, "owner", FOUNDED.plusSeconds(120)));
  }

  @Test
  void membersFromBeforeRecordingKeepNoJoinTimeWhenTheirTownIsSaved() throws Exception {
    var town = Town.found(TOWN_ID, "Riverdale", FOUNDED, ALICE);
    await(store.createTown(town));
    await(database.write(dsl -> dsl.execute("UPDATE towns_member SET joined_at = NULL")));

    await(store.saveTown(town.withMember(BOB, TownRole.MEMBER)));

    assertThat(roster().settlements().getFirst().members())
        .containsExactly(new Resident(ALICE, "owner", null), new Resident(BOB, "member", FOUNDED));
  }

  @Test
  void rosterListsNationTownsButNotInvitations() throws Exception {
    await(store.createTown(Town.found(TOWN_ID, "Riverdale", FOUNDED, ALICE)));
    await(store.createTown(Town.found(OTHER_ID, "Hillside", FOUNDED, CAROL)));
    var nation = new UUID(2, 1).toString();
    await(
        database.write(dsl -> {
          dsl.execute(
              "INSERT INTO towns_nation (id, name, lead) VALUES (?, 'League', ?)",
              nation,
              TOWN_ID.toString());
          dsl.execute("INSERT INTO towns_nation_link VALUES (?, ?, 1)", nation, TOWN_ID.toString());
          return dsl.execute(
              "INSERT INTO towns_nation_link VALUES (?, ?, 0)", nation, OTHER_ID.toString());
        }));

    assertThat(roster().nations())
        .containsExactly(new NationEntry(new UUID(2, 1), "League", TOWN_ID, List.of(TOWN_ID)));
  }
}
