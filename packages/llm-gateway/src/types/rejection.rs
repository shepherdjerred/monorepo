use super::GatewayError;

/// Why policy refused a request. The variants are the metric's label values, so they stay few and
/// never carry request data.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RejectionReason {
    BudgetDaily,
    BudgetWeekly,
    BudgetMonthly,
    BudgetProvider,
    BudgetGlobal,
    RpmLimit,
    TpmLimit,
    KillSwitch,
    ProviderDenied,
    ModelDenied,
    KeyDisabled,
    KeyExpired,
    RequestTooLarge,
}

impl RejectionReason {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::BudgetDaily => "budget_daily",
            Self::BudgetWeekly => "budget_weekly",
            Self::BudgetMonthly => "budget_monthly",
            Self::BudgetProvider => "budget_provider",
            Self::BudgetGlobal => "budget_global",
            Self::RpmLimit => "rpm_limit",
            Self::TpmLimit => "tpm_limit",
            Self::KillSwitch => "kill_switch",
            Self::ProviderDenied => "provider_denied",
            Self::ModelDenied => "model_denied",
            Self::KeyDisabled => "key_disabled",
            Self::KeyExpired => "key_expired",
            Self::RequestTooLarge => "request_too_large",
        }
    }
}

/// A failed policy evaluation. `reason` is absent when the check itself failed, for example
/// because storage was unavailable.
#[derive(Debug)]
pub struct PolicyRejection {
    pub reason: Option<RejectionReason>,
    pub error: GatewayError,
}

impl PolicyRejection {
    pub(crate) const fn new(reason: RejectionReason, error: GatewayError) -> Self {
        Self {
            reason: Some(reason),
            error,
        }
    }
}

impl From<GatewayError> for PolicyRejection {
    fn from(error: GatewayError) -> Self {
        Self {
            reason: None,
            error,
        }
    }
}

impl From<PolicyRejection> for GatewayError {
    fn from(rejection: PolicyRejection) -> Self {
        rejection.error
    }
}
