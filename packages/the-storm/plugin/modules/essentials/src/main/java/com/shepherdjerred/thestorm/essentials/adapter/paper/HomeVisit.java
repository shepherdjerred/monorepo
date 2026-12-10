package com.shepherdjerred.thestorm.essentials.adapter.paper;

import java.util.concurrent.CompletableFuture;
import java.util.function.BooleanSupplier;
import java.util.function.Supplier;

/**
 * What lets a visitor keep going to a friend's shared home, asked again as the teleport runs. The
 * owner can unshare the home, or end the friendship, during the warmup.
 *
 * @param stillFriends whether the two are still friends; in memory, so asked at every check
 * @param stillShared whether the owner still shares that home at the same place; reads storage, so
 *     asked once after the warmup, before the visitor is charged
 */
record HomeVisit(BooleanSupplier stillFriends, Supplier<CompletableFuture<Boolean>> stillShared) {}
