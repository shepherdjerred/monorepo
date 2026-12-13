package com.shepherdjerred.thestorm.settings.adapter.http;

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

  private record LoginVector(
      String keyBase64Url, Claims claims, String signingInput, String signature) {}

  private record Claims(int version, UUID playerId, UUID nonce, long issuedAt, long expiresAt) {}
}
