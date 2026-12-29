package com.shepherdjerred.thestorm.settings.adapter.paper;

import com.mojang.brigadier.arguments.StringArgumentType;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.players.AccessSupport;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Area;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Operation;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Plan;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Snapshot;
import com.shepherdjerred.thestorm.core.players.AccessSupport.Target;
import com.shepherdjerred.thestorm.core.players.DelegatedCommand;
import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.PlayerIdText;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.core.ui.Screen;
import com.shepherdjerred.thestorm.core.ui.Screen.Action;
import com.shepherdjerred.thestorm.core.ui.StormScreens;
import com.shepherdjerred.thestorm.settings.adapter.db.JooqSupport;
import com.shepherdjerred.thestorm.settings.app.AccessDesk;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.History;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.Receipt;
import com.shepherdjerred.thestorm.settings.app.AccessDesk.Request;
import com.shepherdjerred.thestorm.settings.domain.SettingsCopy;
import io.papermc.paper.command.brigadier.Commands;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import java.util.stream.Stream;
import net.kyori.adventure.text.Component;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;

/**
 * Area permissions are independent. Staff never execute the owner's command or open a container.
 */
public final class AccessCommands {
  private final ModuleContext context;
  private final AccessDesk desk;
  private final AccessPicker picker;
  private final AccessDesk.Journal journal;

  public AccessCommands(ModuleContext context) {
    this.context = context;
    picker = new AccessPicker(context, this::execute);
    journal =
        new JooqSupport(
            context.database(),
            context.scheduler().mainThread(),
            (owner, detail) -> {
              var player = context.plugin().getServer().getPlayer(owner);
              if (player == null || !player.isOnline()) return false;
              tell(player, detail);
              return true;
            });
    desk =
        new AccessDesk(context.time(), context.random(), context.scheduler().mainThread(), journal);
    var manager = context.plugin().getServer().getPluginManager();
    for (var area : Area.values()) {
      for (var mode : List.of("inspect", "help", "override")) {
        var name = permission(area, mode);
        if (manager.getPermission(name) == null)
          manager.addPermission(new Permission(name, PermissionDefault.OP));
      }
    }
  }

  public void register(CommandRegistrar registrar) {
    registrar.register(
        Commands.literal("accessadmin")
            .requires(source -> source.getSender() instanceof Player actor && allowed(actor))
            .executes(cmd -> SettingsCommand.asPlayer(cmd, this::home))
            .then(
                Commands.argument("input", StringArgumentType.greedyString())
                    .executes(cmd ->
                        SettingsCommand.asPlayer(
                            cmd,
                            actor -> execute(actor, StringArgumentType.getString(cmd, "input")))))
            .build());
  }

  static boolean allowed(Player actor) {
    return !DelegatedCommand.active()
        && Arrays.stream(Area.values()).anyMatch(area -> can(actor, area, "inspect"));
  }

  static boolean can(Player actor, Area area, String mode) {
    return actor.isOnline()
        && !DelegatedCommand.active()
        && actor.hasPermission(permission(area, "inspect"))
        && actor.hasPermission(permission(area, mode));
  }

  private static String permission(Area area, String mode) {
    return "thestorm.accessadmin." + key(area) + "." + mode;
  }

  private static String key(Enum<?> value) {
    return value.name().toLowerCase(Locale.ROOT);
  }

  private void home(Player actor) {
    var actions =
        Arrays.stream(Area.values())
            .filter(area -> can(actor, area, "inspect"))
            .map(area ->
                new Action(
                    key(area),
                    Material.BOOK,
                    Component.text(SettingsCopy.accessInspect(key(area))),
                    player -> picker.choose(player, area, Optional.empty())))
            .toList();
    show(actor, SettingsCopy.accessSelect(), actions);
    tell(actor, SettingsCopy.accessHelp());
    tell(actor, SettingsCopy.accessUndo());
  }

  private void execute(Player actor, String line) {
    if (!allowed(actor)) return;
    var args = line.strip().split("\\s+", 6);
    if (args.length < 2) {
      tell(actor, SettingsCopy.accessHelp());
      return;
    }
    if ("confirm".equals(args[0]) || "undo".equals(args[0])) {
      receiptAction(actor, line.strip().split("\\s+", 3));
      return;
    }
    var area = Arrays.stream(Area.values()).filter(value -> key(value).equals(args[1])).findFirst();
    if (area.isEmpty() || args.length < 3 || !can(actor, area.orElseThrow(), "inspect")) {
      tell(actor, SettingsCopy.accessUnavailable());
      return;
    }
    var selected = area.orElseThrow();
    var directory = context.services().require(PlayerDirectory.class);
    after(
        actor,
        directory.byName(args[2]),
        found -> {
          var owner = found.filter(known -> visible(actor, known.uuid()));
          if (owner.isEmpty() || !can(actor, selected, "inspect"))
            tell(actor, SettingsCopy.accessUnavailable());
          else if ("history".equals(args[0]))
            history(
                actor,
                selected,
                owner.orElseThrow(),
                String.join(" ", Arrays.copyOfRange(args, 3, args.length)));
          else if (args.length < 5) tell(actor, SettingsCopy.accessHelp());
          else
            after(
                actor,
                directory.byName(args[3]),
                other ->
                    other
                        .filter(known -> visible(actor, known.uuid()))
                        .ifPresentOrElse(
                            known ->
                                select(
                                    actor,
                                    selected,
                                    new Accounts(owner.orElseThrow(), known),
                                    args),
                            () -> tell(actor, SettingsCopy.accessUnavailable())));
        });
  }

  static boolean visible(Player actor, UUID person) {
    return person.equals(actor.getUniqueId())
        || !PlayerVisibility.hidden(person)
        || actor.hasPermission(PlayerVisibility.SEE);
  }

  private record Accounts(KnownPlayer owner, KnownPlayer other) {}

  private void select(Player actor, Area area, Accounts pair, String[] args) {
    var target =
        new Target(
            area,
            pair.owner().uuid(),
            new AccessSupport.Account(pair.other().uuid(), pair.other().lastName()),
            args[4]);
    if (!can(actor, area, "inspect") || !visible(actor, target.owner())) return;
    var owner = pair.owner().lastName();
    if ("inspect".equals(args[0]) && args.length == 5) {
      lookup(target, new AccessSupport.Intent(Operation.REVOKE, context.time().instant()))
          .ifPresentOrElse(
              plan -> inspect(actor, owner, plan),
              () -> tell(actor, SettingsCopy.accessUnavailable()));
      return;
    }
    var operation =
        switch (args[0]) {
          case "revoke" -> Optional.of(Operation.REVOKE);
          case "grant" -> Optional.of(Operation.GRANT);
          case "extend" -> Optional.of(Operation.EXTEND);
          case "override" -> Optional.of(Operation.OVERRIDE).filter(ignored -> area == Area.LOCK);
          default -> Optional.<Operation>empty();
        };
    if (operation.isEmpty() || args.length != 6 || !valid(args[5])) {
      tell(actor, SettingsCopy.accessHelp());
      return;
    }
    var intent = new AccessSupport.Intent(operation.orElseThrow(), context.time().instant());
    if (!can(actor, area, intent.operation() == Operation.OVERRIDE ? "override" : "help")) {
      tell(actor, SettingsCopy.accessUnavailable());
      return;
    }
    var request = new Request(actor.getUniqueId(), owner, args[5], intent.operation());
    review(actor, desk.preview(request, () -> lookup(target, intent)));
  }

  private Optional<Plan> lookup(Target target, AccessSupport.Intent intent) {
    Optional<? extends AccessSupport> service =
        switch (target.area()) {
          case FRIEND -> context.services().find(AccessSupport.Friend.class);
          case LOCK -> context.services().find(AccessSupport.Lock.class);
          case CLAIM -> context.services().find(AccessSupport.Claim.class);
        };
    return service.flatMap(provider -> provider.inspect(target, intent));
  }

  private static boolean valid(String reason) {
    return !reason.isBlank()
        && reason.length() <= 160
        && reason.chars().noneMatch(Character::isISOControl);
  }

  private void inspect(Player actor, String owner, Plan plan) {
    var info = describe(actor, owner, plan.snapshot());
    var target = plan.snapshot().target();
    tell(actor, info);
    if (!can(actor, target.area(), "help")) return;
    var actions = new java.util.ArrayList<Action>();
    if (plan.apply().isPresent())
      actions.add(picker.change(target, owner, "revoke", SettingsCopy.accessRemove()));
    if (target.area() != Area.FRIEND) {
      if (lookup(target, new AccessSupport.Intent(Operation.GRANT, context.time().instant()))
          .isPresent())
        actions.add(picker.change(target, owner, "grant", SettingsCopy.accessGrant()));
      if (lookup(target, new AccessSupport.Intent(Operation.EXTEND, context.time().instant()))
          .isPresent())
        actions.add(picker.change(target, owner, "extend", SettingsCopy.accessExtend()));
    }
    if (!actions.isEmpty()) show(actor, info, actions);
  }

  private static String describe(Player actor, String owner, Snapshot change) {
    return SettingsCopy.accessSummary(
            actor.getName(), owner, change.target().account(), change.place())
        + "\n"
        + SettingsCopy.accessChange(change.before(), change.after());
  }

  private void receiptAction(Player actor, String[] args) {
    var id = PlayerIdText.parse(args[1]);
    if (id.isPresent() && args.length == 2 && "confirm".equals(args[0]))
      confirm(actor, id.orElseThrow());
    else if (id.isPresent() && args.length == 3 && "undo".equals(args[0]) && valid(args[2])) {
      review(
          actor,
          desk.undo(
              actor.getUniqueId(), id.orElseThrow(), args[2], area -> can(actor, area, "help")));
    } else tell(actor, SettingsCopy.accessHelp());
  }

  private static boolean authorized(Player actor, Receipt receipt) {
    var target = receipt.snapshot().target();
    return actor.getUniqueId().equals(receipt.request().actor())
        && visible(actor, target.owner())
        && visible(actor, target.other())
        && can(
            actor,
            target.area(),
            receipt.request().operation() == Operation.OVERRIDE ? "override" : "help");
  }

  private void review(Player actor, Optional<Receipt> result) {
    var selected = result.filter(receipt -> authorized(actor, receipt));
    if (selected.isEmpty()) {
      tell(actor, SettingsCopy.accessStale());
      return;
    }
    var receipt = selected.orElseThrow();
    var id = receipt.id();
    var request = receipt.request();
    var body =
        describe(actor, request.ownerName(), receipt.snapshot())
            + "\n"
            + SettingsCopy.accessReason(key(request.operation()), request.reason());
    if (request.operation() == Operation.OVERRIDE) body += "\n" + SettingsCopy.accessOverride();
    tell(actor, body);
    tell(actor, SettingsCopy.accessTyped(id.toString()));
    show(
        actor,
        body,
        List.of(
            new Action(
                "confirm",
                Material.LIME_DYE,
                Component.text(SettingsCopy.accessConfirm()),
                player -> confirm(player, id)),
            new Action(
                "cancel",
                Material.BARRIER,
                Component.text(SettingsCopy.accessCancel()),
                player -> {
                  desk.cancel(player.getUniqueId(), id);
                  tell(player, SettingsCopy.accessCancelled());
                })));
  }

  private void confirm(Player actor, UUID id) {
    if (DelegatedCommand.active()) return;
    after(
        actor,
        desk.confirm(actor.getUniqueId(), id, receipt -> authorized(actor, receipt)),
        outcome ->
            tell(
                actor,
                switch (outcome) {
                  case SAVED -> SettingsCopy.accessSaved(id.toString());
                  case FAILED -> SettingsCopy.accessFailed();
                  case PENDING -> SettingsCopy.accessUncertain();
                  case STALE -> SettingsCopy.accessStale();
                }));
  }

  private void history(Player actor, Area area, KnownPlayer owner, String filter) {
    after(
        actor,
        journal.history(owner.uuid(), area),
        rows -> {
          var matching =
              rows.stream().filter(row -> row.approval().reason().contains(filter)).toList();
          var people =
              matching.stream()
                  .flatMap(row -> Stream.of(row.approval().actor(), row.grant().other()))
                  .distinct()
                  .toList();
          after(
              actor,
              PlayerNames.from(context).accountNames(people),
              names -> {
                if (!can(actor, area, "inspect") || !visible(actor, owner.uuid())) return;
                if (matching.isEmpty()) tell(actor, SettingsCopy.accessEmpty());
                matching.forEach(row -> display(actor, owner, row, names));
              });
        });
  }

  private static void display(
      Player actor, KnownPlayer owner, History row, java.util.Map<UUID, String> names) {
    var staff =
        visible(actor, row.approval().actor())
            ? names.getOrDefault(row.approval().actor(), PlayerNames.UNKNOWN)
            : PlayerNames.UNKNOWN;
    var other =
        visible(actor, row.grant().other())
            ? names.getOrDefault(row.grant().other(), PlayerNames.UNKNOWN)
            : PlayerNames.UNKNOWN;
    tell(
        actor,
        SettingsCopy.accessRecord(
            row.approval().when().toString(), row.id().toString(), key(row.outcome())));
    if (row.outcome() == AccessDesk.Outcome.PENDING) tell(actor, SettingsCopy.accessPending());
    tell(actor, SettingsCopy.accessSummary(staff, owner.lastName(), other, row.grant().place()));
    tell(actor, SettingsCopy.accessChange(row.grant().before(), row.grant().after()));
    tell(
        actor, SettingsCopy.accessReason(key(row.approval().operation()), row.approval().reason()));
  }

  private void show(Player actor, String body, List<Action> buttons) {
    context
        .services()
        .require(StormScreens.class)
        .open(
            actor,
            new Screen(Component.text(SettingsCopy.accessTitle()), Component.text(body), buttons));
  }

  private static void tell(Player actor, String message) {
    actor.sendMessage(Component.text(message));
  }

  private <T> void after(Player actor, CompletableFuture<T> action, Consumer<T> success) {
    var _ =
        action.whenCompleteAsync(
            (value, error) -> {
              if (error != null) {
                context.logger().error("Access assistance could not be verified", error);
                if (actor.isOnline()) tell(actor, SettingsCopy.accessUncertain());
              } else if (actor.isOnline()) success.accept(value);
            },
            context.scheduler().mainThread());
  }
}
