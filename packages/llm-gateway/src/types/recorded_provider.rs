use super::{GatewayError, Provider};
use serde::{Deserialize, Serialize};

/// A provider identity in stored telemetry or policy records.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(untagged)]
pub enum RecordedProvider {
    Active(Provider),
    Retired(RetiredProvider),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RetiredProvider {
    #[serde(alias = "kimi")]
    Moonshot,
}

impl RecordedProvider {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Active(provider) => provider.as_str(),
            Self::Retired(RetiredProvider::Moonshot) => "moonshot",
        }
    }

    pub fn parse(raw: &str) -> Result<Self, GatewayError> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "moonshot" | "kimi" => Ok(Self::Retired(RetiredProvider::Moonshot)),
            _ => Provider::parse(raw).map(Self::Active),
        }
    }

    pub(crate) fn storage_labels(self) -> Vec<&'static str> {
        match self {
            Self::Active(provider) => vec![provider.as_str()],
            Self::Retired(RetiredProvider::Moonshot) => vec!["moonshot", "kimi"],
        }
    }
}

impl From<Provider> for RecordedProvider {
    fn from(provider: Provider) -> Self {
        Self::Active(provider)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retired_provider_labels_round_trip_only_as_records() -> Result<(), Box<dyn std::error::Error>>
    {
        let moonshot = RecordedProvider::Retired(RetiredProvider::Moonshot);
        for label in ["moonshot", "kimi"] {
            assert_eq!(RecordedProvider::parse(label)?, moonshot);
            let json = serde_json::to_value(label)?;
            assert_eq!(
                serde_json::from_value::<RecordedProvider>(json.clone())?,
                moonshot
            );
            assert!(Provider::parse(label).is_err());
            assert!(serde_json::from_value::<Provider>(json).is_err());
        }
        assert_eq!(serde_json::to_value(moonshot)?, "moonshot");
        assert_eq!(moonshot.storage_labels(), vec!["moonshot", "kimi"]);
        assert!(RecordedProvider::parse("invalid-provider").is_err());
        Ok(())
    }
}
