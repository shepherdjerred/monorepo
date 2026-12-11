package com.shepherdjerred.thestorm.rwf.domain.match;

import com.shepherdjerred.thestorm.rwf.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/** Exact two-team packing, bounded by the player count rather than permutations of groups. */
final class WholeFriends {

  private record Group(List<TeamBalancer.Seat> pending, List<TeamColor> anchors, int total) {}

  private WholeFriends() {}

  static Optional<Map<CombatantId, TeamColor>> pack(
      FriendPass.Board board,
      List<TeamColor> order,
      int cap,
      List<List<TeamBalancer.Seat>> groups) {
    if (order.size() != 2) {
      return Optional.empty();
    }
    // Each reachable first-team size needs only one witness: later groups depend on sizes alone.
    Map<Integer, Map<CombatantId, TeamColor>> states = new LinkedHashMap<>();
    states.put(board.sizes().getOrDefault(order.getFirst(), 0), Map.of());
    var total = board.sizes().values().stream().mapToInt(Integer::intValue).sum();
    for (var group : groups) {
      var pending =
          group.stream().filter(seat -> !board.assignment().containsKey(seat.id())).toList();
      var anchors =
          group.stream()
              .map(seat -> board.assignment().get(seat.id()))
              .filter(java.util.Objects::nonNull)
              .distinct()
              .toList();
      if (anchors.size() > 1) {
        return Optional.empty();
      }
      total += pending.size();
      states = extend(states, order, cap, new Group(pending, anchors, total));
    }
    return states.entrySet().stream()
        .filter(state -> Math.abs(2 * state.getKey() - totalSize(board, groups)) <= 1)
        .map(Map.Entry::getValue)
        .findFirst();
  }

  private static Map<Integer, Map<CombatantId, TeamColor>> extend(
      Map<Integer, Map<CombatantId, TeamColor>> states,
      List<TeamColor> order,
      int cap,
      Group group) {
    Map<Integer, Map<CombatantId, TeamColor>> next = new LinkedHashMap<>();
    for (var state : states.entrySet()) {
      for (var team : order) {
        var first = state.getKey() + (team == order.getFirst() ? group.pending().size() : 0);
        if (first > cap
            || group.total() - first > cap
            || (!group.anchors().isEmpty() && team != group.anchors().getFirst())) {
          continue;
        }
        var placed = new LinkedHashMap<>(state.getValue());
        group.pending().forEach(seat -> placed.put(seat.id(), team));
        next.putIfAbsent(first, placed);
      }
    }
    return next;
  }

  private static int totalSize(FriendPass.Board board, List<List<TeamBalancer.Seat>> groups) {
    return board.sizes().values().stream().mapToInt(Integer::intValue).sum()
        + (int)
            groups.stream()
                .flatMap(List::stream)
                .filter(seat -> !board.assignment().containsKey(seat.id()))
                .count();
  }
}
