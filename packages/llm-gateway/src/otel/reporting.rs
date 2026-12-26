pub fn start() -> Option<sentry::ClientInitGuard> {
    errors_rust::sdk::start_server_reporting("llm-gateway")
}

#[cfg(test)]
mod tests {
    #[test]
    fn keeps_the_failure_and_removes_credentials() -> Result<(), serde_json::Error> {
        let event = serde_json::from_value(serde_json::json!({
            "logger": "llm_gateway::reverse_proxy",
            "message": "upstream openai failed: token=abc",
            "request": {"method": "POST", "data": "body", "headers": {"x-any": "1"}},
            "user": {"id": "42", "email": "a@example.test"},
            "exception": {"values": [{
                "type": "Error",
                "value": "upstream timed out",
                "stacktrace": {"frames": [{"function": "run", "vars": {"token": "private-token"}}]}
            }]}
        }))?;
        let event =
            serde_json::to_value(errors_rust::sdk::scrub_server_event("llm-gateway", event))?;
        assert_eq!(event["message"], "upstream openai failed: token=[REDACTED]");
        assert_eq!(event["tags"]["service"], "llm-gateway");
        assert_eq!(event["user"], serde_json::json!({"id": "42"}));
        assert_eq!(event["request"], serde_json::json!({"method": "POST"}));
        let exception = &event["exception"]["values"][0];
        assert_eq!(exception["value"], "upstream timed out");
        assert_eq!(
            exception["stacktrace"]["frames"][0],
            serde_json::json!({"function": "run"})
        );
        Ok(())
    }
}
