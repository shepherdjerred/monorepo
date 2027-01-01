package com.shepherdjerred.thestorm.settings.adapter.http;

import static java.nio.charset.StandardCharsets.UTF_8;
import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.net.URI;
import java.time.Instant;
import java.util.Base64;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

final class AccountLoginTest {

  @Test
  void matchesTheStormAccountV1SharedLoginVector() throws IOException {
    var mapper = JsonMapper.builder().build();
    try (var source =
        requireNonNull(
            getClass().getResourceAsStream("/contracts/storm-account-login-vector.json"))) {
      matchesVector(mapper.readValue(source, LoginVector.class));
    }
  }

  private static void matchesVector(LoginVector vector) {
    var key = Base64.getUrlDecoder().decode(vector.keyBase64Url());
    var signer =
        new AccountLogin(
            new AccountEndpoint(
                URI.create("http://localhost:7424"),
                URI.create("http://localhost:7425"),
                key,
                "synthetic"));
    var claims = vector.claims();
    var link =
        URI.create(
            signer.link(
                claims.playerId(), claims.nonce(), Instant.ofEpochSecond(claims.issuedAt())));
    assertThat(link.getPath()).isEqualTo("/login");
    assertThat(link.getQuery()).isEqualTo("t=%s.%s", vector.signingInput(), vector.signature());
  }

  @Test
  void aLinkForACodeLastsFiveMinutesAndIsNotAnAddress() {
    var origin = URI.create("http://localhost:7424");
    var signer = new AccountLogin(new AccountEndpoint(origin, origin, new byte[32], "synthetic"));
    var player = new UUID(0, 42);
    var link = signer.forCode(player, new UUID(1, 2), Instant.ofEpochSecond(1_000));
    var payload =
        new String(Base64.getUrlDecoder().decode(link.substring(0, link.indexOf('.'))), UTF_8);
    var claims = JsonMapper.builder().build().readValue(payload, Claims.class);
    assertThat(claims).isEqualTo(new Claims(1, player, new UUID(1, 2), 1_000, 1_300));
  }

  private record LoginVector(
      String keyBase64Url, Claims claims, String signingInput, String signature) {}

  private record Claims(int version, UUID playerId, UUID nonce, long issuedAt, long expiresAt) {}
}
