package com.shepherdjerred.thestorm.skylands.domain.isles;

import java.util.List;

/** Where everything in the world stands, as the planner decided it. */
record IslesPlan(long seed, Lands lands, Built built, Road road) {
  /**
   * @param islands every island, in the order the planner made them
   * @param large the lands among them
   */
  record Lands(List<Island> islands, List<Island> large, List<Arch> arches) {
    Lands {
      islands = List.copyOf(islands);
      large = List.copyOf(large);
      arches = List.copyOf(arches);
    }
  }

  /**
   * @param structures in the order they are drawn
   */
  record Built(List<Structure> structures, List<Villages.Village> villages) {
    Built {
      structures = List.copyOf(structures);
      villages = List.copyOf(villages);
    }
  }
}
