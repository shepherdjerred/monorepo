package com.shepherdjerred.thestorm.skylands.domain.isles;

import com.shepherdjerred.thestorm.skylands.domain.isles.Villages.Lot;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.StringJoiner;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.stream.Collectors;
import org.jspecify.annotations.Nullable;

/** Writes the plan that {@link PlanReader} reads. */
final class PlanWriter {
  private static final int NONE = -1;

  private final StringBuilder out = new StringBuilder();
  private final Map<Island, Integer> numbers = new HashMap<>();

  private PlanWriter() {}

  /**
   * Everything about one site.
   *
   * @param cells the blocks of a structure shaped for its gap; empty for any other
   */
  record Entry(Site site, List<Lot> lots, Work work, Map<Long, String> cells) {
    record Work(List<Placed> pieces, List<Spot> people) {}
  }

  static String write(Draft draft, List<Entry> entries, Road road) {
    var writer = new PlanWriter();
    writer.line("isles-plan", PlanReader.VERSION);
    writer.line("seed", draft.seed);
    writer.lands(draft);
    writer.line("sites", entries.size());
    entries.forEach(writer::site);
    writer.road(road);
    writer.line("end");
    return writer.out.toString();
  }

  private void line(Object... words) {
    out.append(Arrays.stream(words).map(PlanWriter::word).collect(Collectors.joining(" ")))
        .append('\n');
  }

  private static String word(Object value) {
    return value instanceof Spot at ? at.x() + " " + at.y() + " " + at.z() : value.toString();
  }

  private int number(Island i) {
    var number = numbers.get(i);
    if (number == null) throw new IllegalStateException("Island " + i.id + " has gone");
    return number;
  }

  // ---- islands -------------------------------------------------------------------------------

  private void lands(Draft draft) {
    line("islands", draft.islands.size());
    for (var i : draft.islands) {
      numbers.put(i, numbers.size());
      island(i);
    }
    line("lands", draft.lands.size());
    for (var i : draft.lands) line(number(i));
    line("arches", draft.arches.size());
    for (var a : draft.arches) line(foot(a.near()), foot(a.far()), a.thick(), a.rise());
  }

  private String foot(Arch.Foot foot) {
    return number(foot.island()) + " " + foot.along() + " " + foot.ground();
  }

  private void island(Island i) {
    var place = List.of(i.x, i.y, i.z, i.r, i.elong, i.cos, i.sin, i.height, i.depth);
    var biomes = i.biomes.stream().map(IsleBiome::name).collect(Collectors.joining(","));
    line(
        i.id,
        i.shape,
        i.seed,
        place.stream().map(String::valueOf).collect(Collectors.joining(" ")),
        i.family,
        i.lava ? 1 : 0,
        biomes);
    line("plots", i.plots.size());
    for (var p : i.plots) {
      var under = p.rock().under();
      line(
          p.at(),
          p.core(),
          p.edge().flat(),
          p.edge().blend(),
          p.rock().depth(),
          under.isPresent() ? under.getAsInt() : "-");
    }
    line("quays", i.quays.size());
    for (var q : i.quays) line(q.at(), q.turn(), q.half(), q.depth().back(), q.depth().rock());
  }

  // ---- structures ----------------------------------------------------------------------------

  private void site(Entry entry) {
    var s = entry.site();
    var other = s.other();
    line(
        s.kind(),
        number(s.host()),
        other == null ? "-" : number(other),
        s.line().from(),
        s.line().to(),
        s.turn(),
        s.floor(),
        s.seed());
    line("lots", entry.lots().size());
    for (var l : entry.lots()) line(l.at(), l.turn(), l.half());
    line("stamps", entry.work().pieces().size());
    for (var p : entry.work().pieces()) line(p.piece(), p.at(), p.turn());
    line("people", entry.work().people().size());
    for (var p : entry.work().people()) line(p);
    if (s.spans()) shaped(entry.cells());
  }

  private void shaped(Map<Long, String> cells) {
    var palette = List.copyOf(new TreeSet<>(cells.values()));
    line("palette", palette.size());
    palette.forEach(this::line);
    var numbered = new HashMap<String, Integer>();
    for (var state : palette) numbered.put(state, numbered.size());
    var chunks = new TreeMap<Long, List<Long>>();
    cells
        .keySet()
        .forEach(k ->
            chunks
                .computeIfAbsent(Grid.key(Cells.x(k) >> 4, Cells.z(k) >> 4), c -> new ArrayList<>())
                .add(k));
    line("parts", chunks.size());
    chunks.forEach((chunk, keys) -> {
      var low = keys.stream().mapToInt(Cells::y).min().orElseThrow();
      var high = keys.stream().mapToInt(Cells::y).max().orElseThrow();
      var values = new int[(high - low + 1) * BlockChunk.LAYER];
      Arrays.fill(values, NONE);
      for (var k : keys) {
        var row = (Cells.y(k) - low) * 16 + (Cells.z(k) & 15);
        values[row * 16 + (Cells.x(k) & 15)] =
            numbered.getOrDefault(cells.getOrDefault(k, ""), NONE);
      }
      line(Grid.keyX(chunk), Grid.keyZ(chunk), low, high, runs(values));
    });
  }

  // ---- road ----------------------------------------------------------------------------------

  private void road(Road road) {
    line("road", road.slabs().size());
    new TreeMap<>(road.slabs())
        .forEach((chunk, slab) -> {
          line(Grid.keyX(chunk), Grid.keyZ(chunk), slab.low(), slab.high());
          line(runs(column(slab, Road.Cell::half)));
          line(runs(column(slab, c -> List.of(Road.Band.values()).indexOf(c.band()))));
          line(runs(column(slab, c -> number(c.land()))));
        });
    line("lamps", road.lamps().size());
    for (var l : road.lamps()) line(l.feet(), number(l.land()));
  }

  /** One number of a cell of road. */
  @FunctionalInterface
  private interface Figure {
    int of(Road.Cell cell);
  }

  private static int[] column(Road.Slab slab, Figure figure) {
    var out = new int[BlockChunk.LAYER];
    for (var k = 0; k < out.length; k++) {
      Road.@Nullable Cell cell = slab.cell(k);
      out[k] = cell == null ? NONE : figure.of(cell);
    }
    return out;
  }

  /** Equal values in a row are written once, with their count. */
  private static String runs(int[] values) {
    var out = new StringJoiner(" ");
    for (var from = 0; from < values.length; ) {
      var to = from + 1;
      while (to < values.length && values[to] == values[from]) to++;
      var value = values[from] == NONE ? "-" : String.valueOf(values[from]);
      out.add(to - from > 1 ? value + "*" + (to - from) : value);
      from = to;
    }
    return out.toString();
  }
}
