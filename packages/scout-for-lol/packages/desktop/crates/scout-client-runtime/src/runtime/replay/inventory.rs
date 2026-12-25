//! Telling the server which replays this device holds.

use scout_client_core::diagnostics::Diagnostics;
use scout_client_core::outbox::ObservationOutbox;
use scout_client_core::protocol::ObservationKind;
use std::collections::HashMap;

use super::super::observe::{ObservationSlot, enqueue_resource_if_changed};

/// Replays reported to the server in one inventory observation.
pub(super) const REPLAY_INVENTORY_LIMIT: u32 = 100;

/// Tell the server which replays this device holds.
///
/// The server cannot see a machine's disk. Until it is told, a replay exists
/// only in the moment the device happens to offer it, so a game that could not
/// be vouched for at that moment is forgotten rather than revisited. Reporting
/// the inventory turns that into something the server can come back to once
/// Riot archives the match.
///
/// Carries the content digest and the game id — both already cross the wire on
/// every upload — and no path, because where a file sits on disk is not the
/// server's business.
pub(in crate::runtime) fn report_replay_inventory(
    outbox: &ObservationOutbox,
    payloads: &mut HashMap<String, Vec<u8>>,
    local_puuid: Option<&str>,
    diagnostics: &Diagnostics,
) -> Result<(), String> {
    let inventory = outbox
        .replay_inventory(REPLAY_INVENTORY_LIMIT)
        .map_err(|error| error.to_string())?;
    if inventory.is_empty() {
        return Ok(());
    }
    let payload = serde_json::json!({
        "replays": inventory
            .iter()
            .map(|row| {
                serde_json::json!({
                    "gameId": row.game_id,
                    "digest": row.digest,
                    "state": row.state,
                })
            })
            .collect::<Vec<_>>(),
    });
    enqueue_resource_if_changed(
        outbox,
        payloads,
        ObservationSlot::named("replay_status", ObservationKind::ReplayStatus),
        &payload,
        local_puuid,
        diagnostics,
    )
}
