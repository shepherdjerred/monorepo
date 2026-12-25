use super::{
    PolicyEngine, check_global_and_key_kill_switches, check_key_permissions,
    check_provider_and_model_kill_switches,
};
use crate::types::limits::{RateAdmission, SoftLimit, release_admission};
use crate::types::{GatewayError, PolicyRejection, Provider, VirtualKeyRecord};
use std::collections::HashSet;

pub(crate) struct BatchPermit {
    pub(crate) soft_limits: Vec<SoftLimit>,
    admission: Option<RateAdmission>,
}

impl PolicyEngine {
    pub(crate) async fn authorize_anthropic_batch(
        &self,
        key: &VirtualKeyRecord,
        models: &HashSet<String>,
        estimated_tokens: u64,
    ) -> Result<BatchPermit, PolicyRejection> {
        let provider = Provider::Anthropic;
        let switches = self.store.list_kill_switches().await?;
        check_global_and_key_kill_switches(&switches, key)?;
        let aliases = self.store.list_aliases().await?;
        for model in models {
            if aliases
                .iter()
                .any(|alias| alias.enabled && alias.alias == *model)
            {
                return Err(GatewayError::BadRequest(
                    "Anthropic batch items require concrete models without gateway aliases"
                        .to_owned(),
                )
                .into());
            }
            check_provider_and_model_kill_switches(
                &switches,
                provider,
                Some(model),
                provider,
                Some(model),
            )?;
            check_key_permissions(key, provider, Some(model), Some(model))?;
        }
        Ok(BatchPermit {
            soft_limits: self.check_budgets(key, provider).await?,
            admission: self.admit(key, estimated_tokens).await?,
        })
    }

    /// Give back the estimate of a batch that was never sent.
    pub(crate) async fn release_batch(&self, permit: &BatchPermit) {
        release_admission(self.store.as_ref(), permit.admission.as_ref()).await;
    }
}
