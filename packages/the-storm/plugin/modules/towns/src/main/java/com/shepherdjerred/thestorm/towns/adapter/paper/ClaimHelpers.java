package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.shepherdjerred.thestorm.towns.adapter.paper.LandPrompt.action;

import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.dialog.DialogText;
import com.shepherdjerred.thestorm.core.ui.dialog.Dialogs;
import com.shepherdjerred.thestorm.core.ui.dialog.TextField;
import com.shepherdjerred.thestorm.towns.app.LandReceipt;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/**
 * A one-chunk invitation or a read-only check. The actor, claim and grant revision are fixed at
 * review.
 */
final class ClaimHelpers {
  private final TownService service;
  private final TownsState state;
  private final TownCommands commands;
  private final Names names;
  private final LandPrompt prompt;
  private final Consumer<Player> back;

  ClaimHelpers(
      TownService service, TownCommands commands, LandPrompt prompt, Consumer<Player> back) {
    this.service = service;
    this.state = service.settling().state();
    this.commands = commands;
    this.names = commands.parts().members().names();
    this.prompt = prompt;
    this.back = back;
  }

  private record Scope(
      UUID actor,
      Claim claim,
      boolean inspect,
      com.shepherdjerred.thestorm.towns.domain.town.TownCharter charter) {}

  private record Selection(Scope scope, PlayerRef target, Optional<LandReceipt> previous) {}

  private Instant now() {
    return service.settling().clocks().time().instant();
  }

  private boolean current(Player player, Scope scope) {
    var claim = scope.claim();
    return player.isOnline()
        && player.getUniqueId().equals(scope.actor())
        && state.isMember(scope.actor(), claim.townId())
        && (scope.inspect() || claim.resident().filter(scope.actor()::equals).isPresent())
        && commands.landHere(player)
            instanceof com.shepherdjerred.thestorm.towns.domain.land.Land.TownLand(var held)
        && held.equals(claim)
        && scope.charter().equals(state.charter(claim.townId()));
  }

  private static void stale(Player player) {
    player.sendMessage(Notices.error(TownsCopy.accessStale()));
  }

  void open(Player player, Claim claim, boolean inspect) {
    var scope = new Scope(player.getUniqueId(), claim, inspect, state.charter(claim.townId()));
    if (!current(player, scope)) {
      stale(player);
      return;
    }
    var rows = new ArrayList<Screen.Action>();
    if (inspect)
      rows.add(
          action(
              "visitor",
              Material.SPYGLASS,
              TownsCopy.visitorTest(),
              p -> inspect(p, scope, Optional.empty())));
    rows.add(
        action("name", Material.WRITABLE_BOOK, TownsCopy.peopleSearch(), p -> search(p, scope)));
    var friends =
        prompt
            .context()
            .orElseThrow()
            .services()
            .find(Friends.class)
            .map(f -> f.friendsOf(scope.actor()))
            .orElseGet(Set::of);
    player.getServer().getOnlinePlayers().stream()
        .filter(
            p -> !p.getUniqueId().equals(scope.actor()) && PlayerVisibility.visibleTo(player, p))
        .map(p -> new PlayerRef(p.getUniqueId(), p.getName()))
        .sorted(
            Comparator.comparing((PlayerRef ref) -> !friends.contains(ref.id()))
                .thenComparing(PlayerRef::name))
        .forEachOrdered(ref ->
            rows.add(
                action(
                    ref.id().toString(),
                    Material.PLAYER_HEAD,
                    ref.name(),
                    p -> select(p, scope, ref))));
    rows.add(action("back", Material.ARROW, TownsCopy.landBack(), back));
    prompt.show(
        player,
        inspect ? TownsCopy.visitorTitle() : TownsCopy.helperTitle(),
        inspect ? TownsCopy.visitorHint() : TownsCopy.helperHint(),
        rows);
  }

  private void search(Player player, Scope scope) {
    var dialogs =
        new Dialogs(
            names.server(),
            commands.parts().runtime().scheduler(),
            java.time.Duration.ofMinutes(2));
    dialogs.text(
        player,
        new DialogText(TownsCopy.peopleSearch(), TownsCopy.peopleLookup(), TownsCopy.landShow()),
        new TextField(TownsCopy.settingsTrustPlayer(), "", 36),
        raw -> names.resolve(player, raw.strip(), ref -> select(player, scope, ref)));
  }

  private void inspect(Player player, Scope scope, Optional<PlayerRef> target) {
    if (!current(player, scope)) {
      stale(player);
      return;
    }
    var visitor = commands.parts().visitors();
    prompt.show(
        player,
        target.map(PlayerRef::name).orElseGet(TownsCopy::visitorTitle),
        visitor.describe(player, target),
        List.of(action("back", Material.ARROW, TownsCopy.landBack(), back)));
  }

  private Optional<LandReceipt> receipt(Claim claim, UUID target) {
    return state
        .land()
        .grants()
        .get(
            new LandReceipt.Key(
                claim.townId(), target, LandReceipt.Kind.HOME, Optional.of(claim.chunk())));
  }

  private void select(Player player, Scope scope, PlayerRef target) {
    if (!current(player, scope)
        || (PlayerVisibility.hidden(target.id()) && !player.hasPermission(PlayerVisibility.SEE))) {
      stale(player);
      return;
    }
    if (scope.inspect()) {
      inspect(player, scope, Optional.of(target));
      return;
    }
    if (scope.actor().equals(target.id())) {
      stale(player);
      return;
    }
    var claim = scope.claim();
    duration(player, new Selection(scope, target, receipt(claim, target.id())));
  }

  private void duration(Player player, Selection selected) {
    var claim = selected.scope().claim();
    var target = selected.target();
    var rows = new ArrayList<Screen.Action>();
    var trusted = claim.trusted().contains(target.id());
    boolean active = trusted && selected.previous().map(r -> r.active(now())).orElse(true);
    if (!active || selected.previous().flatMap(LandReceipt::expires).isPresent()) {
      for (var time : List.of("30m", "2h", "24h")) {
        if (!active || later(selected, time))
          rows.add(
              action(
                  time, Material.CLOCK, time, p -> review(p, selected, Optional.of(time), true)));
      }
    }
    if (!active)
      rows.add(
          action(
              "forever",
              Material.BOOK,
              TownsCopy.accessForever(),
              p -> review(p, selected, Optional.empty(), true)));
    if (active)
      rows.add(
          action(
              "remove",
              Material.SHEARS,
              TownsCopy.peopleRemove(),
              p -> review(p, selected, Optional.empty(), false)));
    rows.add(action("back", Material.ARROW, TownsCopy.landBack(), p -> open(p, claim, false)));
    var body =
        active
            ? TownsCopy.helperCurrent(
                selected
                    .previous()
                    .flatMap(LandReceipt::expires)
                    .map(Instant::toString)
                    .orElseGet(TownsCopy::accessForever))
            : TownsCopy.helperHint();
    prompt.show(player, TownsCopy.peopleDuration(target.name()), body, rows);
  }

  private boolean later(Selection selected, String time) {
    return selected
        .previous()
        .flatMap(LandReceipt::expires)
        .orElseThrow()
        .isBefore(now().plus(java.util.Objects.requireNonNull(LandAccessCommands.TIMES.get(time))));
  }

  private boolean valid(Player player, Selection selected) {
    return current(player, selected.scope())
        && selected.previous().equals(receipt(selected.scope().claim(), selected.target().id()));
  }

  private void review(Player player, Selection selected, Optional<String> time, boolean grant) {
    if (!valid(player, selected)) {
      stale(player);
      return;
    }
    var ref = selected.target();
    var scope = selected.scope();
    var chunk = scope.claim().chunk();
    var location = TownsCopy.landHere(chunk.world(), chunk.x(), chunk.z());
    var question =
        grant
            ? TownsCopy.helperReview(ref.name(), time.orElseGet(TownsCopy::accessForever))
            : TownsCopy.peopleReviewRemove(ref.name());
    var deadline = now().plusSeconds(30);
    prompt.confirm(
        player,
        location + "\n" + question,
        p -> {
          if (!now().isBefore(deadline) || !valid(p, selected)) {
            stale(p);
            return;
          }
          if (time.isPresent()) commands.timedTrust(p, chunk, ref, time.orElseThrow());
          else {
            var _ = commands.trust(p, chunk, ref, grant);
          }
        },
        p -> open(p, scope.claim(), false));
  }
}
