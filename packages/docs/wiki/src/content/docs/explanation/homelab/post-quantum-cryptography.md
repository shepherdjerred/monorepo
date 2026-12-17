---
title: Post-quantum cryptography in the homelab
description: Why the homelab adopts hybrid key exchange and client-side archive encryption before changing certificate signatures.
---

The homelab protects recorded traffic with hybrid key exchange where peers
negotiate it, and encrypts long-lived archives before upload. Certificate
signatures have a separate migration because issuers and verifiers must agree
on the new format. This order addresses the risk of traffic captured today
and decrypted later. [Industry joint statement on post-quantum cryptography](https://openai.com/index/joint-statement-post-quantum-cryptography/)

## Hybrid key exchange follows the connection

`X25519MLKEM768` combines classical X25519 with ML-KEM-768. It retains the
protection of ML-KEM if X25519 is broken. The negotiated group depends on both
peers and applies to a single connection.

Cloudflare terminates browser TLS at its edge. The connection from the edge
to `cloudflared` negotiates independently. The pinned tunnel runtime prefers
hybrid exchange and can fall back for compatibility.
[Cloudflare TLS](https://developers.cloudflare.com/ssl/post-quantum-cryptography/),
[tunnel defaults](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/configure-tunnels/run-parameters/#post-quantum),
[tunnel image pin](https://github.com/shepherdjerred/monorepo/pull/5592).

Direct Caddy HTTPS, the Kubernetes and Talos APIs, and Bun's
SMTP STARTTLS listener also negotiated hybrid TLS in the homelab audit.
Bun and Node outbound TLS negotiated hybrid with a peer that offered it.
Shared runtime defaults are what let application code inherit this behavior.
[Go TLS defaults](https://go.dev/src/crypto/tls/common.go),
[SMTP TLS](https://github.com/shepherdjerred/monorepo/blob/main/packages/mail/src/server/smtp-server.ts),
[probe expectations](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/config/pq-probe-endpoints.ts).

Tailscale applies the same principle at the network layer. A tunnel uses its
hybrid WireGuard handshake when both peers support it. SSH negotiates its own
exchange on top of that tunnel. The macOS SSH configuration prefers hybrid
groups, and older SSH peers can still negotiate a classical group.
[Tailscale hybrid handshakes](https://tailscale.com/blog/pqc-key-exchange),
[macOS SSH policy](https://github.com/shepherdjerred/monorepo/pull/5599).

The audit measured classical X25519 on the Backblaze B2 S3 endpoint and on
Spilo PostgreSQL. Backblaze controls B2's handshake. PostgreSQL depends on the
OpenSSL version inside Spilo. The audited image uses OpenSSL 3.0, so this path
needs an image with hybrid TLS support before PostgreSQL can select a hybrid
group. [Probe expectations](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/config/pq-probe-endpoints.ts),
[OpenSSL 3.5 release notes](https://openssl-library.org/news/openssl-3.5-notes/),
[Spilo base-image proposal](https://github.com/zalando/spilo/pull/1236).

## How the guard detects fallback

The Temporal probe records the group that each configured endpoint actually
negotiates. It uses Node's group reporting because the audited Bun runtime's
reporting API returned an empty result for hybrid TLS.
Prometheus distinguishes classical fallback on a hybrid endpoint from a
failed or stale probe. Expected classical endpoints remain visible in the
metrics. Certificate-chain and hostname verification require separate
application checks. [Probe implementation](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/activities/infra/pq-probe/node-probe.ts),
[Prometheus rules](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/monitoring/monitoring/rules/platform/pq-key-exchange.ts).

## Archive encryption survives a transport change

Brim encrypts new session archives to a hybrid age recipient. The recipient
protects stored files across transfers and storage providers. Older files
retain their original X25519 protection until rewritten, so migration
depends on updating every writer and re-encrypting the older objects.
[Brim archive encryption](/how-to/sync-agent-history-across-machines/).

Velero encrypts both ZFS streams and backup metadata with age before upload.
SeaweedFS sends its backups through a local rclone crypt sidecar for the same
reason. Backblaze receives ciphertext, and restore uses keys retained by the
homelab. Backblaze's customer-managed server-side encryption sends the key
over the same connection as the backup, exposing both to the same transport
risk.
[Velero storage configuration](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/argo-applications/storage/velero.ts),
[SeaweedFS backup and restore](/how-to/restore-seaweedfs-objects-from-backblaze/),
[Backblaze SSE-C](https://www.backblaze.com/docs/cloud-storage-use-sse-with-customer-managed-keys-ssec).

## Why signatures follow key exchange

Key exchange protects the session secret. Certificate signatures authenticate
the peer. For private TLS, the cluster PKI design makes root replacement
possible by distributing overlapping trust anchors before switching the
signer. A future ML-DSA rollout also depends on cert-manager issuing the new
keys and every client validating the resulting chain. Go 1.27 supports
ML-DSA in X.509 and TLS, while cert-manager's Certificate API still lists RSA,
ECDSA, and Ed25519. The deployed Bun and PostgreSQL stacks also need to pass
chain verification with the selected algorithm. [Cluster PKI and CA rotation](/explanation/homelab/cluster-pki/),
[Go 1.27 release notes](https://go.dev/doc/go1.27#crypto_mldsa),
[cert-manager key algorithms](https://cert-manager.io/docs/reference/api-docs/#cert-manager.io/v1.PrivateKeyAlgorithm).

For public HTTPS, Let's Encrypt is developing Merkle Tree Certificates to
spread the cost of larger ML-DSA signatures across many certificates.
Adoption depends on issuance, ACME client support, browser trust, and the
TLS service that presents the certificate. Those dependencies make public
certificate migration a separate step from selecting a hybrid group.
[Let's Encrypt's algorithm plans](https://letsencrypt.org/2026/12/03/crypto-algorithms),
[Merkle Tree Certificate design](https://letsencrypt.org/2026/06/03/pq-certs).
