use anyhow::{Context, Result, ensure};
use clap::Parser;
use std::{
    ffi::OsString,
    net::SocketAddr,
    os::unix::ffi::OsStringExt,
    path::{Path, PathBuf},
};

#[derive(Parser)]
pub(super) struct Arguments {
    #[arg(long)]
    pub(super) state_dir: Option<PathBuf>,
    #[arg(long)]
    pub(super) listen: Option<SocketAddr>,
    #[arg(long)]
    pub(super) providers: Option<PathBuf>,
    #[arg(long)]
    pub(super) project: Vec<PathBuf>,
}
impl Arguments {
    pub(super) fn read(pid: u32, cwd: &Path) -> Result<Self> {
        // Ask only about the already-verified owner of this profile's host.lock.
        let mut mib = [libc::CTL_KERN, libc::KERN_PROCARGS2, i32::try_from(pid)?];
        let mut buffer = vec![0u8; 1024 * 1024];
        let mut size = buffer.len();
        // SAFETY: mib and the output buffer outlive the call. size bounds all
        // kernel writes. No new value is supplied to this read-only sysctl.
        #[expect(unsafe_code, reason = "read legacy process arguments through sysctl")]
        let result = unsafe {
            libc::sysctl(
                mib.as_mut_ptr(),
                3,
                buffer.as_mut_ptr().cast(),
                &mut size,
                std::ptr::null_mut(),
                0,
            )
        };
        ensure!(
            result == 0,
            "cannot verify how the legacy coordinator was started: {}",
            std::io::Error::last_os_error()
        );
        let bytes = buffer
            .get(..size)
            .context("invalid process argument length")?;
        let header = bytes
            .first_chunk::<4>()
            .context("missing process argument count")?;
        let count = usize::try_from(i32::from_ne_bytes(*header))?;
        ensure!(
            (1..=256).contains(&count),
            "unexpected legacy coordinator arguments"
        );
        let body = &bytes[4..];
        let path_end = body
            .iter()
            .position(|b| *b == 0)
            .context("missing process executable")?;
        let first = body[path_end..]
            .iter()
            .position(|b| *b != 0)
            .context("missing process arguments")?
            + path_end;
        // The kernel record also contains environment entries. Read exactly
        // argc arguments; environment and unknown options are never recorded.
        let args = body[first..]
            .split(|b| *b == 0)
            .take(count)
            .map(|bytes| OsString::from_vec(bytes.to_vec()));
        let mut args = Self::try_parse_from(args).map_err(|_| {
            anyhow::anyhow!(
                "legacy coordinator uses unknown launch options; exit it when safe before updating"
            )
        })?;
        if let Some(path) = &mut args.providers {
            *path = cwd.join(&*path).canonicalize()?;
        }
        for path in &mut args.project {
            *path = cwd.join(&*path).canonicalize()?;
        }
        Ok(args)
    }
}
