package com.shepherdjerred.thestorm.npcs.domain.work;

import com.shepherdjerred.thestorm.npcs.domain.content.ContentFile.SpotEntry;
import java.util.List;
import java.util.Map;

/** Exact positions and states captured from the approved Spawn work sites. */
public record ProfessionFile(Map<String, JobEntry> jobs) {
  public ProfessionFile {
    jobs = Map.copyOf(jobs);
  }

  /** A worker's daytime shift, standing point, and limited resource footprint. */
  public record JobEntry(
      String kind, String from, String to, SpotEntry station, List<CellEntry> blocks) {
    public JobEntry {
      blocks = List.copyOf(blocks);
    }
  }

  /** One observed and approved resource block. */
  public record CellEntry(int x, int y, int z, String expected) {}
}
