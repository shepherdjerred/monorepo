//! What happened when a request moved on from a provider that failed.

use super::Provider;

/// Why the request left a provider.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FallbackReason {
    Status(u16),
    Unreachable,
    /// The connection broke after the request was sent.
    Interrupted,
    /// The provider had been failing, so it was not asked.
    CircuitOpen,
    /// The provider cannot take this kind of request, so it was not asked.
    Unsupported,
}

impl FallbackReason {
    /// A metric label. Unusual statuses share one.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Status(429) => "http_429",
            Self::Status(500) => "http_500",
            Self::Status(502) => "http_502",
            Self::Status(503) => "http_503",
            Self::Status(529) => "http_529",
            Self::Status(400..=499) => "http_4xx",
            Self::Status(_) => "http_other",
            Self::Unreachable => "unreachable",
            Self::Interrupted => "interrupted",
            Self::CircuitOpen => "circuit_open",
            Self::Unsupported => "unsupported",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum FallbackOutcome {
    Served,
    Failed(FallbackReason),
    /// Policy does not let this key use the target now.
    Denied,
    /// The target cannot take this kind of request.
    Unsupported,
    CircuitOpen,
}

impl FallbackOutcome {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Served => "served",
            Self::Failed(_) => "failed",
            Self::Denied => "denied",
            Self::Unsupported => "unsupported",
            Self::CircuitOpen => "circuit_open",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FallbackAttempt {
    pub from: Provider,
    pub to: Provider,
    pub reason: FallbackReason,
    pub outcome: FallbackOutcome,
}
