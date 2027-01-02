package com.shepherdjerred.thestorm.sndbots.domain.live;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.Optional;

/**
 * What an automaton is making for, and what it has learned of the ground on the way. It makes
 * straight for its errand's end; if a search does not get it there, it makes a {@link Detour}.
 */
final class Bearings {
  /** What to make of a search. */
  enum Verdict {
    /** It leads to where the automaton is to stay. */
    WHOLE,
    /** It leads some of the way. */
    PART,
    /** It is no use, and there is something else to ask for. */
    AGAIN
  }

  /** What the last request was for. */
  private enum Target {
    /** The errand's end. */
    END,
    /** Somewhere to wait. */
    PLACE
  }

  /** An end that has moved no further than this is reached much the same way. */
  private static final double SAME_END = 10;

  private final Pilot.Chartroom charts;
  private final Lore lore = new Lore();
  private Optional<Detour> detour = Optional.empty();
  private Target target = Target.END;
  private boolean atALoss;
  private Optional<Hint> hint = Optional.empty();

  /** What a map of the whole field says of the way to {@code end}. */
  private record Hint(Vec3 end, Goal.Guide guide) {}

  Bearings(Pilot.Chartroom charts) {
    this.charts = charts;
  }

  /** What to ask for next on {@code errand}. */
  SearchRequest request(Errand errand, Abilities abilities, Pilot.Scene scene) {
    var aim = aim(errand, scene);
    lore.look(scene.blocks());
    lore.toward(aim.cell(), abilities.pace(), scene.tick());
    return SearchRequest.of(scene.self().pos(), aim.goal()).with(abilities).with(lore(abilities));
  }

  /** What is known of the way: by searches before and, where no search got to the end, a map. */
  private Goal.Guide lore(Abilities abilities) {
    if (hint.isEmpty() || target != Target.END) return lore;
    var guide = hint.orElseThrow().guide();
    var share = abilities.pace().walking();
    return (x, y, z) -> Math.max(lore.ticks(x, y, z), share * guide.ticks(x, y, z));
  }

  private Aim aim(Errand errand, Pilot.Scene scene) {
    var feet = scene.self().pos();
    detour = detour.filter(now -> !now.over(errand.end(), feet));
    if (hint.filter(now -> now.end().distance(errand.end()) > SAME_END).isPresent()) unguided();
    if (detour.filter(now -> now.strayed(errand.end())).isPresent()) {
      if (sealed(errand, scene)) detour.ifPresent(now -> now.follows(errand.end()));
      else detour = Optional.empty();
    }
    var place = detour.flatMap(now -> now.waitingAt(scene));
    if (place.isPresent()) {
      target = Target.PLACE;
      return Aim.cell(place.orElseThrow());
    }
    target = Target.END;
    return Aim.end(errand, scene.blocks());
  }

  /** Whether the last request was for the errand's end, so that there is no other to make. */
  boolean lastResort() {
    return target == Target.END;
  }

  /** Whether it looked long for a way and is only asking again. */
  boolean baffled() {
    return lastResort() && detour.filter(Detour::baffled).isPresent();
  }

  /** Whether nothing that was asked for leads on towards the errand's end. */
  boolean atALoss() {
    return atALoss;
  }

  /** Takes in what came of asking for {@link #request}. */
  Verdict learn(LivePath found, Errand errand, Pilot.Scene scene) {
    lore.learn(found.effort().lessons(), scene.tick());
    atALoss = target == Target.PLACE || !found.complete();
    return switch (target) {
      case PLACE -> returned(found, scene);
      case END -> ended(found, errand, scene);
    };
  }

  private Verdict returned(LivePath found, Pilot.Scene scene) {
    if (found.complete()) {
      if (!found.steps().isEmpty()) detour.ifPresent(now -> now.arrivesIn(scene, found.ticks()));
      return Verdict.WHOLE;
    }
    if (found.effort().shutIn()) detour = Optional.empty();
    return Verdict.PART;
  }

  private Verdict ended(LivePath found, Errand errand, Pilot.Scene scene) {
    if (found.complete()) {
      detour = Optional.empty();
      return Verdict.WHOLE;
    }
    if (found.effort().shutIn()) return shutOut(found, errand, scene);
    if (hint.isEmpty()) {
      hint =
          charts
              .guide(scene.self().pos(), errand.end(), scene.tick())
              .map(guide -> new Hint(errand.end(), guide));
      if (hint.isPresent()) return Verdict.AGAIN;
    }
    if (detour.isEmpty()) begin(errand, scene);
    var now = detour.orElseThrow();
    found.effort().lessons().nearest().ifPresent(now::note);
    return now.givesUp(scene) ? Verdict.AGAIN : Verdict.PART;
  }

  /** Everywhere there is to go has been looked at: the end is not to be had for now. */
  private Verdict shutOut(LivePath found, Errand errand, Pilot.Scene scene) {
    if (found.steps().isEmpty())
      return detour.filter(now -> now.givesUp(scene)).isPresent() ? Verdict.AGAIN : Verdict.PART;
    var now = detour.orElseGet(() -> new Detour(errand.end(), scene, true));
    now.note(found.steps().getLast().cell());
    now.arrivesIn(scene, found.ticks());
    detour = Optional.of(now);
    return Verdict.PART;
  }

  private void begin(Errand errand, Pilot.Scene scene) {
    var begun = new Detour(errand.end(), scene, sealed(errand, scene));
    begun.note(Starts.base(scene.self().pos()));
    detour = Optional.of(begun);
  }

  /** Whether a body at the errand's end could not get out to this one. */
  private boolean sealed(Errand errand, Pilot.Scene scene) {
    var end = Aim.end(errand, scene.blocks());
    if (!end.stands(scene.blocks())) return false;
    var back = Goal.within(Starts.base(scene.self().pos()), 1);
    var out = SearchRequest.of(end.cell().feet(), back);
    return charts.find(scene.blocks(), out).effort().shutIn();
  }

  /** Whether it is waiting, and it is time to see whether it still has to. */
  boolean due(Pilot.Scene scene) {
    return detour.filter(now -> now.due(scene)).isPresent();
  }

  /**
   * Lets go of the map's word for how far it is to some end, and of what was learned going by that:
   * if the map was wrong, ways that are short would go on seeming long wherever it is sent next.
   */
  private void unguided() {
    if (hint.isPresent()) lore.forget();
    hint = Optional.empty();
  }

  /** Lets go of where it was going. */
  void rest() {
    detour = Optional.empty();
    unguided();
  }
}
