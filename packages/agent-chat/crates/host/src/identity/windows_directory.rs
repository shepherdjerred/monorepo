//! Create a protected directory before writing credentials. Verify the existing
//! directory by handle, including inherited grants, and keep it open without delete sharing.
use anyhow::{Context, Result, ensure};
use std::{
    fs::{self, File, OpenOptions},
    io,
    os::windows::{
        ffi::OsStrExt,
        fs::{MetadataExt, OpenOptionsExt},
    },
    path::Path,
    ptr,
};
use windows_permissions::{
    Acl, LocalBox, SecurityDescriptor, Sid,
    constants::{AceType, SeObjectType, SecurityInformation},
    utilities::current_process_sid,
    wrappers,
};
use windows_sys::Win32::{
    Security::{ACE_HEADER, GetSecurityDescriptorDacl, SECURITY_ATTRIBUTES},
    Storage::FileSystem::{
        CreateDirectoryW, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, FILE_SHARE_WRITE,
        READ_CONTROL,
    },
};

pub(crate) fn open_private(path: &Path) -> Result<File> {
    let absolute = std::path::absolute(path)?;
    let parent = absolute
        .parent()
        .context("state directory must be below a volume root")?;
    fs::create_dir_all(parent)?;
    let user = current_process_sid().context("reading Windows user identity")?;
    let user_sid = user.to_string();
    let descriptor = format!("O:{user_sid}D:P(A;OICI;FA;;;{user_sid})").parse()?;
    if let Err(error) = create_directory(&absolute, &descriptor)
        && error.kind() != io::ErrorKind::AlreadyExists
    {
        return Err(error.into());
    }
    let directory = OpenOptions::new()
        .access_mode(READ_CONTROL | FILE_READ_ATTRIBUTES)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
        .open(&absolute)?;
    let metadata = directory.metadata()?;
    ensure!(
        metadata.is_dir() && metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0,
        "state path must be a directory and cannot be a reparse point"
    );
    verify_permissions(&directory, &user)?;
    Ok(directory)
}

#[expect(
    unsafe_code,
    reason = "CreateDirectoryW accepts a security descriptor at creation"
)]
fn create_directory(path: &Path, descriptor: &LocalBox<SecurityDescriptor>) -> io::Result<()> {
    let mut wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if wide.contains(&0) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "NUL in state directory path",
        ));
    }
    wide.push(0);
    let attributes = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: ptr::from_ref(&**descriptor).cast_mut().cast(),
        bInheritHandle: 0,
    };
    // SAFETY: The terminated UTF-16 path and the owned Windows security
    // descriptor both remain live for the duration of this synchronous API.
    if unsafe { CreateDirectoryW(wide.as_ptr(), &attributes) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[expect(
    unsafe_code,
    reason = "check null Windows DACLs and validate native ACE tags before borrowing"
)]
fn verify_permissions(directory: &File, user: &Sid) -> Result<()> {
    use windows_permissions::constants::AceType::*;

    let descriptor = wrappers::GetSecurityInfo(
        directory,
        SeObjectType::SE_FILE_OBJECT,
        SecurityInformation::Owner | SecurityInformation::Dacl,
    )?;
    let system: LocalBox<Sid> = "SY".parse()?;
    let administrators: LocalBox<Sid> = "BA".parse()?;
    let trusted = [user, system.as_ref(), administrators.as_ref()];
    let owner = descriptor
        .owner()
        .context("state directory has no Windows owner")?;
    ensure!(
        trusted.contains(&owner),
        "state directory has an untrusted Windows owner"
    );

    // A present but null DACL grants everyone access. Check it explicitly because
    // windows-permissions 0.2 assumes every present DACL has a non-null pointer.
    let mut present = 0;
    let mut raw = ptr::null_mut();
    let mut defaulted = 0;
    // SAFETY: descriptor owns a Win32 security descriptor. The three output
    // parameters are writable and raw borrows that descriptor on success.
    if unsafe {
        GetSecurityDescriptorDacl(
            ptr::from_ref(&*descriptor).cast_mut().cast(),
            &mut present,
            &mut raw,
            &mut defaulted,
        )
    } == 0
    {
        return Err(io::Error::last_os_error().into());
    }
    ensure!(
        present != 0 && !raw.is_null(),
        "state directory has an unrestricted Windows DACL"
    );
    // SAFETY: GetSecurityDescriptorDacl returned a non-null ACL which remains
    // owned by descriptor. Acl is the crate's repr(C) view of that Win32 ACL.
    let acl = unsafe { &*raw.cast::<Acl>() };
    let count = wrappers::GetAclInformationSize(acl)?.AceCount;
    ensure!(count > 0, "state directory needs a nonempty Windows DACL");
    for index in 0..count {
        // GetAce includes inherited entries; a child file may have only those.
        let entry = wrappers::GetAce(acl, index)?;
        // SAFETY: Ace is repr(C) with an ACE_HEADER at offset zero. Check the
        // kernel's tag before asking the wrapper to decode a supported SID layout.
        let tag = unsafe { (*ptr::from_ref(entry).cast::<ACE_HEADER>()).AceType };
        let kind = AceType::from_raw(tag).context("unsupported Windows ACL entry")?;
        match kind {
            ACCESS_ALLOWED_ACE_TYPE
            | ACCESS_ALLOWED_OBJECT_ACE_TYPE
            | ACCESS_ALLOWED_CALLBACK_ACE_TYPE
            | ACCESS_ALLOWED_CALLBACK_OBJECT_ACE_TYPE => {
                let sid = entry.sid().context("Windows access grant has no SID")?;
                ensure!(
                    trusted.contains(&sid),
                    "state directory may grant access only to this user, SYSTEM or local administrators"
                );
            }
            ACCESS_DENIED_ACE_TYPE
            | ACCESS_DENIED_OBJECT_ACE_TYPE
            | ACCESS_DENIED_CALLBACK_ACE_TYPE
            | ACCESS_DENIED_CALLBACK_OBJECT_ACE_TYPE => {}
            _ => anyhow::bail!("unsupported entry in Windows discretionary ACL"),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn new_state_files_and_subdirectories_inherit_private_access() -> Result<()> {
        let temp = TempDir::new()?;
        let path = temp.path().join("state");
        let _directory = open_private(&path)?;
        let child = path.join("subdirectory");
        fs::create_dir(&child)?;
        let _child = open_private(&child)?;
        let file = child.join("credentials");
        fs::write(&file, b"fixture")?;
        let user = current_process_sid()?;
        verify_permissions(&File::open(file)?, &user)?;
        Ok(())
    }

    #[test]
    fn refuses_an_existing_null_dacl() -> Result<()> {
        let temp = TempDir::new()?;
        let path = temp.path().join("unrestricted");
        let sid = current_process_sid()?.to_string();
        let unrestricted = format!("O:{sid}D:NO_ACCESS_CONTROL").parse()?;
        create_directory(&path, &unrestricted)?;
        assert!(open_private(&path).is_err());
        Ok(())
    }
}
