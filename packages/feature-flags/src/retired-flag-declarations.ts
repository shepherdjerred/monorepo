/** Audited unused keys, retired only in the active deployments where they exist. */
export const retiredFlagDeclarations = [
  { environment: "beta", namespace: "scout", key: "ai_reviews_enabled" },
  { environment: "prod", namespace: "scout", key: "ai_reviews_enabled" },
  { environment: "beta", namespace: "scout", key: "scout-tournament-api-mode" },
  {
    environment: "beta",
    namespace: "scout",
    key: "scout-tournament-max-open-lobbies",
  },
  {
    environment: "beta",
    namespace: "scout",
    key: "tournament_lobbies_enabled",
  },
  { environment: "beta", namespace: "scout", key: "weekly_parlays_enabled" },
  {
    environment: "beta",
    namespace: "scout",
    key: "scout_v2_progression_notifications_enabled",
  },
  {
    environment: "beta",
    namespace: "scout",
    key: "competition_builder_v2_enabled",
  },
  {
    environment: "prod",
    namespace: "scout",
    key: "scout_v2_progression_notifications_enabled",
  },
  {
    environment: "prod",
    namespace: "scout",
    key: "competition_builder_v2_enabled",
  },
  {
    environment: "prod",
    namespace: "temporal",
    key: "temporal-agent-chat-imessage-enabled",
  },
  {
    environment: "prod",
    namespace: "temporal",
    key: "temporal-agent-chat-imessage-owners",
  },
  // v1 match pipeline retirement: V2 owns post-match and prematch discovery
  // unconditionally, so neither ownership switch has a reader. Both were base
  // inventory flags, so each exists in both environments.
  {
    environment: "beta",
    namespace: "scout",
    key: "scout_v2_postmatch_ownership_enabled",
  },
  {
    environment: "beta",
    namespace: "scout",
    key: "scout_v2_prematch_ownership_enabled",
  },
  {
    environment: "prod",
    namespace: "scout",
    key: "scout_v2_postmatch_ownership_enabled",
  },
  {
    environment: "prod",
    namespace: "scout",
    key: "scout_v2_prematch_ownership_enabled",
  },
  // Dare v1/v2 retirement: Dares run only on v3 SQL contracts, so the v2
  // funding gate, extended-contract authoring and relational ScoutQL sources
  // have no reader. Each key was a base inventory flag, so it exists in both
  // environments.
  { environment: "beta", namespace: "scout", key: "dare_v2" },
  {
    environment: "beta",
    namespace: "scout",
    key: "dare_extended_contracts_enabled",
  },
  {
    environment: "beta",
    namespace: "scout",
    key: "scoutql_relational_enabled",
  },
  { environment: "prod", namespace: "scout", key: "dare_v2" },
  {
    environment: "prod",
    namespace: "scout",
    key: "dare_extended_contracts_enabled",
  },
  {
    environment: "prod",
    namespace: "scout",
    key: "scoutql_relational_enabled",
  },
  // Bryan Bucks ask no longer selects its own model (reader removed in
  // 1ddf8812fb). It was a base inventory flag, so it exists in both
  // environments.
  { environment: "beta", namespace: "scout", key: "scout-bucks-ask-model" },
  { environment: "prod", namespace: "scout", key: "scout-bucks-ask-model" },
  // Both published report lakes use the current physical schema. The final
  // schema-bridge cleanup removes the rollout reader; bridge images also stop
  // consulting this control once CURRENT points to the current layout.
  {
    environment: "beta",
    namespace: "scout",
    key: "scout-report-lake-schema-upgrade-enabled",
  },
  {
    environment: "prod",
    namespace: "scout",
    key: "scout-report-lake-schema-upgrade-enabled",
  },
  // These flags became unconditional after their readers were removed. Retire
  // the keys from their active prod deployments after the parent images are deployed.
  {
    environment: "prod",
    namespace: "storm",
    key: "storm-brain-classify-enabled",
  },
  {
    environment: "prod",
    namespace: "storm",
    key: "storm-brain-triage-enabled",
  },
  {
    environment: "prod",
    namespace: "alert-dashboard",
    key: "ops-digest-email-enabled",
  },
  // Scout Customs live nights were retired with the Discord Activity; the
  // read-only history page is gated by retained data, not this flag. It was a
  // base inventory flag with a production override, so it exists in both.
  { environment: "beta", namespace: "scout", key: "custom_nights_enabled" },
  { environment: "prod", namespace: "scout", key: "custom_nights_enabled" },
  // Tracker's one-time import endpoints were removed after the cutover, so the
  // import window has no reader.
  { environment: "prod", namespace: "tracker", key: "tracker-imports-enabled" },
  // Playlist links are enumerated without an application track cap.
  {
    environment: "prod",
    namespace: "streambot",
    key: "streambot-playlist-limit",
  },
  // The free-Dares release removed every economy reader. Beta economic work
  // is drained; the unused production controls never enabled this surface.
  { environment: "beta", namespace: "scout", key: "betting_enabled" },
  {
    environment: "beta",
    namespace: "scout",
    key: "betting_player_bet_outcome_dm_enabled",
  },
  {
    environment: "beta",
    namespace: "scout",
    key: "betting_settlement_dm_enabled",
  },
  { environment: "beta", namespace: "scout", key: "bucks_dares_enabled" },
  { environment: "beta", namespace: "scout", key: "bucks_transfers_enabled" },
  {
    environment: "beta",
    namespace: "scout",
    key: "scout-betting-parlay-ai-model",
  },
  { environment: "prod", namespace: "scout", key: "betting_enabled" },
  {
    environment: "prod",
    namespace: "scout",
    key: "betting_player_bet_outcome_dm_enabled",
  },
  {
    environment: "prod",
    namespace: "scout",
    key: "betting_settlement_dm_enabled",
  },
  { environment: "prod", namespace: "scout", key: "bucks_dares_enabled" },
  { environment: "prod", namespace: "scout", key: "bucks_transfers_enabled" },
  {
    environment: "prod",
    namespace: "scout",
    key: "scout-betting-parlay-ai-model",
  },
  // New match reports no longer carry feedback/help actions (reader removed in
  // #4087). It was a base inventory flag, so it exists in both environments.
  {
    environment: "beta",
    namespace: "scout",
    key: "scout_support_report_action_enabled",
  },
  {
    environment: "prod",
    namespace: "scout",
    key: "scout_support_report_action_enabled",
  },
  // Legacy single-sender alert email flags superseded by incident/digest pairs;
  // no code readers remain.
  {
    environment: "prod",
    namespace: "alert-dashboard",
    key: "alert-dashboard-email-from",
  },
  {
    environment: "prod",
    namespace: "alert-dashboard",
    key: "alert-dashboard-email-to",
  },
  // The Storm survival companions and storm-brain NPC conversation endpoints
  // were removed; both catalogs are prod-only active deployments.
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-companions-enabled",
  },
  {
    environment: "prod",
    namespace: "storm",
    key: "storm-brain-conversation-enabled",
  },
  {
    environment: "prod",
    namespace: "storm",
    key: "storm-brain-conversation-model",
  },
  // PR #5732 replaced Prettier with oxfmt (<1s uncached) and PR #5803 removed
  // the formatter cache mounts and flag reader from woodpecker-config-extension.
  // woodpecker is a prod-only active deployment.
  {
    environment: "prod",
    namespace: "woodpecker",
    key: "woodpecker-format-cache-enabled",
  },
  // The Storm's /crier and daily digest were removed with their only reader,
  // FlagsCrierGate. the-storm is a prod-only active deployment (minecraft/tsmc).
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-crier-enabled",
  },
  // Retired rollout and cutover flags whose consumer gates were removed;
  // each belongs to a prod-only active deployment.
  {
    environment: "prod",
    namespace: "woodpecker",
    key: "woodpecker-delivery-catalog-v2-enabled",
  },
  {
    environment: "prod",
    namespace: "tracker",
    key: "tracker-writes-enabled",
  },
  {
    environment: "prod",
    namespace: "streambot",
    key: "streambot-assistant-v2-enabled",
  },
  // API credit-balance tracking was dropped: neither provider exposes the
  // remaining balance to an API key, so the manual ledger has no reader.
  // temporal is a prod-only active deployment.
  {
    environment: "prod",
    namespace: "temporal",
    key: "temporal-api-credit-ledger",
  },
  // The durable-orchestration cutover is complete: #5683 removed the last
  // reader (orchestration-cutover.ts). It was a base inventory flag with beta
  // and prod overrides, so it exists in both environments.
  {
    environment: "beta",
    namespace: "scout",
    key: "scout_durable_orchestration_enabled",
  },
  {
    environment: "prod",
    namespace: "scout",
    key: "scout_durable_orchestration_enabled",
  },
  // Delivery v2 admits by catalog lifecycle; #6520 removed the server wiring
  // of v1's enable list, which nothing read. delivery is a prod-only active
  // deployment.
  {
    environment: "prod",
    namespace: "delivery",
    key: "delivery-enabled-environments",
  },
  // Community MVP Votes was removed in PR #5739 (AI-1351); zero code readers
  // remain in beta or production.
  { environment: "beta", namespace: "scout", key: "mvp_votes_enabled" },
  { environment: "prod", namespace: "scout", key: "mvp_votes_enabled" },
  // Unused Media flags confirmed for removal (AI-2419); media is a prod-only
  // active deployment.
  {
    environment: "prod",
    namespace: "media",
    key: "media-plex-event-hints-enabled",
  },
  {
    environment: "prod",
    namespace: "media",
    key: "media-shared-announcements-enabled",
  },
  {
    environment: "prod",
    namespace: "media",
    key: "media-shared-announcements-upgrades",
  },
  // Legacy Red Warfare (rwf/rwfbots) rename aliases superseded by canonical
  // the-storm-snd* / the-storm-sndbots* keys; the-storm is a prod-only active
  // deployment (minecraft/tsmc).
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwf-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwf-kits-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwf-killstreaks-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwf-candidate-visits-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwf-host-settings-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwf-match-flow-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwf-carry-over-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwf-death-feed-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwf-team-chat-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwf-spectator-tools-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwf-bomb-effects-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwf-stats-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwfbots-chat-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwfbots-learning-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-rwfbots-bonding-enabled",
  },
  {
    environment: "prod",
    namespace: "the-storm",
    key: "the-storm-skylands-launch-enabled",
  },
  // Temporal durable agent chats and Photon iMessage ingress were retired in
  // Iris Phase 5; temporal is a prod-only active deployment.
  {
    environment: "prod",
    namespace: "temporal",
    key: "temporal-agent-chat-discord-claude-default-model",
  },
  {
    environment: "prod",
    namespace: "temporal",
    key: "temporal-agent-chat-discord-codex-default-model",
  },
  {
    environment: "prod",
    namespace: "temporal",
    key: "temporal-agent-chat-imessage-claude-model",
  },
  {
    environment: "prod",
    namespace: "temporal",
    key: "temporal-agent-chat-imessage-codex-model",
  },
  {
    environment: "prod",
    namespace: "temporal",
    key: "temporal-agent-chat-photon-enabled",
  },
  {
    environment: "prod",
    namespace: "temporal",
    key: "temporal-agent-chat-photon-owners",
  },
] as const;
