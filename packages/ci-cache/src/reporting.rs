pub fn start() -> Option<sentry::ClientInitGuard> {
    errors_rust::sdk::start_server_reporting("CI cache")
}

#[cfg(test)]
mod tests {
    #[test]
    fn keeps_the_failure_and_removes_credentials() -> Result<(), serde_json::Error> {
        let event = serde_json::from_value(serde_json::json!({
            "logger": "ci_cache::store",
            "message": "write of entry failed: token=abc",
            "request": {"method": "PUT", "data": "body", "headers": {"x-any": "1"}},
            "user": {"id": "42", "email": "a@example.test"},
            "exception": {"values": [{
                "type": "Error",
                "value": "disk is full",
                "stacktrace": {"frames": [{"function": "run", "vars": {"body": "local"}}]}
            }]}
        }))?;
        let event = serde_json::to_value(errors_rust::sdk::scrub_server_event("CI cache", event))?;
        assert_eq!(event["message"], "write of entry failed: token=[REDACTED]");
        assert_eq!(event["tags"]["service"], "CI cache");
        assert_eq!(event["user"], serde_json::json!({"id": "42"}));
        assert_eq!(event["request"], serde_json::json!({"method": "PUT"}));
        let exception = &event["exception"]["values"][0];
        assert_eq!(exception["value"], "disk is full");
        assert_eq!(
            exception["stacktrace"]["frames"][0],
            serde_json::json!({"function": "run"})
        );
        Ok(())
    }
}
