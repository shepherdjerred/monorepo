//! Steers requests that have a fallback away from a model that keeps failing.

use crate::types::RouteTarget;
use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::Duration;
use tokio::time::Instant;

const FAILURES_TO_OPEN: u32 = 5;
const PROBE_INTERVAL: Duration = Duration::from_secs(30);
/// How long a provider may leave a caller without an answer before it is to blame for the
/// caller giving up. Someone who leaves sooner may simply have changed their mind.
const PATIENCE: Duration = Duration::from_secs(30);
/// Failures this old say nothing about now. It also keeps misspelt models from piling up.
const FORGET_AFTER: Duration = Duration::from_secs(600);

#[derive(Debug)]
struct Circuit {
    consecutive_failures: u32,
    last_failure: Instant,
    /// Set while the circuit is open: when one request may next try the model.
    next_probe: Option<Instant>,
}

/// One circuit per provider and model, because one model can fail while its siblings answer.
/// Each replica keeps its own, so an outage is noticed by each separately.
#[derive(Debug, Default)]
pub(crate) struct CircuitBreaker {
    circuits: Mutex<HashMap<RouteTarget, Circuit>>,
}

impl CircuitBreaker {
    /// Whether to send a request to `target`. While its circuit is open, one request per
    /// interval gets through to see whether it has recovered.
    pub(crate) fn allows(&self, target: &RouteTarget) -> bool {
        let now = Instant::now();
        let mut circuits = self.circuits.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(next_probe) = circuits
            .get_mut(target)
            .and_then(|circuit| circuit.next_probe.as_mut())
        else {
            return true;
        };
        if now < *next_probe {
            return false;
        }
        *next_probe = now + PROBE_INTERVAL;
        true
    }

    /// Follow a request that is about to be sent.
    pub(crate) fn watch(&self, target: RouteTarget) -> Watch<'_> {
        Watch {
            breaker: self,
            target,
            asked_at: Instant::now(),
            answered: false,
        }
    }

    fn succeeded(&self, target: &RouteTarget) {
        let mut circuits = self.circuits.lock().unwrap_or_else(PoisonError::into_inner);
        circuits.remove(target);
    }

    fn failed(&self, target: &RouteTarget) {
        let now = Instant::now();
        let mut circuits = self.circuits.lock().unwrap_or_else(PoisonError::into_inner);
        circuits.retain(|_, circuit| now - circuit.last_failure < FORGET_AFTER);
        let circuit = circuits.entry(target.clone()).or_insert(Circuit {
            consecutive_failures: 0,
            last_failure: now,
            next_probe: None,
        });
        circuit.last_failure = now;
        circuit.consecutive_failures = circuit.consecutive_failures.saturating_add(1);
        if circuit.consecutive_failures >= FAILURES_TO_OPEN && circuit.next_probe.is_none() {
            circuit.next_probe = Some(now + PROBE_INTERVAL);
        }
    }
}

/// A request in flight. Dropping it means that the caller gave up before the answer started.
#[must_use]
pub(crate) struct Watch<'a> {
    breaker: &'a CircuitBreaker,
    target: RouteTarget,
    asked_at: Instant,
    answered: bool,
}

impl Watch<'_> {
    /// Note the status of the answer, or `None` for a lost connection.
    pub(crate) fn answered(mut self, status: Option<reqwest::StatusCode>) {
        self.answered = true;
        match status {
            // The key is over its limit, which says nothing about the model.
            Some(reqwest::StatusCode::TOO_MANY_REQUESTS) => {}
            Some(status) if !status.is_server_error() => self.breaker.succeeded(&self.target),
            _ => self.breaker.failed(&self.target),
        }
    }
}

impl Drop for Watch<'_> {
    fn drop(&mut self) {
        if !self.answered && self.asked_at.elapsed() >= PATIENCE {
            self.breaker.failed(&self.target);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::Provider;
    use reqwest::StatusCode;

    const FAILED: Option<StatusCode> = Some(StatusCode::BAD_GATEWAY);

    fn target(model: &str) -> RouteTarget {
        RouteTarget {
            provider: Provider::Openai,
            model: model.to_owned(),
        }
    }

    fn answer(breaker: &CircuitBreaker, statuses: &[Option<StatusCode>]) {
        for status in statuses {
            breaker.watch(target("a")).answered(*status);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn opens_after_consecutive_failures_and_lets_one_probe_through() {
        let breaker = CircuitBreaker::default();
        let allows = |model| breaker.allows(&target(model));
        answer(&breaker, &[FAILED, FAILED, FAILED, FAILED]);
        answer(&breaker, &[Some(StatusCode::OK)]);
        answer(&breaker, &[FAILED, FAILED, FAILED, None]);
        assert!(allows("a"), "a success resets the count");
        answer(&breaker, &[Some(StatusCode::TOO_MANY_REQUESTS)]);
        assert!(allows("a"), "a rate limit is not a failure");

        answer(&breaker, &[FAILED]);
        assert!(!allows("a"), "nor does a rate limit reset the count");
        assert!(allows("b"), "another model at the same provider");
        tokio::time::advance(PROBE_INTERVAL).await;
        assert!(allows("a"));
        assert!(!allows("a"), "only one probe at a time");

        answer(&breaker, &[FAILED]);
        assert!(!allows("a"));
        answer(&breaker, &[Some(StatusCode::OK)]);
        assert!(allows("a"));
    }

    #[tokio::test(start_paused = true)]
    async fn a_caller_who_gives_up_counts_only_after_a_long_wait() {
        let breaker = CircuitBreaker::default();
        for (waited, opens) in [(PATIENCE - Duration::from_secs(1), false), (PATIENCE, true)] {
            for _ in 0..FAILURES_TO_OPEN {
                let request = breaker.watch(target("a"));
                tokio::time::advance(waited).await;
                drop(request);
            }
            assert_eq!(!breaker.allows(&target("a")), opens, "{waited:?}");
        }
    }

    #[tokio::test(start_paused = true)]
    async fn old_failures_are_forgotten() {
        let breaker = CircuitBreaker::default();
        answer(&breaker, &[FAILED, FAILED, FAILED, FAILED]);
        tokio::time::advance(FORGET_AFTER).await;
        answer(&breaker, &[FAILED]);
        assert!(breaker.allows(&target("a")));
    }
}
