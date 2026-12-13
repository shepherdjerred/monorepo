use std::borrow::Cow;
use std::sync::Arc;

fn scrub(mut event: sentry::protocol::Event<'static>) -> Option<sentry::protocol::Event<'static>> {
    event.user = None;
    event.request = None;
    event.breadcrumbs.values.clear();
    event.extra.clear();
    event.tags.clear();
    event.contexts.clear();
    event.server_name = None;
    event.transaction = None;
    event.culprit = None;
    event.logentry = None;
    event.threads.values.clear();
    event.message = Some(format!(
        "CI cache error in {}",
        event.logger.as_deref().unwrap_or("unknown")
    ));
    for exception in &mut event.exception.values {
        exception.value = Some("[redacted]".to_owned());
        for stack in [&mut exception.stacktrace, &mut exception.raw_stacktrace]
            .into_iter()
            .flatten()
        {
            stack.registers.clear();
            for frame in &mut stack.frames {
                frame.vars.clear();
                frame.abs_path = None;
                frame.pre_context.clear();
                frame.context_line = None;
                frame.post_context.clear();
            }
        }
    }
    Some(event)
}

pub fn start() -> Option<sentry::ClientInitGuard> {
    let dsn = std::env::var("BUGSINK_DSN").ok()?;
    if dsn.is_empty() {
        return None;
    }
    Some(sentry::init((
        dsn,
        sentry::ClientOptions {
            environment: Some(Cow::Owned(
                std::env::var("ENVIRONMENT").unwrap_or_else(|_| "production".to_owned()),
            )),
            release: std::env::var("VERSION").ok().map(Cow::Owned),
            send_default_pii: false,
            before_send: Some(Arc::new(scrub)),
            ..Default::default()
        },
    )))
}

#[cfg(test)]
mod tests {
    use super::scrub;

    #[test]
    fn scrubs_untrusted_event_fields() {
        let mut event = sentry::protocol::Event {
            logger: Some("ci_cache::store".to_owned()),
            message: Some("private input".to_owned()),
            request: Some(Default::default()),
            user: Some(Default::default()),
            ..Default::default()
        };
        event.extra.insert("secret".to_owned(), "private".into());
        let event = scrub(event);
        assert!(event.as_ref().is_some_and(|item| item.request.is_none()
            && item.user.is_none()
            && item.extra.is_empty()
            && item.message.as_deref() == Some("CI cache error in ci_cache::store")));
        println!("CI Cache: private request, user and extra removed; fixed error message retained");
    }

    #[test]
    fn removes_stack_locals_and_thread_data() -> Result<(), serde_json::Error> {
        let input = serde_json::json!({"exception":{"values":[{"type":"Error","value":"private message","stacktrace":{"frames":[{"function":"run","abs_path":"/private/path","vars":{"token":"private-token"},"context_line":"private-source"}]}}]},"threads":{"values":[{"id":1,"name":"private-thread"}]}});
        let event = serde_json::from_value(input)?;
        let output = serde_json::to_string(&scrub(event))?;
        assert!(!output.contains("private"));
        assert!(output.contains("run"));
        Ok(())
    }
}
