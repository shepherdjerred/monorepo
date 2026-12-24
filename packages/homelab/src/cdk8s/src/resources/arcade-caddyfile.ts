import { HSTS_HEADER } from "@shepherdjerred/homelab/cdk8s/src/misc/static-site-headers.ts";

/**
 * Shared by the Arcade chart and the Caddy image parser smoke check. Arcade
 * bypasses the Cloudflare proxy that adds HSTS to the zone's other sites, so
 * its own edge sets the header.
 */
export function arcadeCaddyfile(upstream: string): string {
  return `{
  admin off
  http_port 8080
  https_port 8443
  servers {
    protocols h1 h2
  }
}

(controller) {
  @metrics path /metrics /metrics/*
  respond @metrics 404
  reverse_proxy ${upstream} {
    flush_interval -1
  }
}

(public-tls) {
  tls {
    issuer acme {
      disable_tlsalpn_challenge
    }
  }
}

# Keep tunnel recovery and HTTP-01 issuance independent of the public TLS listener.
# Health and challenge requests remain independent of controller host matching.
http://:8082 {
  handle /healthz {
    respond "ok" 200
  }
  handle /.well-known/acme-challenge/* {
    reverse_proxy 127.0.0.1:8080
  }
  @unknown not host arcade.sjer.red
  handle @unknown {
    respond 404
  }
  handle {
    import controller
  }
}

https://arcade.sjer.red {
  import public-tls
  header Strict-Transport-Security "${HSTS_HEADER}"
  import controller
}

`;
}
