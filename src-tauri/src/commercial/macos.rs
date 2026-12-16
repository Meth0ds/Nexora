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
        if status != 0 || point[0] != 4 {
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
        if status != 0 {
            return Err(Refusal::Device);
        }
        Ok(sig)
    }
}
