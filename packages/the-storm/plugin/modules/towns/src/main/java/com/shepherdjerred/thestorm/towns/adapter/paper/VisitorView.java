package com.shepherdjerred.thestorm.towns.adapter.paper;

import static com.shepherdjerred.thestorm.towns.adapter.paper.VisitorCheck.yes;

import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import com.shepherdjerred.thestorm.towns.app.TownsState;
import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess;
import com.shepherdjerred.thestorm.towns.domain.lock.LockAccess.Movement;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.town.PlayerRef;
import java.util.LinkedHashSet;
import java.util.Optional;
import org.bukkit.FluidCollisionMode;
import org.bukkit.block.Block;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Item;
import org.bukkit.entity.Player;
import org.bukkit.entity.Tameable;
import org.bukkit.inventory.InventoryHolder;

/**
 * Inspects the actual target, including linked containers. Never grants staff bypass or mutates an
 * object.
 */
record VisitorView(TownsState state, LockGuard locks, LockAccess access, Markers markers) {
  record Markers(Drops drops, GuestBuilds placements) {}

  private record Query(Player viewer, Optional<PlayerRef> target) {}

  private Optional<VisitorCheck> at(Block block, Query query) {
    if (query
        .target()
        .filter(t ->
            PlayerVisibility.hidden(t.id()) && !query.viewer().hasPermission(PlayerVisibility.SEE))
        .isPresent()) return Optional.empty();
    var land = state.landAt(block.getWorld().getName(), block.getX(), block.getY(), block.getZ());
    if (land instanceof Land.TownLand(var claim)
        && state.isMember(query.viewer().getUniqueId(), claim.townId()))
      return Optional.of(new VisitorCheck(state, claim, query.target()));
    return Optional.empty();
  }

  String here(Player player, Optional<PlayerRef> target) {
    return at(Guard.position(player).getBlock(), new Query(player, target))
        .map(VisitorCheck::summary)
        .orElseGet(TownsCopy::accessNotHere);
  }

  String describe(Player player, Optional<PlayerRef> target) {
    var entity = player.getTargetEntity(LookedAtLock.REACH);
    if (entity != null) return entity(player, target, entity);
    var block = player.getTargetBlockExact(LookedAtLock.REACH, FluidCollisionMode.NEVER);
    return block == null ? here(player, target) : block(player, target, block);
  }

  String entity(Player player, Optional<PlayerRef> target, Entity entity) {
    var query = new Query(player, target);
    var here = at(entity.getLocation().getBlock(), query);
    if (here.isEmpty()) return TownsCopy.visitorSeparate();
    var check = here.orElseThrow();
    if (entity instanceof Item item) {
      boolean own = target.filter(p -> Drops.ownedBy(p.id(), item)).isPresent();
      return TownsCopy.visitorPickup(yes(own || (!markers.drops().kept(item) && check.pickup())));
    }
    var subject = EntityKinds.subject(entity);
    if (subject.isEmpty()) return TownsCopy.visitorSeparate();
    if (entity instanceof Tameable pet && pet.isTamed() && pet.getOwnerUniqueId() != null) {
      var own = target.filter(p -> EntityKinds.isPetOf(pet, p.id())).isPresent();
      var care = own || check.permits(new Act(Action.INTERACT_ENTITY, Subject.ANIMAL));
      return TownsCopy.visitorAnimal(yes(care), yes(own), yes(own));
    }
    var lock = locks.kept(entity);
    if (lock == null) return check.entity(subject.orElseThrow(), entity instanceof InventoryHolder);
    var lockUse = rights(lock, check, query);
    return TownsCopy.visitorDisplay(
        yes(
            lockUse.open()
                && check.permits(new Act(Action.INTERACT_ENTITY, subject.orElseThrow()))),
        yes(lockUse.move() && check.permits(new Act(Action.DAMAGE_ENTITY, subject.orElseThrow()))));
  }

  private record Rights(boolean open, boolean put, boolean take, boolean move) {
    static Rights of(Movement type, boolean move) {
      return new Rights(
          type != Movement.NONE,
          type == Movement.FULL || type == Movement.PUT,
          type == Movement.FULL || type == Movement.TAKE,
          move);
    }

    Rights and(Rights other) {
      return new Rights(
          open && other.open, put && other.put, take && other.take, move && other.move);
    }
  }

  private Rights rights(Lock lock, VisitorCheck check, Query query) {
    if (query.target().isEmpty()) return Rights.of(LockAccess.visitor(lock), false);
    var id = query.target().orElseThrow().id();
    var player = query.viewer().getServer().getPlayer(id);
    var town = Optional.of(check.claim().townId());
    var approach =
        new LockAccess.Approach(
            town,
            locks.knowsPassword(id, lock),
            player != null && LockGroups.includes(player, lock));
    return Rights.of(
        access.movement(lock, id, false, approach),
        access.breaking(lock, id, false, town).isPresent());
  }

  String block(Player player, Optional<PlayerRef> target, Block block) {
    var query = new Query(player, target);
    var connected = new LinkedHashSet<>(LockGuard.container(block));
    connected.addAll(Chests.shelfChain(block));
    var use = locks.kinds().use(block.getType());
    var subject = locks.kinds().subject(block.getType());
    var result = Rights.of(Movement.FULL, true);
    for (var part : connected) {
      var here = at(part, query);
      if (here.isEmpty()) return TownsCopy.visitorSeparate();
      result = result.and(rights(part, here.orElseThrow(), query));
    }
    if (subject == Subject.CONTAINER)
      return TownsCopy.visitorStorage(yes(result.open()), yes(result.put()), yes(result.take()))
          + "\n"
          + TownsCopy.visitorBlockBreak(yes(result.move()));
    return use.isPresent()
        ? TownsCopy.visitorDevice(yes(result.open()), yes(result.move()))
        : TownsCopy.visitorBlock(yes(result.open()), yes(result.move()));
  }

  private Rights rights(Block part, VisitorCheck check, Query query) {
    var type = part.getType();
    var subject = locks.kinds().subject(type);
    var act = locks.kinds().use(type).orElseGet(() -> new Act(Action.BUILD, subject));
    var lock = locks.lockOf(part);
    var linked = LockGuard.container(part).stream().anyMatch(b -> locks.lockOf(b) != null);
    boolean use = (act.action() == Action.OPEN_CONTAINER && linked) || check.permits(act);
    if (subject == Subject.BED || subject == Subject.RESPAWN_ANCHOR)
      use &= check.permits(new Act(Action.BUILD, subject));
    var result = check.verdict(new Act(Action.BREAK, subject));
    var own =
        result.level() == com.shepherdjerred.thestorm.towns.domain.protection.TrustLevel.GUEST
            && query
                .target()
                .filter(p -> p.id().equals(markers.placements().placedBy(part)))
                .isPresent();
    var land = Rights.of(use ? Movement.FULL : Movement.NONE, result.gate().isEmpty() || own);
    return lock == null ? land : land.and(rights(lock, check, query));
  }
}
