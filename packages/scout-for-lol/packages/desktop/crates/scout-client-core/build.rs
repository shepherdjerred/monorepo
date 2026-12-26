//! Generates the Rust side of the shared Scout Client wire contract.

use std::{
    collections::BTreeSet,
    env,
    error::Error,
    fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
};

use serde::Deserialize;

#[path = "../../build-support/proactive_coach.rs"]
mod proactive_coach;
#[path = "../../build-support/release_version.rs"]
mod release_version;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProtocolContract {
    protocol_version: u16,
    observation_schema_version: u16,
    max_batch_bytes: usize,
    max_batch_observations: usize,
    payload: PayloadLimits,
    envelope_string_max_bytes: EnvelopeStringLimits,
    observation_kinds: Vec<String>,
    live_game_recording: LiveGameRecordingContract,
    quarantine_reasons: Vec<String>,
    client_upgrade_required: ClientUpgradeRequiredContract,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LiveGameRecordingContract {
    max_payload_bytes: usize,
    forbidden_key_fragments: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ClientUpgradeRequiredContract {
    http_status: u16,
    error: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PayloadLimits {
    max_depth: usize,
    max_array_items: usize,
    max_object_keys: usize,
    max_string_bytes: usize,
    max_key_bytes: usize,
    unsafe_keys: Vec<String>,
    credential_key_fragments: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EnvelopeStringLimits {
    app_version: usize,
    league_patch: usize,
    platform_id: usize,
    local_puuid: usize,
    lobby_id: usize,
    game_id: usize,
}

fn invalid_contract(message: impl Into<String>) -> io::Error {
    io::Error::new(ErrorKind::InvalidData, message.into())
}
fn require_positive(name: &str, value: usize) -> Result<(), io::Error> {
    if value == 0 {
        return Err(invalid_contract(format!("{name} must be positive")));
    }
    Ok(())
}

fn rust_variant(kind: &str) -> Result<String, io::Error> {
    if kind.is_empty()
        || !kind
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'_')
        || kind.split('_').any(str::is_empty)
    {
        return Err(invalid_contract(format!(
            "observation kind {kind:?} must be lowercase snake_case"
        )));
    }

    let mut variant = String::new();
    for word in kind.split('_') {
        let mut characters = word.chars();
        let first = characters
            .next()
            .ok_or_else(|| invalid_contract("observation kind contains an empty word"))?;
        variant.extend(first.to_uppercase());
        variant.extend(characters);
    }
    Ok(variant)
}

fn quoted_slice(values: &[String]) -> String {
    values
        .iter()
        .map(|value| format!("{value:?}"))
        .collect::<Vec<_>>()
        .join(", ")
}

fn rust_usize(value: usize) -> String {
    let digits = value.to_string();
    let mut literal = String::with_capacity(digits.len() + digits.len() / 3);
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            literal.push('_');
        }
        literal.push(digit);
    }
    literal
}

fn validate_contract(contract: &ProtocolContract) -> Result<(), io::Error> {
    require_positive("protocolVersion", usize::from(contract.protocol_version))?;
    require_positive(
        "observationSchemaVersion",
        usize::from(contract.observation_schema_version),
    )?;
    for (name, value) in [
        ("maxBatchBytes", contract.max_batch_bytes),
        ("maxBatchObservations", contract.max_batch_observations),
        ("payload.maxDepth", contract.payload.max_depth),
        ("payload.maxArrayItems", contract.payload.max_array_items),
        ("payload.maxObjectKeys", contract.payload.max_object_keys),
        ("payload.maxStringBytes", contract.payload.max_string_bytes),
        ("payload.maxKeyBytes", contract.payload.max_key_bytes),
        (
            "envelopeStringMaxBytes.appVersion",
            contract.envelope_string_max_bytes.app_version,
        ),
        (
            "envelopeStringMaxBytes.leaguePatch",
            contract.envelope_string_max_bytes.league_patch,
        ),
        (
            "envelopeStringMaxBytes.platformId",
            contract.envelope_string_max_bytes.platform_id,
        ),
        (
            "envelopeStringMaxBytes.localPuuid",
            contract.envelope_string_max_bytes.local_puuid,
        ),
        (
            "envelopeStringMaxBytes.lobbyId",
            contract.envelope_string_max_bytes.lobby_id,
        ),
        (
            "envelopeStringMaxBytes.gameId",
            contract.envelope_string_max_bytes.game_id,
        ),
    ] {
        require_positive(name, value)?;
    }
    if contract.max_batch_bytes <= 19 {
        return Err(invalid_contract(
            "maxBatchBytes must exceed envelope overhead",
        ));
    }
    if contract.payload.unsafe_keys.is_empty() {
        return Err(invalid_contract("payload.unsafeKeys must not be empty"));
    }
    if contract.payload.credential_key_fragments.is_empty()
        || contract
            .payload
            .credential_key_fragments
            .iter()
            .any(|fragment| {
                fragment.is_empty() || !fragment.bytes().all(|byte| byte.is_ascii_lowercase())
            })
    {
        return Err(invalid_contract(
            "payload.credentialKeyFragments must be non-empty lowercase ASCII words",
        ));
    }
    if contract.observation_kinds.is_empty() {
        return Err(invalid_contract("observationKinds must not be empty"));
    }
    if contract.quarantine_reasons.is_empty() {
        return Err(invalid_contract("quarantineReasons must not be empty"));
    }
    // Released clients read 401 as revocation and 409 as replay deferral, so
    // the upgrade refusal must be some other client error.
    let upgrade_status = contract.client_upgrade_required.http_status;
    if !(400..=499).contains(&upgrade_status) || matches!(upgrade_status, 401 | 409) {
        return Err(invalid_contract(
            "clientUpgradeRequired.httpStatus must be a 4xx other than 401 or 409",
        ));
    }
    if contract.client_upgrade_required.error.is_empty() {
        return Err(invalid_contract(
            "clientUpgradeRequired.error must not be empty",
        ));
    }
    Ok(())
}

fn enum_variants(values: &[String], label: &str) -> Result<String, io::Error> {
    let mut seen_kinds = BTreeSet::new();
    let mut variants = Vec::with_capacity(values.len());
    for kind in values {
        if !seen_kinds.insert(kind) {
            return Err(invalid_contract(format!("{label} {kind:?} is duplicated")));
        }
        variants.push(format!(
            "    /// The `{kind}` {label}.\n    #[serde(rename = {kind:?})]\n    {}",
            rust_variant(kind)?,
        ));
    }
    Ok(variants.join(",\n"))
}

fn render_contract(contract: &ProtocolContract) -> Result<String, io::Error> {
    Ok(format!(
        r"// Generated from protocol.contract.json by build.rs. Do not edit.
/// Current wire protocol version.
pub const PROTOCOL_VERSION: u16 = {};
/// Current observation envelope schema version.
pub const OBSERVATION_SCHEMA_VERSION: u16 = {};
/// Maximum JSON request body accepted by the Scout ingress route.
pub const MAX_OBSERVATION_BATCH_BYTES: usize = {};
/// Maximum observations accepted in one ordered batch.
pub const MAX_OBSERVATION_BATCH_ITEMS: usize = {};
const MAX_JSON_DEPTH: usize = {};
const MAX_ARRAY_ITEMS: usize = {};
const MAX_OBJECT_KEYS: usize = {};
const MAX_STRING_BYTES: usize = {};
const MAX_KEY_BYTES: usize = {};
const UNSAFE_KEYS: &[&str] = &[{}];
const CREDENTIAL_KEY_FRAGMENTS: &[&str] = &[{}];
const APP_VERSION_MAX_BYTES: usize = {};
const LEAGUE_PATCH_MAX_BYTES: usize = {};
const PLATFORM_ID_MAX_BYTES: usize = {};
const LOCAL_PUUID_MAX_BYTES: usize = {};
pub(crate) const LOBBY_ID_MAX_BYTES: usize = {};
const GAME_ID_MAX_BYTES: usize = {};
/// Most serialized bytes of one `live_game_recording` payload.
pub const LIVE_GAME_RECORDING_MAX_PAYLOAD_BYTES: usize = {};
/// Lowercase key-name fragments a `live_game_recording` may never carry.
pub const LIVE_GAME_RECORDING_FORBIDDEN_KEY_FRAGMENTS: &[&str] = &[{}];
/// HTTP status of a `client_upgrade_required` refusal.
pub const CLIENT_UPGRADE_REQUIRED_STATUS: u16 = {};
/// The `error` code of a `client_upgrade_required` refusal.
pub const CLIENT_UPGRADE_REQUIRED_ERROR: &str = {:?};

/// A curated, gameplay-only observation family.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ObservationKind {{
{}
}}

/// Why an otherwise well-formed observation was quarantined.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ObservationQuarantineReason {{
{}
}}
",
        contract.protocol_version,
        contract.observation_schema_version,
        rust_usize(contract.max_batch_bytes),
        rust_usize(contract.max_batch_observations),
        rust_usize(contract.payload.max_depth),
        rust_usize(contract.payload.max_array_items),
        rust_usize(contract.payload.max_object_keys),
        rust_usize(contract.payload.max_string_bytes),
        rust_usize(contract.payload.max_key_bytes),
        quoted_slice(&contract.payload.unsafe_keys),
        quoted_slice(&contract.payload.credential_key_fragments),
        rust_usize(contract.envelope_string_max_bytes.app_version),
        rust_usize(contract.envelope_string_max_bytes.league_patch),
        rust_usize(contract.envelope_string_max_bytes.platform_id),
        rust_usize(contract.envelope_string_max_bytes.local_puuid),
        rust_usize(contract.envelope_string_max_bytes.lobby_id),
        rust_usize(contract.envelope_string_max_bytes.game_id),
        rust_usize(contract.live_game_recording.max_payload_bytes),
        quoted_slice(&contract.live_game_recording.forbidden_key_fragments),
        contract.client_upgrade_required.http_status,
        contract.client_upgrade_required.error,
        enum_variants(&contract.observation_kinds, "observation family")?,
        enum_variants(&contract.quarantine_reasons, "quarantine reason")?,
    ))
}

/// One release profile file under `release-profiles/`.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReleaseProfileFile {
    schema: u8,
    channel: String,
    product_name: String,
    binary_name: String,
    identifier: String,
    backend_origin: String,
    keyring_service: String,
    data_directory: DataDirectory,
    autostart_name: String,
    update_origin: String,
    update_public_key: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DataDirectory {
    qualifier: String,
    organization: String,
    application: String,
}

fn validate_profile(file_channel: &str, profile: &ReleaseProfileFile) -> Result<(), io::Error> {
    let name = format!("release profile {file_channel}");
    if profile.schema != 1 {
        return Err(invalid_contract(format!("{name}: schema must be 1")));
    }
    if profile.channel != file_channel {
        return Err(invalid_contract(format!(
            "{name}: channel must be {file_channel}"
        )));
    }
    let origin_ok = profile
        .backend_origin
        .strip_prefix("https://")
        .is_some_and(|host| {
            !host.is_empty()
                && host
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'-')
        });
    if !origin_ok {
        return Err(invalid_contract(format!(
            "{name}: backend_origin must be a bare https origin without path or trailing slash"
        )));
    }
    let update_origin_ok = profile
        .update_origin
        .strip_prefix("https://")
        .is_some_and(|host| {
            !host.is_empty()
                && host
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'.' || byte == b'-')
        });
    if !update_origin_ok {
        return Err(invalid_contract(format!(
            "{name}: update_origin must be a bare https origin without path or trailing slash"
        )));
    }
    // The key is the base64 of a minisign public-key file, the form
    // `cargo packager signer generate` writes. Its signature check happens in
    // the app's tests; here only its shape is enforced, so a pasted private key
    // or a placeholder cannot compile in.
    let key_ok = profile.update_public_key.len() == 152
        && profile
            .update_public_key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'='))
        && profile
            .update_public_key
            .starts_with("dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6");
    if !key_ok {
        return Err(invalid_contract(format!(
            "{name}: update_public_key must be a base64 minisign public key"
        )));
    }
    let identifier_ok = profile.identifier.split('.').count() >= 3
        && profile.identifier.split('.').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        });
    if !identifier_ok {
        return Err(invalid_contract(format!(
            "{name}: identifier must be reverse-DNS"
        )));
    }
    for (field, value) in [
        ("product_name", &profile.product_name),
        ("binary_name", &profile.binary_name),
        ("keyring_service", &profile.keyring_service),
        ("autostart_name", &profile.autostart_name),
        (
            "data_directory.qualifier",
            &profile.data_directory.qualifier,
        ),
        (
            "data_directory.organization",
            &profile.data_directory.organization,
        ),
        (
            "data_directory.application",
            &profile.data_directory.application,
        ),
    ] {
        if value.trim().is_empty() || value.trim() != value {
            return Err(invalid_contract(format!(
                "{name}: {field} must be non-empty and trimmed"
            )));
        }
    }
    Ok(())
}

fn render_profile(profile: &ReleaseProfileFile) -> String {
    format!(
        "ReleaseProfile {{ channel: {:?}, product_name: {:?}, binary_name: {:?}, identifier: {:?}, \
         backend_origin: {:?}, keyring_service: {:?}, data_qualifier: {:?}, \
         data_organization: {:?}, data_application: {:?}, autostart_name: {:?}, \
         update_origin: {:?}, update_public_key: {:?} }}",
        profile.channel,
        profile.product_name,
        profile.binary_name,
        profile.identifier,
        profile.backend_origin,
        profile.keyring_service,
        profile.data_directory.qualifier,
        profile.data_directory.organization,
        profile.data_directory.application,
        profile.autostart_name,
        profile.update_origin,
        profile.update_public_key,
    )
}

/// Generate `STABLE`, `BETA` and `COMPILED`. `SCOUT_DESKTOP_PROFILE` picks the
/// compiled one; an unset variable means a development build, which is beta.
fn generate_profiles(manifest_dir: &Path, output_dir: &Path) -> Result<(), Box<dyn Error>> {
    println!("cargo:rerun-if-env-changed=SCOUT_DESKTOP_PROFILE");
    let (selected, packaged) = match env::var("SCOUT_DESKTOP_PROFILE") {
        Ok(value) => (value, true),
        Err(env::VarError::NotPresent) => ("beta".to_owned(), false),
        Err(error) => return Err(Box::new(error)),
    };
    if selected != "stable" && selected != "beta" {
        return Err(Box::new(invalid_contract(format!(
            "SCOUT_DESKTOP_PROFILE must be stable or beta, not {selected:?}"
        ))));
    }
    // Proactive coach detectors exist only in the beta profile: Riot's
    // published policy prohibits unprompted alerts from live game state, so
    // a stable build does not even compile them (`live::detectors`).
    proactive_coach::emit()?;
    let mut profiles = Vec::new();
    for channel in ["stable", "beta"] {
        let path = manifest_dir.join(format!("../../release-profiles/{channel}.json"));
        println!("cargo:rerun-if-changed={}", path.display());
        let profile: ReleaseProfileFile = serde_json::from_str(&fs::read_to_string(&path)?)?;
        validate_profile(channel, &profile)?;
        profiles.push(profile);
    }
    let (stable, beta) = (&profiles[0], &profiles[1]);
    if stable.identifier == beta.identifier
        || stable.keyring_service == beta.keyring_service
        || stable.product_name == beta.product_name
        || stable.binary_name == beta.binary_name
        || stable.update_public_key == beta.update_public_key
        || (stable.data_directory.qualifier == beta.data_directory.qualifier
            && stable.data_directory.organization == beta.data_directory.organization
            && stable.data_directory.application == beta.data_directory.application)
    {
        return Err(Box::new(invalid_contract(
            "stable and beta profiles must not share identifier, product name, binary name, keyring service, data directory or update key",
        )));
    }
    let source = format!(
        "/// The public build.\npub const STABLE: ReleaseProfile = {};\n/// The build that installs beside stable and targets the beta backend.\npub const BETA: ReleaseProfile = {};\n/// The profile this binary was built with.\nconst COMPILED: ReleaseProfile = {};\n/// Whether the profile was selected explicitly, as the packaging scripts do, rather than defaulted for a development build.\nconst PACKAGED: bool = {};\n",
        render_profile(stable),
        render_profile(beta),
        if selected == "stable" {
            "STABLE"
        } else {
            "BETA"
        },
        packaged,
    );
    fs::write(output_dir.join("release_profile.rs"), source)?;
    Ok(())
}

fn main() -> Result<(), Box<dyn Error>> {
    release_version::emit();
    let manifest_dir = PathBuf::from(
        env::var_os("CARGO_MANIFEST_DIR")
            .ok_or_else(|| invalid_contract("CARGO_MANIFEST_DIR is not set"))?,
    );
    let contract_path = manifest_dir.join("../../../data/src/scout-client/protocol.contract.json");
    println!("cargo:rerun-if-changed={}", contract_path.display());
    let contract_json = fs::read_to_string(&contract_path)?;
    let contract: ProtocolContract = serde_json::from_str(&contract_json)?;
    validate_contract(&contract)?;
    let output_dir = PathBuf::from(
        env::var_os("OUT_DIR").ok_or_else(|| invalid_contract("OUT_DIR is not set"))?,
    );
    generate_profiles(&manifest_dir, &output_dir)?;
    fs::write(
        output_dir.join("protocol_contract.rs"),
        render_contract(&contract)?,
    )?;
    Ok(())
}
