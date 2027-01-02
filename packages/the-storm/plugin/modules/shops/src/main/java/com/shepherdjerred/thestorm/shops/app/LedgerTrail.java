package com.shepherdjerred.thestorm.shops.app;

import java.util.ArrayList;
import java.util.List;

/**
 * What the ledger has answered so far for one trade: its payment and any refund. A trade the server
 * shut down before it settled is logged with this, so staff know whether money moved. Written from
 * the database thread, read on the main thread.
 */
public final class LedgerTrail {

  private final List<String> events = new ArrayList<>();
  private final java.util.UUID operation = java.util.UUID.randomUUID();
  private boolean unknown;
  private boolean escrowHeld;
  private boolean paymentCommitted;
  private boolean refundCommitted;

  java.util.UUID transferKey(String purpose) {
    return java.util.UUID.nameUUIDFromBytes(
        (operation + ":" + purpose).getBytes(java.nio.charset.StandardCharsets.UTF_8));
  }

  synchronized void uncertain(java.util.UUID key) {
    unknown = true;
    events.add("unable to verify transfer " + key);
  }

  synchronized boolean uncertain() {
    return unknown;
  }

  synchronized void record(String event) {
    events.add(event);
  }

  synchronized void paymentCommitted(String event) {
    paymentCommitted = true;
    events.add(event);
  }

  public synchronized boolean hasCommittedPayment() {
    return paymentCommitted;
  }

  synchronized void refundCommitted(String event) {
    refundCommitted = true;
    events.add(event);
  }

  public synchronized boolean hasCommittedRefund() {
    return refundCommitted;
  }

  /** The customer's items have actually left their inventory. */
  synchronized void escrowTaken() {
    escrowHeld = true;
  }

  /** The items reached the shop or were returned to the customer. */
  synchronized void escrowReleased() {
    escrowHeld = false;
  }

  /** Whether the server still holds items that staff may need to settle. */
  public synchronized boolean escrowHeld() {
    return escrowHeld;
  }

  /** The ledger's answers in order, or a note that none has arrived. */
  public synchronized String describe() {
    return events.isEmpty()
        ? "no ledger answer yet, so whether the payment committed is unknown"
        : String.join("; ", events);
  }
}
