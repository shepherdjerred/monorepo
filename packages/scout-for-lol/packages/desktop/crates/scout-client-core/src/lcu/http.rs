//! The bounded HTTP client behind both local League adapters.

use std::time::Duration;

use reqwest::Client;

use super::LcuError;

/// How long a client pointed at a test's own server may take to connect or
/// answer. Generous, so a busy machine cannot turn an answer into a timeout.
const TEST_SERVER_TIMEOUT: Duration = Duration::from_secs(60);

/// A client for a League process on this machine, whose certificate is
/// self-signed. `total` bounds a whole request, connecting included.
pub(super) fn bounded_client(connect: Duration, total: Duration) -> Result<Client, LcuError> {
    Client::builder()
        .danger_accept_invalid_certs(true)
        .connect_timeout(connect)
        .timeout(total)
        .build()
        .map_err(LcuError::BuildClient)
}

/// A client for a test's stand-in for a League process.
pub(super) fn test_server_client() -> Result<Client, LcuError> {
    bounded_client(TEST_SERVER_TIMEOUT, TEST_SERVER_TIMEOUT)
}
