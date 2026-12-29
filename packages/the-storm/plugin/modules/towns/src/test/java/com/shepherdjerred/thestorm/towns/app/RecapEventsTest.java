package com.shepherdjerred.thestorm.towns.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Recap;
import com.shepherdjerred.thestorm.towns.adapter.paper.RecapEvents;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit;
import com.shepherdjerred.thestorm.towns.domain.town.Nation;
import com.shepherdjerred.thestorm.towns.domain.town.Town;
import com.shepherdjerred.thestorm.towns.domain.town.TownRole;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class RecapEventsTest {
  private final UUID leader = UUID.randomUUID();
  private final UUID mayor = UUID.randomUUID();
  private final UUID steward = UUID.randomUUID();
  private final UUID nationId = UUID.randomUUID();
  private final Town first = Town.found(UUID.randomUUID(), "BirchBay", Instant.EPOCH, leader);
  private final Town second =
      Town.found(UUID.randomUUID(), "Garden", Instant.EPOCH, mayor)
          .withMember(steward, TownRole.ASSISTANT);
  private final TownsState state = new TownsState(new RegionIndex(List.of()));
  private final Services services = new Services();
  private final RecapEvents events = new RecapEvents(services, state, TownEvents.NONE);

  @Test
  void changesOnlyReachLeadersWhoStillManageThisTown() {
    var resident = UUID.randomUUID();
    state.addTown(second.withMember(resident, TownRole.MEMBER));
    var inbox = new Recorder();
    services.provide(Recap.class, inbox);
    for (var action : TownEvents.Decision.values()) {
      events.leadershipChanged(second.id(), mayor, action);
      var update = inbox.delivered.getLast();
      assertThat(update.audience()).containsExactlyInAnyOrder(mayor, steward);
      assertThat(update.change().action()).isEqualTo(action.name());
      assertThat(update.change().target()).isEqualTo(mayor);
    }
    var check = services.require(Recap.Audience.class);
    assertThat(check.eligible(steward, second.id(), true, Optional.empty())).isTrue();
    state.replaceTown(second.withoutMember(steward));
    assertThat(check.eligible(steward, second.id(), true, Optional.empty())).isFalse();
  }

  @Test
  void onlyCurrentInvitedMayorSeesAnOfferAndEachMemberTownReceivesTheJoin() {
    state.addTown(first);
    state.addTown(second);
    var inbox = new Recorder();
    services.provide(Recap.class, inbox);
    var eligibility = services.require(Recap.Audience.class);
    var founder = Nation.found(nationId, "Islands", first.id());
    state
        .land()
        .apply(
            new LandEdit.Diplomacy(
                proposal(first, LandEdit.Action.CREATE), Optional.empty(), Optional.of(founder)));
    var invitation = founder.invite(second.id());
    publish(first, LandEdit.Action.INVITE, founder, invitation);
    assertThat(inbox.delivered).hasSize(1);
    assertThat(inbox.delivered.getFirst().audience()).containsExactly(mayor);
    var group = Optional.of(nationId);
    assertThat(eligibility.eligible(mayor, second.id(), true, group)).isTrue();
    assertThat(eligibility.eligible(steward, second.id(), true, group)).isFalse();
    state.replaceTown(second.transferredTo(steward, 3));
    assertThat(eligibility.eligible(mayor, second.id(), true, group)).isFalse();
    assertThat(eligibility.eligible(steward, second.id(), true, group)).isTrue();
    inbox.delivered.clear();
    var joined = invitation.join(second.id());
    publish(state.town(second.id()).orElseThrow(), LandEdit.Action.JOIN, invitation, joined);
    assertThat(eligibility.eligible(steward, second.id(), true, group)).isFalse();
    assertThat(inbox.delivered)
        .extracting(Recap.TownUpdate::town)
        .containsExactlyInAnyOrder(first.id(), second.id());
    assertThat(inbox.delivered)
        .allMatch(item -> item.nation().orElseThrow().townName().equals("Garden"));
    assertThat(eligibility.eligible(leader, first.id(), false, group)).isTrue();
    assertThat(eligibility.eligible(mayor, second.id(), false, group)).isTrue();
    state.replaceTown(state.town(second.id()).orElseThrow().withoutMember(mayor));
    assertThat(eligibility.eligible(mayor, second.id(), false, group)).isFalse();
    publish(
        state.town(second.id()).orElseThrow(),
        LandEdit.Action.LEAVE,
        joined,
        joined.without(second.id()));
    assertThat(eligibility.eligible(steward, second.id(), false, group)).isFalse();
  }

  private static LandEdit.Proposal proposal(Town town, LandEdit.Action action) {
    return new LandEdit.Proposal(town.id(), town.owner(), action, "Islands");
  }

  private void publish(Town town, LandEdit.Action action, Nation before, Nation after) {
    var edit =
        new LandEdit.Diplomacy(proposal(town, action), Optional.of(before), Optional.of(after));
    state.land().apply(edit);
    events.nationChanged(edit);
  }

  private static final class Recorder implements Recap {
    private final List<TownUpdate> delivered = new ArrayList<>();

    @Override
    public void lock(LockUpdate update) {
      throw new AssertionError();
    }

    @Override
    public void friendship(UUID actor, UUID other, boolean request) {
      throw new AssertionError();
    }

    @Override
    public void town(TownUpdate update) {
      delivered.add(update);
    }
  }
}
