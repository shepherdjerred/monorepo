package com.shepherdjerred.thestorm.skygear.domain;

import java.util.Arrays;
import java.util.List;
import java.util.stream.Collectors;

/**
 * One block of a bridge or vent.
 *
 * @param at where it is
 * @param data its block state, such as {@code minecraft:spruce_slab[type=top]}
 */
public record Piece(Cell at, String data) {

  private static final String BETWEEN = ";";

  /** Several pieces as one line of text, for the database and for chunk data. */
  public static String write(List<Piece> pieces) {
    return pieces.stream()
        .map(piece -> piece.at.x() + " " + piece.at.y() + " " + piece.at.z() + " " + piece.data)
        .collect(Collectors.joining(BETWEEN));
  }

  /** The pieces {@link #write} wrote. */
  public static List<Piece> read(String text) {
    return text.isEmpty()
        ? List.of()
        : Arrays.stream(text.split(BETWEEN, -1)).map(Piece::readOne).toList();
  }

  private static Piece readOne(String text) {
    var parts = text.split(" ", -1);
    if (parts.length != 4) {
      throw new IllegalArgumentException("not a piece: " + text);
    }
    return new Piece(
        new Cell(
            Integer.parseInt(parts[0]), Integer.parseInt(parts[1]), Integer.parseInt(parts[2])),
        parts[3]);
  }
}
