package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.Recap;
import com.shepherdjerred.thestorm.towns.app.LandReceipt;
import com.shepherdjerred.thestorm.towns.app.TownEvents;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.town.LandEdit;
import java.util.Optional;
import java.util.UUID;

/** Publish committed notices even on servers without a live map. Never copy a staff reason. */
public final class RecapEvents implements TownEvents {
  private final Services services;
  private final TownsState state;
  private final TownEvents delegate;

  public RecapEvents(Services services, TownsState state, TownEvents delegate) {
    this.services = services;
    this.state = state;
    this.delegate = delegate;
    services.provide(Recap.Audience.class, this::eligible);
  }

  private boolean eligible(UUID player, UUID town, boolean leaders, Optional<UUID> nation) {
    if (nation.isEmpty())
      return leaders ? state.manages(player, town) : state.isMember(player, town);
    var book = state.land().nations();
    if (leaders) {
      return state.town(town).filter(held -> held.owner().equals(player)).isPresent()
          && book.invitations(town).stream()
              .anyMatch(invite -> nation.orElseThrow().equals(invite.id()));
    }
    return state.isMember(player, town)
        && book.of(town).filter(group -> nation.orElseThrow().equals(group.id())).isPresent();
  }

  @Override
  public void landAccessChanged(LandReceipt receipt) {
    delegate.landAccessChanged(receipt);
    var town = state.town(receipt.town());
    if (town.isEmpty()) return;
    services
        .find(Recap.class)
        .ifPresent(recap ->
            recap.town(
                new Recap.TownUpdate(
                    receipt.town(),
                    new Recap.Change(
                        receipt.actor(),
                        receipt.target(),
                        receipt.kind().name(),
                        receipt.expires()),
                    receipt.scope() == LandReceipt.Kind.HOME
                        ? java.util.Set.of()
                        : town.orElseThrow().members().keySet())));
  }

  @Override
  public void leadershipChanged(UUID town, UUID actor, Decision decision) {
    delegate.leadershipChanged(town, actor, decision);
    services
        .find(Recap.class)
        .ifPresent(recap -> {
          var leaders =
              state.town(town).orElseThrow().members().keySet().stream()
                  .filter(player -> state.manages(player, town))
                  .collect(java.util.stream.Collectors.toUnmodifiableSet());
          recap.town(
              new Recap.TownUpdate(
                  town,
                  new Recap.Change(actor, actor, decision.name(), Optional.empty()),
                  leaders));
        });
  }

  @Override
  public void nationChanged(LandEdit.Diplomacy edit) {
    delegate.nationChanged(edit);
    services.find(Recap.class).ifPresent(recap -> announce(recap, edit));
  }

  private void announce(Recap recap, LandEdit.Diplomacy edit) {
    var source = state.town(edit.town()).orElseThrow();
    var change = new Recap.Change(edit.actor(), edit.actor(), "NATION", Optional.empty());
    var nation = edit.affected();
    if (edit.action() == LandEdit.Action.INVITE) {
      var prior = edit.before().orElseThrow().invited();
      var story = new Recap.Nation(nation.id(), nation.name(), source.name(), true);
      for (var id : nation.invited()) {
        if (prior.contains(id)) continue;
        var mayor = state.town(id).orElseThrow().owner();
        recap.town(new Recap.TownUpdate(id, change, java.util.Set.of(mayor), Optional.of(story)));
      }
      return;
    }
    if (edit.action() == LandEdit.Action.JOIN) {
      var story = new Recap.Nation(nation.id(), nation.name(), source.name(), false);
      for (var id : nation.towns()) {
        var members = state.town(id).orElseThrow().members().keySet();
        recap.town(new Recap.TownUpdate(id, change, members, Optional.of(story)));
      }
      return;
    }
    recap.town(new Recap.TownUpdate(edit.town(), change, source.members().keySet()));
  }

  @Override
  public void landChanged(UUID town) {
    delegate.landChanged(town);
  }

  @Override
  public void removed(UUID town) {
    delegate.removed(town);
  }

  @Override
  public void reloaded() {
    delegate.reloaded();
  }
}
