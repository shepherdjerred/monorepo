//! Steers requests that have a fallback away from a provider that keeps failing.

use crate::types::Provider;
use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

const FAILURES_TO_OPEN: u32 = 5;
const PROBE_INTERVAL: Duration = Duration::from_secs(30);

#[derive(Debug, Default)]
struct Circuit {
    consecutive_failures: u32,
    /// Set while the circuit is open: when one request may next try the provider.
    next_probe: Option<Instant>,
}

/// Each replica keeps its own, so an outage is noticed by each separately.
#[derive(Debug, Default)]
pub(crate) struct CircuitBreaker {
    circuits: Mutex<HashMap<Provider, Circuit>>,
}

impl CircuitBreaker {
    /// Whether to send a request to `provider`. While its circuit is open, one request per
    /// interval gets through to see whether it has recovered.
    pub(crate) fn allows(&self, provider: Provider, now: Instant) -> bool {
        let mut circuits = self.circuits.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(next_probe) = circuits
            .get_mut(&provider)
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

    pub(crate) fn record(&self, provider: Provider, healthy: bool, now: Instant) {
        let mut circuits = self.circuits.lock().unwrap_or_else(PoisonError::into_inner);
        if healthy {
            circuits.remove(&provider);
            return;
        }
        let circuit = circuits.entry(provider).or_default();
        circuit.consecutive_failures = circuit.consecutive_failures.saturating_add(1);
        if circuit.consecutive_failures >= FAILURES_TO_OPEN && circuit.next_probe.is_none() {
            circuit.next_probe = Some(now + PROBE_INTERVAL);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_after_consecutive_failures_and_lets_one_probe_through() {
        let breaker = CircuitBreaker::default();
        let start = Instant::now();
        let provider = Provider::Openai;
        for _ in 1..FAILURES_TO_OPEN {
            breaker.record(provider, false, start);
        }
        breaker.record(provider, true, start);
        for _ in 1..FAILURES_TO_OPEN {
            breaker.record(provider, false, start);
        }
        assert!(
            breaker.allows(provider, start),
            "a success resets the count"
        );

        breaker.record(provider, false, start);
        assert!(!breaker.allows(provider, start));
        assert!(breaker.allows(Provider::Groq, start));
        let later = start + PROBE_INTERVAL;
        assert!(breaker.allows(provider, later));
        assert!(!breaker.allows(provider, later), "only one probe at a time");

        breaker.record(provider, false, later);
        assert!(!breaker.allows(provider, later));
        breaker.record(provider, true, later);
        assert!(breaker.allows(provider, later));
    }
}
