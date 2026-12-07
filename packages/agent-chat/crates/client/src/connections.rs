//! OS credential storage and discovery of this desktop's agent host.
#[cfg(any(target_os = "macos", target_os = "windows"))]
use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::transport::{Address, Api, Result};
use crate::{ClientProfile, HostIdentity};

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Connection {
    pub name: String,
    pub address: Address,
    token: String,
    #[serde(skip)]
    pub local: bool,
}

impl Connection {
    pub(crate) fn identity(&self) -> HostIdentity {
        let certificate_sha256 = self.address.certificate_sha256.clone();
        if self.local {
            HostIdentity::Local { certificate_sha256 }
        } else {
            HostIdentity::Paired {
                url: self.address.url.clone(),
                certificate_sha256,
            }
        }
    }
    pub(crate) fn paired(name: String, address: Address, token: String) -> Self {
        Self {
            name,
            address,
            token,
            local: false,
        }
    }
    pub(crate) fn api(&self) -> Result<Api> {
        Api::new(&self.address, self.token.clone())
    }

    /// A previously used local host may have stopped since the last launch.
    /// Only revive it when its loopback socket explicitly refuses connections.
    pub(crate) fn revive_if_stopped(&mut self, profile: &ClientProfile) -> Result<()> {
        if !self.local {
            return Ok(());
        }
        let endpoint = url::Url::parse(&self.address.url).map_err(|e| e.to_string())?;
        let address = endpoint.socket_addrs(|| None).map_err(|e| e.to_string())?;
        let Some(addr) = address.first().filter(|a| a.ip().is_loopback()) else {
            return Ok(());
        };
        if std::net::TcpStream::connect_timeout(addr, std::time::Duration::from_millis(300))
            .is_err_and(|e| e.kind() == std::io::ErrorKind::ConnectionRefused)
        {
            // The host can rotate its port and local token without rotating its certificate.
            let mut latest = local(profile)?.ok_or("The local host registration disappeared.")?;
            if latest.address == self.address {
                latest = start_host(profile, None)?;
            }
            self.refresh_local(latest)?;
        }
        Ok(())
    }

    /// A host restart rotates the local credential and may select a new port.
    /// Only the original host may receive a retained command or replay cursor.
    pub(crate) fn refresh_local(&mut self, fresh: Self) -> Result<Api> {
        if !self.local
            || !fresh.local
            || self.address.certificate_sha256 != fresh.address.certificate_sha256
        {
            return Err(
                "The local host identity changed. Open the project again to select its new host."
                    .into(),
            );
        }
        let api = fresh.api()?;
        *self = fresh;
        Ok(api)
    }
}

#[cfg(target_os = "macos")]
static KEYCHAIN_ACCESS: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[cfg(target_vendor = "apple")]
fn apple_record(profile: &ClientProfile) -> security_framework::base::Result<Option<Vec<u8>>> {
    match security_framework::passwords::get_generic_password(
        &profile.credential_service(),
        "paired-hosts",
    ) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(e) if e.code() == -25300 => Ok(None), // errSecItemNotFound
        Err(e) => Err(e),
    }
}
#[cfg(target_vendor = "apple")]
fn read_record(profile: &ClientProfile) -> Result<Option<Vec<u8>>> {
    #[cfg(target_os = "macos")]
    let _guard = KEYCHAIN_ACCESS.lock().map_err(|e| e.to_string())?;
    apple_record(profile).map_err(|e| format!("Could not open the paired hosts in Keychain: {e}"))
}
#[cfg(target_vendor = "apple")]
fn write_record(profile: &ClientProfile, bytes: &[u8]) -> Result<()> {
    #[cfg(target_os = "macos")]
    let _guard = KEYCHAIN_ACCESS.lock().map_err(|e| e.to_string())?;
    security_framework::passwords::set_generic_password(
        &profile.credential_service(),
        "paired-hosts",
        bytes,
    )
    .map_err(|e| format!("Could not save the host in Keychain: {e}"))
}
#[cfg(target_os = "windows")]
fn read_record(profile: &ClientProfile) -> Result<Option<Vec<u8>>> {
    let entry = keyring::Entry::new(&profile.credential_service(), "paired-hosts")
        .map_err(|e| e.to_string())?;
    match entry.get_secret() {
        Ok(bytes) => Ok(Some(bytes)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!(
            "Could not read paired hosts from Credential Manager: {e}"
        )),
    }
}
#[cfg(target_os = "windows")]
fn write_record(profile: &ClientProfile, bytes: &[u8]) -> Result<()> {
    keyring::Entry::new(&profile.credential_service(), "paired-hosts")
        .and_then(|entry| entry.set_secret(bytes))
        .map_err(|e| format!("Could not save the host in Credential Manager: {e}"))
}
#[cfg(not(any(target_vendor = "apple", target_os = "windows")))]
fn read_record(_: &ClientProfile) -> Result<Option<Vec<u8>>> {
    Ok(None)
}
#[cfg(not(any(target_vendor = "apple", target_os = "windows")))]
fn write_record(_: &ClientProfile, _: &[u8]) -> Result<()> {
    Err("Credential storage is unavailable on this platform.".into())
}

fn decode_record(record: Option<Vec<u8>>) -> Result<Vec<Connection>> {
    record.map_or(Ok(Vec::new()), |bytes| {
        serde_json::from_slice(&bytes).map_err(|e| format!("Invalid stored hosts: {e}"))
    })
}

pub(crate) fn paired(profile: &ClientProfile) -> Result<Vec<Connection>> {
    decode_record(read_record(profile)?)
}

/// A locked login Keychain must not hold up local project selection at launch.
/// Return None when reading the enrollment needs a user-initiated prompt.
#[cfg(target_os = "macos")]
pub(crate) fn startup_hosts(profile: &ClientProfile) -> Result<Option<Vec<Connection>>> {
    use security_framework::os::macos::keychain::SecKeychain;
    let _guard = KEYCHAIN_ACCESS.lock().map_err(|e| e.to_string())?;
    let interactive = SecKeychain::user_interaction_allowed().map_err(|e| e.to_string())?;
    let _restore = interactive
        .then(SecKeychain::disable_user_interaction)
        .transpose()
        .map_err(|e| e.to_string())?;
    match apple_record(profile) {
        Ok(value) => decode_record(value).map(Some),
        Err(e) if matches!(e.code(), -25308 | -25293) => Ok(None), // interaction not allowed or authentication failed
        Err(e) => Err(format!("Could not open the paired hosts in Keychain: {e}")),
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn startup_hosts(profile: &ClientProfile) -> Result<Option<Vec<Connection>>> {
    paired(profile).map(Some)
}
fn update_paired(profile: &ClientProfile, change: impl FnOnce(&mut Vec<Connection>)) -> Result<()> {
    let directory = &profile.root;
    std::fs::create_dir_all(directory).map_err(|error| error.to_string())?;
    // Two app windows can write the same credential-store record. Hold the
    // lock across the read/modify/write; its file contains no credentials.
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join("paired-hosts.lock"))
        .map_err(|error| error.to_string())?;
    lock.lock().map_err(|error| error.to_string())?;
    let mut entries = paired(profile)?;
    change(&mut entries);
    write_record(
        profile,
        &serde_json::to_vec(&entries).map_err(|e| e.to_string())?,
    )
}

pub(crate) fn save(profile: &ClientProfile, conn: &Connection) -> Result<()> {
    update_paired(profile, |entries| {
        entries.retain(|entry| entry.address.url != conn.address.url);
        entries.insert(0, conn.clone());
    })
}

pub(crate) fn forget(profile: &ClientProfile, connection: &Connection) -> Result<()> {
    if connection.local {
        return Err("This computer is automatically discovered.".into());
    }
    update_paired(profile, |entries| {
        entries.retain(|saved| saved.address != connection.address)
    })
}

#[derive(Deserialize)]
struct Discovery {
    url: String,
    certificate_sha256: String,
    token: String,
}
pub(crate) fn local(profile: &ClientProfile) -> Result<Option<Connection>> {
    if !cfg!(any(target_os = "windows", target_os = "macos")) {
        return Ok(None);
    }
    let data = match std::fs::read(profile.root.join("host/connection.json")) {
        Ok(data) => data,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Cannot open the local session host: {e}")),
    };
    let d: Discovery = serde_json::from_slice(&data)
        .map_err(|e| format!("Invalid local connection details: {e}"))?;
    Ok(Some(Connection {
        name: "This computer".into(),
        address: Address::new(&d.url, &d.certificate_sha256)?,
        token: d.token,
        local: true,
    }))
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
pub(crate) fn start_host(profile: &ClientProfile, project: Option<&str>) -> Result<Connection> {
    // Serialize only app-initiated starts. The coordinator maintains its own independent state lock.
    std::fs::create_dir_all(&profile.root).map_err(|e| e.to_string())?;
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(profile.root.join("host-start.lock"))
        .map_err(|e| e.to_string())?;
    lock.lock().map_err(|e| e.to_string())?;
    if let Some(existing) = local(profile)? {
        let endpoint = url::Url::parse(&existing.address.url).map_err(|e| e.to_string())?;
        let addresses = endpoint.socket_addrs(|| None).map_err(|e| e.to_string())?;
        let refused = addresses.first().is_some_and(|addr| {
            addr.ip().is_loopback()
                && std::net::TcpStream::connect_timeout(addr, std::time::Duration::from_millis(300))
                    .is_err_and(|e| e.kind() == std::io::ErrorKind::ConnectionRefused)
        });
        if !refused {
            let _: agent_chat_protocol::HostInfo = existing.api()?.get(&["hosts", "current"])?;
            return Ok(existing);
        }
    }
    #[cfg(target_os = "macos")]
    {
        let (label, plist) = profile.launch_agent()?;
        if plist.is_file() {
            // A launchd kickstart without -k leaves the existing coordinator and workers running.
            let output = std::process::Command::new("/usr/bin/id")
                .arg("-u")
                .output()
                .map_err(|e| e.to_string())?;
            if !output.status.success() {
                return Err(format!(
                    "Cannot identify the LaunchAgent's user ({}).",
                    output.status
                ));
            }
            let uid = std::str::from_utf8(&output.stdout)
                .map_err(|e| e.to_string())?
                .trim()
                .parse::<u32>()
                .map_err(|e| e.to_string())?;
            let domain = format!("gui/{uid}");
            let job = format!("{domain}/{label}");
            let status = std::process::Command::new("/bin/launchctl")
                .args(["kickstart", &job])
                .output()
                .map_err(|e| e.to_string())?;
            if !status.status.success() {
                return Err(format!(
                    "The installed Agent Chat LaunchAgent is unavailable ({}). Run the Agent Chat update command to repair it.",
                    status.status
                ));
            }
            return wait_for_host(profile, None);
        }
        if profile.development_scope().is_some() || profile.root.join("runtime/releases").is_dir() {
            return Err("The installed Agent Chat LaunchAgent is missing. Run the Agent Chat update command to repair it.".into());
        }
    }
    #[cfg(windows)]
    {
        let runtime = profile.root.join("runtime");
        let installed = runtime.join("install.json");
        if runtime.join("handoff.json").is_file() {
            return Err(
                "Agent Chat is updating this computer. Reconnect when the update finishes.".into(),
            );
        }
        if installed.exists() {
            use std::os::windows::process::CommandExt;
            #[derive(Deserialize)]
            struct Installed {
                coordinator_task: String,
            }
            let info: Installed =
                serde_json::from_slice(&std::fs::read(installed).map_err(|e| e.to_string())?)
                    .map_err(|e| format!("Invalid Agent Chat installation: {e}"))?;
            let root = profile.root.canonicalize().map_err(|e| e.to_string())?;
            use sha2::{Digest, Sha256};
            let id = hex::encode(Sha256::digest(root.as_os_str().as_encoded_bytes()));
            if info.coordinator_task != format!("AgentChat-Coordinator-{}", &id[..16]) {
                return Err(
                    "The installed coordinator task does not belong to this profile.".into(),
                );
            }
            let system = std::env::var_os("SystemRoot").ok_or("Windows SystemRoot is missing.")?;
            let result =
                std::process::Command::new(PathBuf::from(system).join(r"System32\schtasks.exe"))
                    .args(["/Run", "/TN", &info.coordinator_task])
                    .creation_flags(0x0800_0000)
                    .output()
                    .map_err(|e| e.to_string())?;
            if !result.status.success() {
                return Err(format!(
                    "Cannot start the installed Agent Chat coordinator ({}). Run AgentChat-Setup.exe to repair it.",
                    result.status
                ));
            }
            return wait_for_host(profile, None);
        }
        if runtime.join("releases").is_dir() {
            return Err(
                "Agent Chat installation is incomplete. Run AgentChat-Setup.exe to repair it."
                    .into(),
            );
        }
    }
    spawn_unmanaged(profile, project)
}
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn spawn_unmanaged(profile: &ClientProfile, project: Option<&str>) -> Result<Connection> {
    use std::process::{Command, Stdio};
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let binary = if cfg!(target_os = "windows") {
        "agent-chat-host.exe"
    } else {
        "agent-chat-host"
    };
    let sibling = exe.with_file_name(binary);
    let binary = if sibling.is_file() {
        sibling
    } else {
        PathBuf::from(binary)
    };
    let mut cmd = Command::new(binary);
    cmd.arg("--state-dir").arg(profile.root.join("host"));
    if let Some(project) = project {
        cmd.arg("--project").arg(project);
    }
    cmd.stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let child = cmd
        .spawn()
        .map_err(|e| format!("Could not start agent-chat-host: {e}"))?;
    wait_for_host(profile, Some(child))
}
#[cfg(any(target_os = "macos", target_os = "windows"))]
fn wait_for_host(
    profile: &ClientProfile,
    mut child: Option<std::process::Child>,
) -> Result<Connection> {
    use std::time::{Duration, Instant};
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(12) {
        if let Some(c) = local(profile)?
            && c.api()?
                .get::<agent_chat_protocol::HostInfo>(&["hosts", "current"])
                .is_ok()
        {
            return Ok(c);
        }
        if let Some(child) = child.as_mut()
            && let Some(status) = child.try_wait().map_err(|e| e.to_string())?
        {
            return Err(format!(
                "The session host exited ({status}). Check the project folder and the host installation."
            ));
        }
        std::thread::sleep(Duration::from_millis(120));
    }
    Err("The local session host has not answered yet. Reconnect to check again.".into())
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub(crate) fn start_host(_: &ClientProfile, _: Option<&str>) -> Result<Connection> {
    Err("Start the host on a desktop computer.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local_record(port: u16, certificate: u8, token: &str) -> Connection {
        Connection {
            name: "This computer".into(),
            address: Address {
                url: format!("https://127.0.0.1:{port}"),
                certificate_sha256: hex::encode([certificate; 32]),
            },
            token: token.into(),
            local: true,
        }
    }

    #[test]
    fn reconnect_adopts_a_rotated_local_credential_only_for_the_same_host() -> Result<()> {
        let mut current = local_record(10001, 1, "before");
        current.refresh_local(local_record(10002, 1, "after"))?;
        assert_eq!(current.address.url, "https://127.0.0.1:10002");
        assert_eq!(current.token, "after");
        assert!(
            current
                .refresh_local(local_record(10003, 2, "unrelated"))
                .is_err()
        );
        assert_eq!(current.address.url, "https://127.0.0.1:10002");
        assert_eq!(current.token, "after");
        Ok(())
    }
}
