//! Local byte streams for the coordinator and independent chat workers.
use anyhow::{Context, Result, ensure};
use std::{
    path::{Path, PathBuf},
    ptr,
    time::Duration,
};
use tokio::net::windows::named_pipe::{
    ClientOptions, NamedPipeClient, NamedPipeServer, ServerOptions,
};
use windows_permissions::{
    LocalBox, SecurityDescriptor,
    constants::{SeObjectType, SecurityInformation},
    utilities::current_process_sid,
    wrappers,
};
use windows_sys::Win32::{Foundation::ERROR_PIPE_BUSY, Security::SECURITY_ATTRIBUTES};

pub(crate) fn namespace(state: &Path) -> Result<String> {
    let path = state.canonicalize()?;
    // Include account identity even when two users access the same path.
    let sid = current_process_sid()?.to_string();
    Ok(format!(
        "{}-{}",
        sid,
        &crate::store::digest(path.as_os_str().as_encoded_bytes())[..16]
    ))
}
pub(crate) fn path(namespace: &str, suffix: &str) -> PathBuf {
    PathBuf::from(format!(r"\\.\pipe\AgentChat-{namespace}-{suffix}"))
}

pub(crate) struct Listener {
    name: PathBuf,
    sid: String,
    next: NamedPipeServer,
}
impl Listener {
    pub(crate) fn bind(name: PathBuf) -> Result<Self> {
        let sid = current_process_sid()?.to_string();
        let next = create(&name, &sid, true)?;
        Ok(Self { name, sid, next })
    }
    pub(crate) async fn accept(&mut self) -> Result<NamedPipeServer> {
        self.next.connect().await?;
        // Maintain an unbroken server instance across concurrent callers. The
        // OS owns the name until the last server handle is closed.
        let next = create(&self.name, &self.sid, false)?;
        Ok(std::mem::replace(&mut self.next, next))
    }
}

#[expect(
    unsafe_code,
    reason = "Tokio accepts a native SECURITY_ATTRIBUTES pointer for pipe creation"
)]
fn create(name: &Path, sid: &str, first: bool) -> Result<NamedPipeServer> {
    let sd: LocalBox<SecurityDescriptor> = format!("O:{sid}D:P(A;;GA;;;{sid})").parse()?;
    let mut attrs = SECURITY_ATTRIBUTES {
        nLength: u32::try_from(size_of::<SECURITY_ATTRIBUTES>())?,
        lpSecurityDescriptor: ptr::from_ref(&*sd).cast_mut().cast(),
        bInheritHandle: 0,
    };
    let mut options = ServerOptions::new();
    options
        .first_pipe_instance(first)
        .reject_remote_clients(true);
    // SAFETY: attrs points to an owned self-relative security descriptor until
    // the synchronous CreateNamedPipeW call returns. No handle is inheritable.
    Ok(unsafe {
        options.create_with_security_attributes_raw(name, ptr::from_mut(&mut attrs).cast())
    }?)
}

pub(crate) async fn connect(name: &Path) -> Result<NamedPipeClient> {
    let pipe = loop {
        match ClientOptions::new().open(name) {
            Ok(pipe) => break pipe,
            Err(e) if e.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) => {
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
            Err(e) => return Err(e.into()),
        }
    };
    // A process can claim a public pipe name before its intended owner starts.
    // Inspect the kernel's owner on this exact connected handle before writing.
    let descriptor = wrappers::GetSecurityInfo(
        &pipe,
        SeObjectType::SE_KERNEL_OBJECT,
        SecurityInformation::Owner,
    )?;
    ensure!(
        descriptor.owner().context("worker pipe has no owner")? == current_process_sid()?.as_ref(),
        "worker pipe belongs to a different account"
    );
    Ok(pipe)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    #[tokio::test]
    async fn first_instance_cannot_be_replaced_and_accepts_same_user() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = path(&namespace(dir.path())?, "fixture");
        let mut listener = Listener::bind(path.clone())?;
        assert!(Listener::bind(path.clone()).is_err());
        let client = tokio::spawn(async move {
            let mut client = connect(&path).await?;
            client.write_u8(17).await?;
            Ok::<_, anyhow::Error>(())
        });
        let mut stream = listener.accept().await?;
        assert_eq!(stream.read_u8().await?, 17);
        client.await??;
        Ok(())
    }
}
