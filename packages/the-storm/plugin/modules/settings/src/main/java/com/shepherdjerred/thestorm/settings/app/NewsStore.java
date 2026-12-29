package com.shepherdjerred.thestorm.settings.app;

import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Receipt inserts are independent of cursor updates. A slow read cannot acknowledge later news. */
public interface NewsStore {
  CompletableFuture<Void> publish(List<News> news);

  CompletableFuture<News.Inbox> inbox(UUID viewer);

  CompletableFuture<Void> mode(UUID viewer, News.Section section, News.Mode mode);

  CompletableFuture<Void> seen(UUID viewer, List<News> delivered);

  CompletableFuture<Void> reset(UUID viewer);
}
