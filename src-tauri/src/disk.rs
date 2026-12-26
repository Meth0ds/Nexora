//! Free space on the volume that contains a directory.
use std::path::Path;

/// Bytes available to this user, or `None` when the system cannot tell.
#[cfg(target_os = "macos")]
pub(crate) fn available(directory: &Path) -> Option<u64> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    let path = CString::new(directory.as_os_str().as_bytes()).ok()?;
    // SAFETY: path is NUL terminated and stats is initialized on success.
    unsafe {
        let mut stats = std::mem::MaybeUninit::<libc::statvfs>::uninit();
        if libc::statvfs(path.as_ptr(), stats.as_mut_ptr()) != 0 {
            return None;
        }
        let stats = stats.assume_init();
        Some((stats.f_bavail as u64).saturating_mul(stats.f_frsize))
    }
}

/// Bytes available to this user, or `None` when the system cannot tell.
#[cfg(windows)]
pub(crate) fn available(directory: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let path: Vec<u16> = directory.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut available = 0;
    // SAFETY: path is terminated and the output pointer is valid for this call.
    let found = unsafe {
        windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    (found != 0).then_some(available)
}

/// Bytes available to this user, or `None` when the system cannot tell.
#[cfg(not(any(windows, target_os = "macos")))]
pub(crate) fn available(_: &Path) -> Option<u64> {
    None
}
