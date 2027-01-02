package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;

/** Puts the authored pieces of every structure together. */
final class Assembly {
  /** Height of one floor of a keep or storey of a spire, and of one flight of stairs. */
  private static final int FLOOR = 16;

  private static final int FLIGHT = 8;

  /** Nothing of a keep hangs lower. */
  private static final int LOWEST = -62;

  private final Variants variants;
  private final List<Site> sites;
  private final Towns towns;

  Assembly(Variants variants, List<Site> sites, Towns towns) {
    this.variants = variants;
    this.sites = sites;
    this.towns = towns;
  }

  /** In the order they are drawn. */
  List<Placed> pieces(Site s) {
    var stack = new Stack(Frame.of(s), s.kind().slug() + "/");
    switch (s.kind()) {
      case SKYPORT -> port(stack);
      case INVERTED_KEEP -> keep(s, stack);
      case STORM_SPIRE -> spire(stack);
      case SUNKEN_LIBRARY -> library(stack);
      case FROZEN_TITAN -> titan(number(s), stack);
      case CLOCKWORK_OBSERVATORY -> observatory(number(s), stack);
      case SKY_LEVIATHAN -> {
        stack.put("tail", Spine.end(s, false));
        stack.put("skull", Spine.end(s, true));
      }
      case GREAT_BRIDGE -> {
        stack.put("gate", Frame.gate(s, false));
        stack.put("gate", Frame.gate(s, true));
        stack.put("pier-head", BridgeLine.hall(s));
      }
      case GIANT_BEANSTALK -> {
        // A beanstalk is grown whole.
      }
      case VILLAGE -> stack.out.addAll(towns.pieces(s));
      default -> stack.out.add(new Placed(variants.dealt(s), s.line().from(), s.turn()));
    }
    return stack.out;
  }

  /** The pieces of one structure, in its own frame. */
  private final class Stack {
    private final Frame frame;
    private final String folder;
    private final List<Placed> out = new ArrayList<>();

    Stack(Frame frame, String folder) {
      this.frame = frame;
      this.folder = folder;
    }

    void put(String part, Frame at) {
      out.add(new Placed(variants.of(folder + part, at), at.at(), at.turn()));
    }

    void put(String part, int x, int y, int z) {
      var name = variants.of(folder + part, frame);
      out.add(new Placed(name, frame.place(x, y, z), frame.turn()));
    }

    void put(String part, int y) {
      put(part, 0, y, 0);
    }

    /** Some of the given rooms, in an order that belongs to the site. */
    List<String> rooms(int count, List<String> all) {
      var list = new ArrayList<>(all);
      Collections.shuffle(list, new Random(frame.seed()));
      return list.subList(0, count);
    }
  }

  /** How many of its kind were placed before it. Neighbouring numbers look different. */
  private int number(Site s) {
    return sites.stream().filter(o -> o.kind() == s.kind()).toList().indexOf(s);
  }

  private static void port(Stack to) {
    to.put("main", 0);
    to.put("airship", 19, 2, 28);
  }

  /**
   * Gate on the surface, shaft through the rock, then the keep hanging below with its floors in a
   * different order each time.
   */
  private static void keep(Site s, Stack to) {
    var under = s.floor() - s.y();
    to.put("gate", 0);
    to.put("crown", under);
    for (var y = under + FLIGHT; y <= -FLOOR; y += FLIGHT) to.put("shaft", y);
    var at = under - FLOOR;
    for (var floor : to.rooms(3, List.of("hall", "cells", "armoury"))) {
      if (s.y() + at - FLOOR - 56 <= LOWEST) break;
      to.put(floor, at);
      at -= FLOOR;
    }
    to.put("tip", at);
  }

  /** Base, two or three storeys in any order, summit. */
  private static void spire(Stack to) {
    to.put("base", 0);
    var y = 24;
    var storeys = 1 + to.frame.variant(2);
    for (var room : to.rooms(storeys, List.of("coil", "jars", "cage", "bell"))) {
      to.put(room, y);
      y += FLOOR;
    }
    to.put("summit", y);
  }

  /**
   * The stone book above, then rooms alternating right and left of the spine wall, each eight
   * lower.
   */
  private static void library(Stack to) {
    to.put("entrance", 0);
    var y = -18;
    var left = false;
    var all = List.of("stacks", "orrery", "cistern", "chart", "scriptorium");
    for (var room : to.rooms(1 + to.frame.variant(2), all)) {
      to.put(room + side(left), y);
      y -= FLIGHT;
      left = !left;
    }
    to.put("last" + side(left), y);
  }

  private static String side(boolean left) {
    return left ? "-left" : "-right";
  }

  /** Legs, then trunk, head and arms on one shared point. */
  private static void titan(int n, Stack to) {
    var stands = n % 2 == 0;
    var first = n % 4 < 2;
    to.put(stands ? "legs-standing" : "legs-kneeling", 0);
    var hips = stands ? 30 : 17;
    to.put("torso", hips);
    to.put(stands == first ? "head-horned" : "head-crested", hips);
    to.put(first ? "arm-raised" : "arm-shield", hips);
    to.put(stands == first ? "arm-halberd" : "arm-sword", hips);
  }

  /** Tower, one of three rooms, dome, and one of four sets of rings. */
  private static void observatory(int n, Stack to) {
    to.put("base", 0);
    to.put("middle-" + List.of("escapement", "lenses", "hourglass").get((n + n / 4) % 3), 0);
    to.put("dome", 0);
    to.put("rings-" + List.of("crossed", "fanned", "globe", "fallen").get(n % 4), 0);
  }
}
