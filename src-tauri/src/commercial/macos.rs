use super::{DeviceKey, Refusal};
extern "C" {
    fn nx_commercial_key(
        scope: u8,
        create: u8,
        message: *const u8,
        len: usize,
        output: *mut u8,
    ) -> i32;
}
pub struct PlatformKey {
    scope: u8,
    point: [u8; 65],
}

fn check_status(status: i32) -> Result<(), Refusal> {
    match status {
        0 => Ok(()),
        -34018 => Err(Refusal::DevicePermission), // errSecMissingEntitlement
        -25308 => Err(Refusal::DeviceLocked),     // errSecInteractionNotAllowed
        -7 => Err(Refusal::DeviceHardware),       // Bridge: Secure Enclave unavailable
        _ => Err(Refusal::Device),
    }
}

impl PlatformKey {
    pub fn open(scope: &str, create: bool) -> Result<Self, Refusal> {
        let scope = match scope {
            "staging" => 1,
            "production" => 2,
            _ => return Err(Refusal::Scope),
        };
        let mut point = [0; 65];
        // A null input requests the public point only (65 bytes).
        let status = unsafe {
            nx_commercial_key(
                scope,
                u8::from(create),
                std::ptr::null(),
                0,
                point.as_mut_ptr(),
            )
        };
        check_status(status)?;
        if point[0] != 4 {
            return Err(Refusal::Device);
        }
        Ok(Self { scope, point })
    }
}
impl DeviceKey for PlatformKey {
    fn public_point(&self) -> Result<[u8; 65], Refusal> {
        Ok(self.point)
    }
    fn sign(&self, message: &[u8]) -> Result<[u8; 64], Refusal> {
        let mut sig = [0; 64];
        // A non-null input requests a fixed-size P-256 signature (64 bytes).
        let status = unsafe {
            nx_commercial_key(
                self.scope,
                0,
                message.as_ptr(),
                message.len(),
                sig.as_mut_ptr(),
            )
        };
        check_status(status)?;
        Ok(sig)
    }
}

#[cfg(test)]
#[test]
fn keychain_status_distinguishes_permission_lock_and_missing_hardware() {
    assert_eq!(check_status(-34018), Err(Refusal::DevicePermission));
    assert_eq!(check_status(-25308), Err(Refusal::DeviceLocked));
    assert_eq!(check_status(-7), Err(Refusal::DeviceHardware));
    assert_eq!(check_status(-25300), Err(Refusal::Device));
}
