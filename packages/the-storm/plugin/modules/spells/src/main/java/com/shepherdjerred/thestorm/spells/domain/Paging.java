package com.shepherdjerred.thestorm.spells.domain;

import java.util.List;
import java.util.Optional;

/**
 * One page of a list, counted from 1. An empty list still has one (empty) page.
 *
 * @param page this page
 * @param pages how many pages there are
 * @param from the first item's index on this page
 * @param to one past the last item's index on this page
 */
public record Paging(int page, int pages, int from, int to) {

  /**
   * Page {@code page} of {@code count} items, {@code size} to a page; empty when there is no such
   * page.
   */
  public static Optional<Paging> of(int count, int page, int size) {
    if (count < 0 || size < 1) {
      throw new IllegalArgumentException("count " + count + " or page size " + size);
    }
    var pages = Math.max(1, Math.ceilDiv(count, size));
    if (page < 1 || page > pages) {
      return Optional.empty();
    }
    var from = (page - 1) * size;
    return Optional.of(new Paging(page, pages, from, Math.min(count, from + size)));
  }

  /** This page's share of {@code items}, which must be the list that was counted. */
  public <T> List<T> slice(List<T> items) {
    return List.copyOf(items.subList(from, to));
  }

  public boolean hasPrevious() {
    return page > 1;
  }

  public boolean hasNext() {
    return page < pages;
  }
}
