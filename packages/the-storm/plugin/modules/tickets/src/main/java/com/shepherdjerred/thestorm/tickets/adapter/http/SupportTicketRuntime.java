package com.shepherdjerred.thestorm.tickets.adapter.http;

import com.shepherdjerred.thestorm.core.flags.FlagsClient;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.tickets.adapter.http.SupportTicketClient.Environment;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketLinks;
import com.shepherdjerred.thestorm.tickets.app.SupportTicketWriter;
import com.shepherdjerred.thestorm.tickets.app.TicketConfig;
import java.net.URI;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Function;

/** Runtime resources for the exact Support writer selected by the reconciled SQLite receipt. */
public record SupportTicketRuntime(SupportTicketStore store, SupportTicketResetClient reset)
    implements AutoCloseable {
  public static SupportTicketRuntime open(
      Settings settings, SupportTicketLinks links, PlayerNames names) {
    var requester =
        new SupportTicketClient(
            settings.origin(), settings.intake(), settings.environment(), settings.tickets());
    var staff =
        new SupportStaffTicketClient(
            settings.origin(), settings.staff(), settings.environment(), settings.tickets());
    var store =
        new SupportTicketStore(
            new SupportTicketStore.Clients(requester, staff), links, names, UUID::randomUUID);
    var reset =
        new SupportTicketResetClient(
            settings.origin(), settings.erase(), settings.environment(), settings.tickets());
    return new SupportTicketRuntime(store, reset);
  }

  public record Settings(
      TicketConfig tickets, Environment environment, URI origin, Credentials credentials) {
    public static Settings from(
        SupportTicketWriter writer, TicketConfig tickets, Function<String, Optional<String>> env) {
      var stage = FlagsClient.deploymentStage(required(env, "FLAGS_DEPLOYMENT"));
      if (!stage.equals(writer.environment()) || !writer.server().equals(tickets.serverId())) {
        throw new IllegalStateException(
            "The Support receipt does not match this Paper environment");
      }
      var environment = stage.equals("prod") ? Environment.PRODUCTION : Environment.BETA;
      var origin = URI.create(required(env, "TSMC_SUPPORT_ORIGIN"));
      var credentials =
          new Credentials(
              required(env, "TSMC_SUPPORT_INTAKE_TOKEN"),
              required(env, "TSMC_SUPPORT_STAFF_TOKEN"),
              required(env, "TSMC_SUPPORT_ERASE_TOKEN"));
      return new Settings(tickets, environment, origin, credentials);
    }

    private static String required(Function<String, Optional<String>> env, String name) {
      return env.apply(name)
          .filter(value -> !value.isBlank())
          .orElseThrow(() -> new IllegalStateException("Missing Paper Support bootstrap: " + name));
    }

    private String intake() {
      return credentials.intake();
    }

    private String staff() {
      return credentials.staff();
    }

    private String erase() {
      return credentials.erase();
    }
  }

  /** The credentials stay in the adapter and are never interpolated into diagnostics. */
  public record Credentials(String intake, String staff, String erase) {
    public Credentials {
      validate(intake);
      validate(staff);
      validate(erase);
      if (intake.equals(staff) || intake.equals(erase) || staff.equals(erase)) {
        throw new IllegalStateException("Paper Support roles require distinct credentials");
      }
    }

    private static void validate(String token) {
      if (token.length() < 32 || !token.matches("[!-~]+")) {
        throw new IllegalStateException("Invalid Paper Support credential");
      }
    }

    @Override
    public String toString() {
      return "Support credentials";
    }
  }

  @Override
  public void close() {
    try (store;
        reset) {
      // Both HTTP resources are owned by this runtime.
    }
  }
}
