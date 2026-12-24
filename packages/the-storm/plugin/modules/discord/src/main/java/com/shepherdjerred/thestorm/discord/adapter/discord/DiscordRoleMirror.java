package com.shepherdjerred.thestorm.discord.adapter.discord;

import com.shepherdjerred.thestorm.core.metrics.DependencyHealth;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.discord.adapter.db.JooqManagedRoles;
import com.shepherdjerred.thestorm.discord.adapter.db.JooqManagedRoles.StoredRole;
import com.shepherdjerred.thestorm.discord.app.DiscordRoleConfig;
import com.shepherdjerred.thestorm.discord.app.DiscordRolePlan;
import com.shepherdjerred.thestorm.discord.app.Links;
import com.shepherdjerred.thestorm.towns.app.TownRoles;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.stream.Collectors;
import net.dv8tion.jda.api.Permission;
import net.dv8tion.jda.api.entities.Guild;
import net.dv8tion.jda.api.entities.Member;
import net.dv8tion.jda.api.entities.Role;
import net.dv8tion.jda.api.exceptions.ErrorResponseException;
import net.dv8tion.jda.api.requests.ErrorResponse;
import net.luckperms.api.LuckPerms;
import net.luckperms.api.event.EventSubscription;
import net.luckperms.api.event.node.NodeMutateEvent;
import net.luckperms.api.model.group.Group;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;

/**
 * Reconciles only the zero-permission roles that the bridge created in the linked channel's guild.
 */
public final class DiscordRoleMirror implements AutoCloseable {
  public record Sources(
      Links links, CompletableFuture<Void> linksLoaded, TownRoles towns, LuckPerms ranks) {}

  /** The module log, and the health of mirroring as a whole. */
  public record Reports(Logger logger, DependencyHealth health) {}

  private record ManagedRoles(Map<String, Role> assignable, Set<String> ownedIds) {}

  private final DiscordRoleConfig configuration;
  private final Sources sources;
  private final JooqManagedRoles store;
  private final Logger logger;
  private final DependencyHealth health;
  private final Cancellable townChanges;
  private final Cancellable linkChanges;
  private final EventSubscription<NodeMutateEvent> rankChanges;
  private final java.util.concurrent.ExecutorService worker =
      Executors.newVirtualThreadPerTaskExecutor();
  private @Nullable Guild guild;
  private boolean dirty;
  private boolean running;
  private boolean closed;

  public DiscordRoleMirror(
      DiscordRoleConfig configuration, Sources sources, JooqManagedRoles store, Reports reports) {
    this.configuration = configuration;
    this.sources = sources;
    this.store = store;
    this.logger = reports.logger();
    this.health = reports.health();
    townChanges = sources.towns().onChange(this::changed);
    linkChanges = sources.links().onLinkChange(this::changed);
    rankChanges =
        sources.ranks().getEventBus().subscribe(NodeMutateEvent.class, ignored -> changed());
  }

  public synchronized void ready(Guild connected) {
    guild = connected;
    changed();
  }

  synchronized void permissionsOrHierarchyChanged(Guild changedGuild) {
    var target = guild;
    if (target != null && target.getIdLong() == changedGuild.getIdLong()) changed();
  }

  private synchronized void changed() {
    if (closed || guild == null) return;
    dirty = true;
    if (!running) {
      running = true;
      worker.execute(this::run);
    }
  }

  private void run() {
    try {
      for (var target = next(); target != null; target = next()) {
        if (reconcile(target)) health.succeeded();
      }
    } catch (InterruptedException interrupted) {
      Thread.currentThread().interrupt();
    } catch (ExecutionException | TimeoutException | RuntimeException failure) {
      health.failed("reconciliation did not complete", failure);
    } finally {
      synchronized (this) {
        running = false;
        if (dirty) changed();
      }
    }
  }

  private synchronized @Nullable Guild next() {
    if (closed || !dirty) return null;
    dirty = false;
    return guild;
  }

  /** False when the guild has not given the bridge the permission it needs. */
  private boolean reconcile(Guild target)
      throws InterruptedException, ExecutionException, TimeoutException {
    if (!target.getSelfMember().hasPermission(Permission.MANAGE_ROLES)) {
      health.failed("the bridge needs Manage Roles in its linked guild", null);
      return false;
    }
    await(sources.linksLoaded());
    var links = sources.links().snapshot();
    var plan =
        DiscordRolePlan.desired(
            configuration, links, await(sources.towns().rosters()), ranks(links.keySet()));
    var roles = reconcileRoles(target, plan.names());
    var users = new HashSet<>(await(store.members(target.getId())));
    users.addAll(plan.assigned().keySet());
    for (var user : users) {
      reconcileMember(target, user, plan.assigned().getOrDefault(user, Set.of()), roles);
    }
    return true;
  }

  private Map<UUID, Set<String>> ranks(Set<UUID> players)
      throws InterruptedException, ExecutionException, TimeoutException {
    var groups = new HashMap<UUID, Set<String>>();
    var manager = sources.ranks().getUserManager();
    var options = sources.ranks().getContextManager().getStaticQueryOptions();
    for (var player : players) {
      var cached = manager.getUser(player);
      var user = cached == null ? await(manager.loadUser(player)) : cached;
      groups.put(
          player,
          user.getInheritedGroups(options).stream()
              .map(Group::getName)
              .collect(Collectors.toUnmodifiableSet()));
    }
    return groups;
  }

  private ManagedRoles reconcileRoles(Guild target, Map<String, String> names)
      throws InterruptedException, ExecutionException, TimeoutException {
    var stored = await(store.roles(target.getId()));
    var roles = new HashMap<String, Role>();
    var ownedIds = new HashSet<String>();
    for (var entry : names.entrySet()) {
      var key = entry.getKey();
      var name = entry.getValue();
      var reservation = stored.get(key);
      if (reservation == null) reservation = await(store.reserveRole(target.getId(), key));
      var role = findOrCreate(target, reservation, name);
      if (role == null) continue;
      ownedIds.add(role.getId());
      if (!manageable(target, role)) continue;
      if (reservation.id().filter(role.getId()::equals).isEmpty()) {
        await(store.saveRole(target.getId(), key, role.getId()));
      }
      if (!role.getName().equals(name)) {
        await(role.getManager().setName(name).submit());
      }
      roles.put(key, role);
    }
    for (var entry : stored.entrySet()) {
      if (names.containsKey(entry.getKey())) continue;
      deleteRetiredRole(target, entry.getKey(), entry.getValue()).ifPresent(ownedIds::add);
    }
    return new ManagedRoles(roles, ownedIds);
  }

  private Optional<String> deleteRetiredRole(Guild target, String key, StoredRole reservation)
      throws InterruptedException, ExecutionException, TimeoutException {
    var role = locate(target, reservation);
    if (role != null) {
      if (!manageable(target, role)) return Optional.of(role.getId());
      await(role.delete().submit());
    }
    await(store.forgetRole(target.getId(), key));
    return Optional.empty();
  }

  private static @Nullable Role locate(Guild target, StoredRole reservation) {
    var byId = reservation.id().map(target::getRoleById);
    return byId.orElseGet(() ->
        target.getRolesByName(reservation.pendingName(), false).stream().findFirst().orElse(null));
  }

  private @Nullable Role findOrCreate(Guild target, StoredRole reservation, String name)
      throws InterruptedException, ExecutionException, TimeoutException {
    var found = locate(target, reservation);
    if (found != null) return found;
    if (!target.getRolesByName(name, true).isEmpty()) {
      logger.warn("Discord role name {} is already in use. Leaving the existing role alone.", name);
      return null;
    }
    return await(
        target
            .createRole()
            .setName(reservation.pendingName())
            .setPermissions(Set.of())
            .setMentionable(false)
            .submit());
  }

  private boolean manageable(Guild target, Role role) {
    if (role.getPermissionsRaw() == 0L && target.getSelfMember().canInteract(role)) return true;
    logger.warn(
        "Discord role {} has permissions or is outside the bridge's role hierarchy", role.getId());
    return false;
  }

  private void reconcileMember(Guild target, long user, Set<String> keys, ManagedRoles managed)
      throws InterruptedException, ExecutionException, TimeoutException {
    var member = member(target, user);
    var roles = managed.assignable();
    if (member.isPresent()) {
      var found = member.orElseThrow();
      if (!target.getSelfMember().canInteract(found)) return;
      var desired =
          keys.stream()
              .filter(roles::containsKey)
              .map(roles::get)
              .collect(Collectors.toUnmodifiableSet());
      var before = new HashSet<>(found.getRoles());
      before.retainAll(roles.values());
      var add = new HashSet<>(desired);
      add.removeAll(before);
      before.removeAll(desired);
      if (!keys.isEmpty()) await(store.trackMember(target.getId(), user));
      if (!add.isEmpty() || !before.isEmpty()) {
        await(target.modifyMemberRoles(found, add, before).submit());
      }
      if (found.getRoles().stream()
          .anyMatch(
              role -> managed.ownedIds().contains(role.getId()) && !roles.containsValue(role)))
        return;
    }
    if (keys.isEmpty()) await(store.forgetMember(target.getId(), user));
  }

  private static Optional<Member> member(Guild target, long user)
      throws InterruptedException, ExecutionException, TimeoutException {
    try {
      return Optional.of(await(target.retrieveMemberById(user).useCache(false).submit()));
    } catch (ExecutionException failure) {
      if (failure.getCause() instanceof ErrorResponseException discord
          && discord.getErrorResponse() == ErrorResponse.UNKNOWN_MEMBER) return Optional.empty();
      throw failure;
    }
  }

  private static <T extends @Nullable Object> T await(CompletableFuture<T> future)
      throws InterruptedException, ExecutionException, TimeoutException {
    return future.get(30, TimeUnit.SECONDS);
  }

  @Override
  public synchronized void close() {
    closed = true;
    townChanges.cancel();
    linkChanges.cancel();
    rankChanges.close();
    worker.shutdownNow();
  }
}
