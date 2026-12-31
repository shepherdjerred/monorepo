package com.shepherdjerred.thestorm.tickets.app;

/** Published to Agent only when this server has a reconciled Support writer receipt. */
public record SupportTicketWriter(String environment, String server) {
  public SupportTicketWriter {
    if (!environment.equals("beta") && !environment.equals("prod")) {
      throw new IllegalArgumentException("Expected beta or prod Support ticket authority");
    }
    TicketConfig.validateServerId(server);
  }
}
