package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.Screen.Action;
import com.shepherdjerred.thestorm.core.ui.StormScreens;
import com.shepherdjerred.thestorm.core.ui.dialog.DialogText;
import com.shepherdjerred.thestorm.core.ui.dialog.Dialogs;
import com.shepherdjerred.thestorm.core.ui.dialog.TextField;
import com.shepherdjerred.thestorm.towns.app.LandReceipt.Kind;
import com.shepherdjerred.thestorm.towns.app.TownInvitations;
import com.shepherdjerred.thestorm.towns.app.TownInvitations.Invite;
import com.shepherdjerred.thestorm.towns.app.TownInvitations.Offer;
import com.shepherdjerred.thestorm.towns.app.TownInvitations.Review;
import com.shepherdjerred.thestorm.towns.app.TownInvitations.Right;
import com.shepherdjerred.thestorm.towns.app.TownInvitations.Scope;
import com.shepherdjerred.thestorm.towns.app.TownService;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.entity.Player;

/**
 * Shared inventory and illustrated invitation flow, always bound to the selected town and grant.
 */
final class TownPeoplePanels {
  private final ModuleContext context;
  private final TownService towns;
  private final Names names;
  private final TownInvitations invitations;
  private final TownRosterPanels roster;
  private final Consumer<Player> parent;

  TownPeoplePanels(
      ModuleContext context, TownService towns, TownCommands.Parts parts, Consumer<Player> parent) {
    this.parent = parent;
    this.context = context;
    this.towns = towns;
    this.names = parts.members().names();
    invitations = new TownInvitations(towns);
    roster = new TownRosterPanels(context, towns.settling().state(), parts, this::open);
  }

  void open(Player player) {
    var actor = player.getUniqueId();
    invitations.cancel(actor);
    if (towns.settling().state().townOf(actor).isEmpty()) {
      roster.incoming(player, parent);
      return;
    }
    var current = invitations.scope(actor);
    if (current.isEmpty()) {
      stale(player);
      return;
    }
    var scope = current.orElseThrow();
    var state = towns.settling().state();
    var town = state.town(scope.town()).orElseThrow();
    var used = state.claimCount(scope.town());
    var shared = scope.shared().size();
    var body =
        TownsCopy.peopleDashboard(town.name(), town.members().size(), used, towns.maxClaims(town))
            + "\n"
            + TownsCopy.peopleLand(shared, used - shared);
    var actions = new ArrayList<Action>();
    if (scope.canInvite())
      actions.add(
          new Action(
              "visit",
              Material.FEATHER,
              Component.text(TownsCopy.peopleVisit()),
              viewer -> choose(viewer, scope, Right.VISIT)));
    if (scope.manages()) {
      actions.add(
          new Action(
              "build",
              Material.BRICKS,
              Component.text(TownsCopy.peopleBuild()),
              viewer -> choose(viewer, scope, Right.BUILD)));
      actions.add(
          new Action(
              "active",
              Material.WRITABLE_BOOK,
              Component.text(TownsCopy.peopleActive()),
              viewer -> list(viewer, scope)));
    }
    roster.append(actions, town, scope.role());
    if (!scope.canInvite()) body += "\n" + TownsCopy.peopleRestricted();
    show(player, body, actions, Optional.of(parent));
  }

  private void choose(Player actor, Scope scope, Right right) {
    if (!current(actor, scope)) return;
    var rows = new ArrayList<Action>();
    rows.add(
        new Action(
            "name",
            Material.WRITABLE_BOOK,
            Component.text(TownsCopy.peopleSearch()),
            viewer -> lookup(viewer, scope, right)));
    actor.getServer().getOnlinePlayers().stream()
        .filter(candidate -> PlayerVisibility.visibleTo(actor, candidate))
        .filter(
            candidate -> !towns.settling().state().isMember(candidate.getUniqueId(), scope.town()))
        .map(candidate -> new PlayerRef(candidate.getUniqueId(), candidate.getName()))
        .sorted(Comparator.comparing(PlayerRef::name))
        .map(ref ->
            new Action(
                ref.id().toString(),
                Material.PLAYER_HEAD,
                Component.text(ref.name()),
                viewer -> duration(viewer, scope, right, ref)))
        .forEachOrdered(rows::add);
    var command =
        right == Right.VISIT ? "/town guest <player> 2h" : "/town builder add <player> 2h";
    show(
        actor,
        description(right) + "\n" + TownsCopy.peoplePick(command),
        rows,
        Optional.of(this::open));
  }

  private void lookup(Player actor, Scope scope, Right right) {
    var dialog = new Dialogs(names.server(), context.scheduler(), java.time.Duration.ofMinutes(2));
    dialog.text(
        actor,
        new DialogText(TownsCopy.peopleSearch(), TownsCopy.peopleLookup(), TownsCopy.peopleNext()),
        new TextField(TownsCopy.settingsTrustPlayer(), "", 36),
        raw -> {
          if (raw.isBlank() || !current(actor, scope)) return;
          names.resolve(
              actor,
              raw.strip(),
              ref -> {
                if (!actor.isOnline()) return;
                if (PlayerVisibility.hidden(ref.id())
                    && !actor.hasPermission(PlayerVisibility.SEE)) {
                  stale(actor);
                  return;
                }
                duration(actor, scope, right, ref);
              });
        });
  }

  private void duration(Player actor, Scope scope, Right right, PlayerRef ref) {
    if (!current(actor, scope)) return;
    var rows = new ArrayList<Action>();
    for (var time : List.of("30m", "2h", "24h")) {
      var period =
          Optional.of(java.util.Objects.requireNonNull(LandAccessCommands.TIMES.get(time)));
      var offer = new Offer(ref, right, false, period);
      rows.add(
          new Action(
              time,
              Material.CLOCK,
              Component.text(time),
              viewer -> review(viewer, scope, offer, time)));
    }
    if (right == Right.BUILD) {
      var offer = new Offer(ref, right, false, Optional.empty());
      rows.add(
          new Action(
              "forever",
              Material.BOOK,
              Component.text(TownsCopy.accessForever()),
              viewer -> review(viewer, scope, offer, TownsCopy.accessForever())));
    }
    show(
        actor,
        TownsCopy.peopleDuration(ref.name()) + "\n" + description(right),
        rows,
        Optional.of(viewer -> choose(viewer, scope, right)));
  }

  private static String description(Right right) {
    return (right == Right.VISIT ? TownsCopy.peopleVisitor() : TownsCopy.peopleBuilder())
        + " "
        + TownsCopy.peopleBoundaries();
  }

  private void review(Player actor, Scope scope, Offer offer, String duration) {
    var result = invitations.preview(actor.getUniqueId(), scope, offer);
    if (result.isEmpty()) {
      stale(actor);
      return;
    }
    var review = result.orElseThrow();
    var name = offer.player().name();
    var town = towns.settling().state().town(scope.town()).orElseThrow().name();
    var body =
        TownsCopy.peopleReview(name, town, duration)
            + "\n"
            + (offer.remove() ? TownsCopy.peopleReviewRemove(name) : description(offer.right()));
    show(
        actor,
        body,
        List.of(
            new Action(
                "confirm",
                Material.LIME_DYE,
                Component.text(TownsCopy.peopleConfirm()),
                viewer -> confirm(viewer, review)),
            new Action(
                "cancel", Material.BARRIER, Component.text(TownsCopy.peopleCancel()), this::open)),
        Optional.empty());
  }

  private void confirm(Player actor, Review review) {
    var saved = invitations.confirm(actor.getUniqueId(), review);
    if (saved.isEmpty()) {
      stale(actor);
      return;
    }
    var _ =
        saved
            .orElseThrow()
            .whenCompleteAsync(
                (done, error) -> {
                  if (error != null) context.logger().error("Invitation change failed", error);
                  if (!actor.isOnline()) return;
                  if (error == null)
                    actor.sendMessage(
                        Notices.success(TownsCopy.peopleSaved(review.offer().player().name())));
                  else actor.sendMessage(Notices.error(TownsCopy.commonSaveFailed()));
                },
                context.scheduler().mainThread());
  }

  private void list(Player actor, Scope scope) {
    if (!current(actor, scope)) return;
    entries(
        actor,
        invitations,
        new Directory(names, context.scheduler().mainThread()),
        rows -> {
          if (!current(actor, scope)) return;
          var buttons = new ArrayList<Action>();
          rows.forEach(row ->
              buttons.add(
                  new Action(
                      "grant-" + buttons.size(),
                      Material.PAPER,
                      Component.text(row.player().name() + " · " + row.kind()),
                      viewer -> detail(viewer, scope, row))));
          show(
              actor,
              rows.isEmpty() ? TownsCopy.accessEmpty() : TownsCopy.peopleDetails(),
              buttons,
              Optional.of(this::open));
        });
  }

  private void detail(Player actor, Scope scope, Entry entry) {
    if (!current(actor, scope) || !invitations.active(actor.getUniqueId()).contains(entry.invite()))
      return;
    var buttons = new ArrayList<Action>();
    var kind = entry.invite().key().scope();
    if (kind == Kind.BUILDER || kind == Kind.VISITOR) {
      var offer =
          new Offer(
              entry.player(),
              kind == Kind.BUILDER ? Right.BUILD : Right.VISIT,
              true,
              Optional.empty());
      buttons.add(
          new Action(
              "remove",
              Material.RED_DYE,
              Component.text(TownsCopy.peopleRemove()),
              viewer -> {
                if (!invitations.active(viewer.getUniqueId()).contains(entry.invite())) {
                  stale(viewer);
                  return;
                }
                review(viewer, scope, offer, entry.kind());
              }));
    }
    show(actor, entry.description(), buttons, Optional.of(viewer -> list(viewer, scope)));
  }

  record Entry(Invite invite, PlayerRef player, String issuer) {
    String kind() {
      return switch (invite.key().scope()) {
        case HOME -> TownsCopy.accessHome();
        case TRUST -> TownsCopy.accessTrust();
        case VISITOR -> TownsCopy.accessGuest();
        case BUILDER -> TownsCopy.accessTownBuilder();
        case EMERGENCY -> TownsCopy.accessActiveBlock();
        case REVOKED -> throw new IllegalStateException("Revocation is not active");
      };
    }

    String description() {
      var where =
          invite
              .key()
              .chunk()
              .map(chunk -> TownsCopy.peopleLocation(kind(), chunk.world(), chunk.x(), chunk.z()))
              .orElseGet(this::kind);
      return TownsCopy.accessEntry(
          player.name(),
          where,
          issuer,
          invite.expires().map(Instant::toString).orElseGet(TownsCopy::accessForever));
    }
  }

  record Directory(Names names, java.util.concurrent.Executor main) {}

  static void entries(
      Player actor, TownInvitations invites, Directory directory, Consumer<List<Entry>> send) {
    var id = actor.getUniqueId();
    var scope = invites.scope(id).filter(Scope::manages);
    if (scope.isEmpty()) {
      stale(actor);
      return;
    }
    var grants = invites.active(id);
    var ids = new HashSet<UUID>();
    for (var grant : grants) {
      ids.add(grant.player());
      grant.issuer().ifPresent(ids::add);
    }
    var _ =
        directory
            .names()
            .namesOf(ids)
            .whenCompleteAsync(
                (accounts, error) -> {
                  if (error != null) {
                    actor.sendMessage(
                        Notices.error(TownsCopy.commonPlayerLookupFailed(actor.getName())));
                    return;
                  }
                  if (!actor.isOnline() || !scope.equals(invites.scope(id))) return;
                  var live = invites.active(id);
                  send.accept(
                      grants.stream()
                          .filter(live::contains)
                          .map(invite -> entry(actor, invite, accounts))
                          .toList());
                },
                directory.main());
  }

  private static Entry entry(Player actor, Invite invite, Map<UUID, String> accounts) {
    var issuer =
        invite
            .issuer()
            .map(id -> visibleName(actor, id, accounts))
            .orElseGet(TownsCopy::peopleLegacy);
    return new Entry(
        invite,
        new PlayerRef(invite.player(), visibleName(actor, invite.player(), accounts)),
        issuer);
  }

  private static String visibleName(Player player, UUID target, Map<UUID, String> accounts) {
    if (PlayerVisibility.hidden(target) && !player.hasPermission(PlayerVisibility.SEE))
      return PlayerNames.UNKNOWN;
    return java.util.Objects.requireNonNull(accounts.get(target));
  }

  private boolean current(Player player, Scope scope) {
    if (invitations.scope(player.getUniqueId()).filter(scope::equals).isPresent()) return true;
    stale(player);
    return false;
  }

  private static void stale(Player player) {
    player.sendMessage(Notices.error(TownsCopy.accessStale()));
  }

  private void show(
      Player actor, String body, List<Action> actions, Optional<Consumer<Player>> back) {
    context
        .services()
        .require(StormScreens.class)
        .open(
            actor,
            new Screen(
                Component.text(TownsCopy.peopleTitle()),
                Component.text(body),
                actions,
                back.map(click ->
                    new Action(
                        "back", Material.ARROW, Component.text(TownsCopy.peopleBack()), click))));
  }
}
