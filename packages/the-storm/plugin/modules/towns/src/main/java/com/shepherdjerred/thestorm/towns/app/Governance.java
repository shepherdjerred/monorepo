package com.shepherdjerred.thestorm.towns.app;

import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit;
import com.shepherdjerred.thestorm.towns.domain.town.LandZone;
import com.shepherdjerred.thestorm.towns.domain.town.TownCharter;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.util.Set;
import java.util.UUID;

/** Reviewed town rules and home designations. Commands and menus share the same checks. */
public final class Governance {
  private final Settling settling;
  private final TownsState state;

  public Governance(Settling settling) {
    this.settling = settling;
    this.state = settling.state();
  }

  public enum Problem {
    MAYOR,
    LEADER,
    SHARED_ONLY,
    UNCHANGED,
    STALE,
    BUSY
  }

  public Result<LandEdit, Problem> settings(UUID actor, TownCharter desired) {
    var town = state.townOf(actor);
    if (town.isEmpty()
        || town.orElseThrow().isCamp()
        || town.orElseThrow().roleOf(actor).orElseThrow() != TownRole.OWNER)
      return Result.err(Problem.MAYOR);
    var id = town.orElseThrow().id();
    var before = state.charter(id);
    if (desired.equals(before)) return Result.err(Problem.UNCHANGED);
    return Result.ok(new LandEdit.Settings(id, before, desired));
  }

  public Result<LandEdit, Problem> zone(UUID actor, ChunkPos chunk, LandZone desired) {
    var town = state.townOf(actor);
    if (town.isEmpty()
        || town.orElseThrow().isCamp()
        || !state.manages(actor, town.orElseThrow().id())) return Result.err(Problem.LEADER);
    var id = town.orElseThrow().id();
    if (state.claimAt(chunk).filter(c -> c.townId().equals(id) && c.resident().isEmpty()).isEmpty())
      return Result.err(Problem.SHARED_ONLY);
    var before = state.zone(chunk);
    if (desired == before) return Result.err(Problem.UNCHANGED);
    return Result.ok(new LandEdit.Zone(id, chunk, before, desired));
  }

  public Result<Change<LandEdit>, Problem> confirm(UUID actor, LandEdit shown) {
    Result<LandEdit, Problem> fresh =
        switch (shown) {
          case LandEdit.Diplomacy ignored -> Result.err(Problem.STALE);
          case LandEdit.Zone z -> zone(actor, z.chunk(), z.after());
          case LandEdit.Settings s -> settings(actor, s.after());
        };
    if (!fresh.equals(Result.ok(shown))) return Result.err(Problem.STALE);
    Set<ChunkPos> chunks = shown instanceof LandEdit.Zone z ? Set.of(z.chunk()) : Set.of();
    var busy = Settling.Busy.of(state.town(shown.town()).orElseThrow(), chunks);
    if (settling.isBusy(busy)) return Result.err(Problem.BUSY);
    return Result.ok(
        settling.persist(
            shown,
            settling.store().editLand(shown),
            busy,
            () -> {
              state.land().apply(shown);
              var decision =
                  shown instanceof LandEdit.Zone
                      ? TownEvents.Decision.HOME_ZONE
                      : TownEvents.Decision.TOWN_RULES;
              settling.events().leadershipChanged(shown.town(), actor, decision);
            }));
  }
}
