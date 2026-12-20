//! Standalone tests only. No real registration key, endpoint or user profile.
#![cfg(windows)]
mod certificate;
mod csr;
// The combined lab runs these same tests under the key binary.
#[cfg(not(feature = "windows-recovery"))]
mod profile;
