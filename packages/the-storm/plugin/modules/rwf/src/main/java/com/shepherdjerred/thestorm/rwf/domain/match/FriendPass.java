package com.shepherdjerred.thestorm.rwf.domain.match;

import com.shepherdjerred.thestorm.rwf.domain.combatant.CombatantId;
import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.random.RandomGenerator;

/**
 * The friends pass of {@link TeamBalancer}: players who are friends of one another land on one team
 * when the teams can stay balanced. Friendship is followed transitively, so a chain of friends is
 * one group.
 *
 * <p>Room is what keeps the teams within one player of each other: no team may grow past {@code
 * ceil(n / teams)}, and no more teams than {@code n mod teams} may reach it (all of them when it
 * divides evenly). A group is split only when it is larger than that room allows in any one team.
 * Whole groups are first spread over the teams with the most room; if that would split a group that
 * a tighter packing keeps whole, the tighter packing is used. A group with a member already placed
 * (pinned, or a spread kit) follows that member. Anyone left over is for the filler pass.
 *
 * <p>The pass draws one number from the random source, to rotate which team wins ties, and none
 * when nobody has a friend in the match, so matches without friends deal exactly as before.
 */
final class FriendPass {

  /**
   * The shared state a pass reads and updates.
   *
   * @param teams the teams on the map
   * @param sizes players placed on each team so far
   * @param assignment team of every player placed so far
   */
  record Board(
      List<TeamColor> teams,
      Map<TeamColor, Integer> sizes,
      Map<CombatantId, TeamColor> assignment) {}

  /** One group of friends, in join order. */
  private record Group(List<TeamBalancer.Seat> seats, int first) {}

  /** What a way of packing the groups placed, and how many groups it had to break up. */
  private record Plan(Map<CombatantId, TeamColor> placed, int splits) {}

  private final Board board;
  private final int cap;
  private final int slotsAtCap;
  private final RandomGenerator random;

  /**
   * @param board teams and what is placed so far
   * @param total how many players the match has in all
   * @param random breaks the tie between teams
   */
  FriendPass(Board board, int total, RandomGenerator random) {
    this.board = board;
    var teams = board.teams().size();
    this.cap = Math.ceilDiv(total, teams);
    this.slotsAtCap = total % teams == 0 ? teams : total % teams;
    this.random = random;
  }

  /** Places every group's unplaced players, anchored groups first and then the largest. */
  void place(List<TeamBalancer.Seat> seats) {
    var groups = groups(seats);
    if (groups.isEmpty()) {
      return;
    }
    var order = new ArrayList<>(board.teams());
    Collections.rotate(order, random.nextInt(order.size()));
    var spread = new Run(order, false).plan(groups);
    var plan = spread.splits() == 0 ? spread : tighter(spread, new Run(order, true).plan(groups));
    if (plan.splits() > 0) {
      var whole = WholeFriends.pack(board, order, cap, groups.stream().map(Group::seats).toList());
      if (whole.isPresent()) {
        plan = new Plan(whole.orElseThrow(), 0);
      }
    }
    plan.placed()
        .forEach((id, team) -> {
          board.assignment().put(id, team);
          board.sizes().merge(team, 1, Integer::sum);
        });
  }

  private static Plan tighter(Plan spread, Plan packed) {
    return packed.splits() < spread.splits() ? packed : spread;
  }

  /** One way of packing the groups, on a private copy of the board. */
  private final class Run {

    private final List<TeamColor> order;
    private final boolean pack;
    private final Map<TeamColor, Integer> sizes = new EnumMap<>(board.sizes());
    private final Map<CombatantId, TeamColor> assignment = new HashMap<>(board.assignment());
    private final Map<CombatantId, TeamColor> placed = new LinkedHashMap<>();
    private int splits;

    Run(List<TeamColor> order, boolean pack) {
      this.order = order;
      this.pack = pack;
    }

    Plan plan(List<Group> groups) {
      var ordered = new ArrayList<>(groups);
      ordered.sort(
          Comparator.comparingInt((Group group) -> anchor(group).isEmpty() ? 1 : 0)
              .thenComparingInt(group -> -pending(group).size())
              .thenComparingInt(Group::first));
      ordered.forEach(this::placeGroup);
      return new Plan(placed, splits);
    }

    private void placeGroup(Group group) {
      var remaining = new ArrayDeque<>(pending(group));
      var anchor = anchor(group);
      var pieces = 0;
      while (!remaining.isEmpty()) {
        var team = choose(remaining.size(), anchor);
        if (team.isEmpty()) {
          pieces++;
          break;
        }
        var take = Math.min(remaining.size(), room(team.orElseThrow()));
        for (var i = 0; i < take; i++) {
          var seat = remaining.removeFirst();
          assignment.put(seat.id(), team.orElseThrow());
          placed.put(seat.id(), team.orElseThrow());
          sizes.merge(team.orElseThrow(), 1, Integer::sum);
        }
        pieces++;
      }
      splits += Math.max(0, pieces - 1) + (remaining.isEmpty() ? 0 : 1);
    }

    /** The team already holding most of the group, if any of them is placed. */
    private Optional<TeamColor> anchor(Group group) {
      var held = new EnumMap<TeamColor, Integer>(TeamColor.class);
      for (var seat : group.seats()) {
        var team = assignment.get(seat.id());
        if (team != null) {
          held.merge(team, 1, Integer::sum);
        }
      }
      TeamColor best = null;
      for (var team : order) {
        if (held.getOrDefault(team, 0) > (best == null ? 0 : held.getOrDefault(best, 0))) {
          best = team;
        }
      }
      return Optional.ofNullable(best);
    }

    private List<TeamBalancer.Seat> pending(Group group) {
      return group.seats().stream().filter(seat -> !assignment.containsKey(seat.id())).toList();
    }

    /** The team for the next {@code need} players: the anchor, else the team that suits packing. */
    private Optional<TeamColor> choose(int need, Optional<TeamColor> anchor) {
      if (anchor.isPresent() && room(anchor.orElseThrow()) > 0) {
        return anchor;
      }
      var roomiest = order.stream().mapToInt(this::room).max().orElse(0);
      if (roomiest == 0) {
        return Optional.empty();
      }
      var wanted = Math.min(roomiest, need);
      var fitting = order.stream().filter(team -> room(team) >= wanted);
      return pack
          ? fitting.min(Comparator.comparingInt(this::room))
          : fitting.max(Comparator.comparingInt(this::room));
    }

    /** How many more players {@code team} can take without breaking the balance. */
    private int room(TeamColor team) {
      var free = cap - sizes.getOrDefault(team, 0);
      if (free <= 0) {
        return 0;
      }
      var full = order.stream().filter(other -> sizes.getOrDefault(other, 0) >= cap).count();
      return full >= slotsAtCap ? free - 1 : free;
    }
  }

  /** Groups of two or more friends among {@code seats}, each in join order. */
  private static List<Group> groups(List<TeamBalancer.Seat> seats) {
    var index = new HashMap<CombatantId, Integer>();
    for (var i = 0; i < seats.size(); i++) {
      index.put(seats.get(i).id(), i);
    }
    var parent = new int[seats.size()];
    for (var i = 0; i < parent.length; i++) {
      parent[i] = i;
    }
    for (var i = 0; i < seats.size(); i++) {
      for (var friend : seats.get(i).friends()) {
        var other = index.get(friend);
        if (other != null) {
          parent[find(parent, i)] = find(parent, other);
        }
      }
    }
    var byRoot = new LinkedHashMap<Integer, List<TeamBalancer.Seat>>();
    for (var i = 0; i < seats.size(); i++) {
      var root = find(parent, i);
      byRoot.computeIfAbsent(root, key -> new ArrayList<>()).add(seats.get(i));
    }
    return byRoot.entrySet().stream()
        .filter(entry -> entry.getValue().size() > 1)
        .map(entry -> new Group(entry.getValue(), seats.indexOf(entry.getValue().getFirst())))
        .toList();
  }

  private static int find(int[] parent, int node) {
    var root = node;
    while (parent[root] != root) {
      root = parent[root];
    }
    return root;
  }
}
