package com.shepherdjerred.thestorm.spells.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

final class PagingTest {

  private static final List<Integer> HUNDRED_FORTY = IntStream.range(0, 140).boxed().toList();

  @Test
  void splitsAListIntoFullPagesAndARemainder() {
    var first = Paging.of(140, 1, 36).orElseThrow();
    var last = Paging.of(140, 4, 36).orElseThrow();

    assertThat(first.pages()).isEqualTo(4);
    assertThat(first.slice(HUNDRED_FORTY)).hasSize(36).startsWith(0).endsWith(35);
    assertThat(first.hasPrevious()).isFalse();
    assertThat(first.hasNext()).isTrue();
    assertThat(last.slice(HUNDRED_FORTY)).hasSize(32).startsWith(108).endsWith(139);
    assertThat(last.hasPrevious()).isTrue();
    assertThat(last.hasNext()).isFalse();
  }

  @Test
  void everyItemIsOnExactlyOnePage() {
    var seen =
        IntStream.rangeClosed(1, 4)
            .mapToObj(page -> Paging.of(140, page, 36).orElseThrow().slice(HUNDRED_FORTY))
            .flatMap(List::stream)
            .toList();

    assertThat(seen).isEqualTo(HUNDRED_FORTY);
  }

  @Test
  void anEmptyListHasOneEmptyPage() {
    var only = Paging.of(0, 1, 10).orElseThrow();

    assertThat(only.pages()).isEqualTo(1);
    assertThat(only.slice(List.of())).isEmpty();
  }

  @Test
  void pagesOutsideTheListDoNotExist() {
    assertThat(Paging.of(140, 0, 36)).isEmpty();
    assertThat(Paging.of(140, 5, 36)).isEmpty();
    assertThatThrownBy(() -> Paging.of(10, 1, 0)).isInstanceOf(IllegalArgumentException.class);
  }
}
