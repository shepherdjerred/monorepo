use super::*;

#[test]
fn batch_collections_and_noncanonical_paths_never_fall_through() -> Result<(), GatewayError> {
    assert!(matches!(
        BatchRoute::from_path(&Method::POST, "/v1/messages/batches/")?,
        Some(BatchRoute::Create)
    ));
    assert!(matches!(
        BatchRoute::from_path(&Method::GET, "v1/messages/batches")?,
        Some(BatchRoute::Unsupported)
    ));
    assert!(matches!(
        BatchRoute::from_path(&Method::GET, "v1/messages/batches/msgbatch_A/results")?,
        Some(BatchRoute::Results(_))
    ));
    assert!(matches!(
        BatchRoute::from_path(&Method::DELETE, "v1/messages/batches/msgbatch_A")?,
        Some(BatchRoute::Delete(_))
    ));
    assert!(BatchRoute::from_path(&Method::POST, "v1/foo/../messages/batches").is_err());
    assert!(BatchRoute::from_path(&Method::POST, "v1/messages%2Fbatches").is_err());
    assert!(BatchRoute::from_path(&Method::POST, "v1/messages/count_tokens")?.is_none());
    Ok(())
}
