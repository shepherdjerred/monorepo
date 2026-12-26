pub fn start() -> Option<sentry::ClientInitGuard> {
    errors_rust::sdk::start_server_reporting("llm-gateway")
}

#[cfg(test)]
mod tests {
    #[test]
    fn scrubs_untrusted_event_fields() {
        let mut event = sentry::protocol::Event {
            logger: Some("llm_gateway::reverse_proxy".to_owned()),
            message: Some("private prompt".to_owned()),
            request: Some(Default::default()),
            user: Some(Default::default()),
            ..Default::default()
        };
        event.extra.insert("secret".to_owned(), "private".into());
        let event = errors_rust::sdk::scrub_server_event("llm-gateway", event);
        assert!(event.as_ref().is_some_and(|item| item.request.is_none()
            && item.user.is_none()
            && item.extra.is_empty()
            && item.message.as_deref() == Some("llm-gateway error in llm_gateway::reverse_proxy")));
    }

    #[test]
    fn removes_stack_locals_and_thread_data() -> Result<(), serde_json::Error> {
        let input = serde_json::json!({"exception":{"values":[{"type":"Error","value":"private message","stacktrace":{"frames":[{"function":"run","abs_path":"/private/path","vars":{"token":"private-token"},"context_line":"private-source"}]}}]},"threads":{"values":[{"id":1,"name":"private-thread"}]}});
        let event = serde_json::from_value(input)?;
        let output =
            serde_json::to_string(&errors_rust::sdk::scrub_server_event("llm-gateway", event))?;
        assert!(!output.contains("private"));
        assert!(output.contains("run"));
        Ok(())
    }
}
