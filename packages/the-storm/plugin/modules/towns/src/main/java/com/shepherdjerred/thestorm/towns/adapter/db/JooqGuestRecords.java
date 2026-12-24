package com.shepherdjerred.thestorm.towns.adapter.db;

import com.shepherdjerred.thestorm.towns.app.TownsStore;
import com.shepherdjerred.thestorm.towns.domain.town.GuestPass;
import com.shepherdjerred.thestorm.towns.domain.town.TownAlliance;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import org.jooq.DSLContext;

/** The guest pass and alliance rows of the towns store (towns V20), apart from the town rows. */
abstract class JooqGuestRecords implements TownsStore {

  /** Runs {@code work} in a write transaction. */
  abstract CompletableFuture<Void> write(Consumer<DSLContext> work);

  static List<GuestPass> passes(DSLContext dsl) {
    var passes = new java.util.ArrayList<GuestPass>();
    for (var row :
        dsl.fetch("select town_id, guest_id, granted_by, expires_at from towns_guest_pass")) {
      passes.add(
          new GuestPass(
              UUID.fromString(row.get(0, String.class)),
              UUID.fromString(row.get(1, String.class)),
              UUID.fromString(row.get(2, String.class)),
              Instant.ofEpochMilli(row.get(3, Long.class))));
    }
    return passes;
  }

  static List<TownAlliance> alliances(DSLContext dsl) {
    var alliances = new java.util.ArrayList<TownAlliance>();
    for (var row :
        dsl.fetch(
            "select first_town_id, second_town_id, requested_by_town_id, status"
                + " from towns_alliance")) {
      alliances.add(
          new TownAlliance(
              UUID.fromString(row.get(0, String.class)),
              UUID.fromString(row.get(1, String.class)),
              UUID.fromString(row.get(2, String.class)),
              TownAlliance.Status.valueOf(row.get(3, String.class))));
    }
    return alliances;
  }

  /** Deletes every pass and alliance of a town being deleted, inside that transaction. */
  static void deleteGuestRecords(DSLContext dsl, String townId) {
    dsl.execute("delete from towns_guest_pass where town_id = ?", townId);
    dsl.execute(
        "delete from towns_alliance where first_town_id = ? or second_town_id = ?", townId, townId);
  }

  @Override
  public CompletableFuture<Void> saveGuestPass(GuestPass pass) {
    return write(dsl ->
        dsl.execute(
            "insert or replace into towns_guest_pass"
                + " (town_id, guest_id, granted_by, expires_at) values (?, ?, ?, ?)",
            pass.townId().toString(),
            pass.guest().toString(),
            pass.grantedBy().toString(),
            pass.expiresAt().toEpochMilli()));
  }

  @Override
  public CompletableFuture<Void> deleteGuestPass(UUID townId, UUID guest) {
    return write(dsl ->
        dsl.execute(
            "delete from towns_guest_pass where town_id = ? and guest_id = ?",
            townId.toString(),
            guest.toString()));
  }

  @Override
  public CompletableFuture<Void> saveAlliance(TownAlliance alliance) {
    return write(dsl ->
        dsl.execute(
            "insert or replace into towns_alliance"
                + " (first_town_id, second_town_id, requested_by_town_id, status)"
                + " values (?, ?, ?, ?)",
            alliance.firstTown().toString(),
            alliance.secondTown().toString(),
            alliance.requestedByTown().toString(),
            alliance.status().name()));
  }

  @Override
  public CompletableFuture<Void> deleteAlliance(UUID firstTown, UUID secondTown) {
    return write(dsl ->
        dsl.execute(
            "delete from towns_alliance where first_town_id = ? and second_town_id = ?",
            firstTown.toString(),
            secondTown.toString()));
  }
}
