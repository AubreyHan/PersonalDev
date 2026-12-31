#![allow(unexpected_cfgs)]

#[cfg(any(target_os = "macos", test))]
use std::fs;
#[cfg(any(target_os = "macos", test))]
use std::io::ErrorKind;
use std::path::Path;
#[cfg(target_os = "macos")]
use std::path::PathBuf;

#[cfg(any(target_os = "macos", test))]
const BUNDLE_IDENTIFIER: &str = "com.filepurger.app";
#[cfg(any(target_os = "macos", test))]
const LAUNCH_AGENT_FILENAME: &str = "com.filepurger.app.plist";
#[cfg(target_os = "macos")]
const SM_STATUS_ENABLED: isize = 1;
#[cfg(target_os = "macos")]
const SM_STATUS_REQUIRES_APPROVAL: isize = 2;

#[cfg(target_os = "macos")]
fn sm_app_service_status() -> Option<isize> {
    use objc::runtime::{Class, Object};
    use objc::{msg_send, sel, sel_impl};

    unsafe {
        let cls = Class::get("SMAppService")?;
        let service: *mut Object = msg_send![cls, mainAppService];
        if service.is_null() {
            return None;
        }
        let status: isize = msg_send![service, status];
        Some(status)
    }
}

#[cfg(target_os = "macos")]
unsafe fn ns_error_description(err: *mut objc::runtime::Object) -> String {
    use objc::runtime::Object;
    use objc::{msg_send, sel, sel_impl};
    use std::ffi::CStr;
    use std::os::raw::c_char;

    if err.is_null() {
        return "unknown SMAppService error".to_string();
    }
    let desc: *mut Object = msg_send![err, localizedDescription];
    if desc.is_null() {
        return "unknown SMAppService error".to_string();
    }
    let cstr: *const c_char = msg_send![desc, UTF8String];
    if cstr.is_null() {
        return "unknown SMAppService error".to_string();
    }
    CStr::from_ptr(cstr).to_string_lossy().into_owned()
}

#[cfg(target_os = "macos")]
fn sm_app_service_register() -> Result<(), String> {
    use objc::runtime::{Class, Object, BOOL, YES};
    use objc::{msg_send, sel, sel_impl};

    unsafe {
        let cls = Class::get("SMAppService")
            .ok_or_else(|| "SMAppService class not available".to_string())?;
        let service: *mut Object = msg_send![cls, mainAppService];
        if service.is_null() {
            return Err("SMAppService.mainAppService returned null".to_string());
        }

        let mut err: *mut Object = std::ptr::null_mut();
        let ok: BOOL = msg_send![service, registerAndReturnError: &mut err];
        if ok != YES || !err.is_null() {
            return Err(ns_error_description(err));
        }
    }

    match sm_app_service_status() {
        Some(SM_STATUS_ENABLED) => Ok(()),
        status => Err(format!("SMAppService status is {status:?} after register")),
    }
}

#[cfg(target_os = "macos")]
fn sm_app_service_unregister() -> Result<(), String> {
    use objc::runtime::{Class, Object, BOOL, YES};
    use objc::{msg_send, sel, sel_impl};

    let status = sm_app_service_status();
    if status != Some(SM_STATUS_ENABLED) && status != Some(SM_STATUS_REQUIRES_APPROVAL) {
        return Ok(());
    }

    unsafe {
        let cls = Class::get("SMAppService")
            .ok_or_else(|| "SMAppService class not available".to_string())?;
        let service: *mut Object = msg_send![cls, mainAppService];
        if service.is_null() {
            return Err("SMAppService.mainAppService returned null".to_string());
        }

        let mut err: *mut Object = std::ptr::null_mut();
        let ok: BOOL = msg_send![service, unregisterAndReturnError: &mut err];
        if ok != YES || !err.is_null() {
            return Err(ns_error_description(err));
        }
    }

    Ok(())
}

#[cfg(target_os = "macos")]
fn launch_agent_plist_path() -> Option<PathBuf> {
    dirs::home_dir().map(|h| {
        h.join("Library")
            .join("LaunchAgents")
            .join(LAUNCH_AGENT_FILENAME)
    })
}

#[cfg(any(target_os = "macos", test))]
fn xml_escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

#[cfg(any(target_os = "macos", test))]
fn build_launch_agent_plist(executable_path: &str) -> String {
    let escaped_exe = xml_escape(executable_path);
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>Label</key>
	<string>{BUNDLE_IDENTIFIER}</string>
	<key>AssociatedBundleIdentifiers</key>
	<array>
		<string>{BUNDLE_IDENTIFIER}</string>
	</array>
	<key>ProgramArguments</key>
	<array>
		<string>{escaped_exe}</string>
	</array>
	<key>RunAtLoad</key>
	<true/>
	<key>KeepAlive</key>
	<false/>
</dict>
</plist>
"#
    )
}

#[cfg(target_os = "macos")]
fn resolve_launch_executable() -> Result<PathBuf, String> {
    let exe = std::env::current_exe()
        .map_err(|e| format!("failed to resolve current executable: {e}"))?;
    let exe = fs::canonicalize(&exe).unwrap_or(exe);
    let exe_str = exe.to_string_lossy();
    if exe_str.starts_with("/Volumes/") || exe_str.contains("/AppTranslocation/") {
        let installed = PathBuf::from("/Applications/FilePurger.app/Contents/MacOS/file-purger");
        if installed.exists() {
            return Ok(installed);
        }
    }
    Ok(exe)
}

#[cfg(any(target_os = "macos", test))]
fn write_launch_agent_plist_at(plist_path: &Path, executable_path: &Path) -> Result<(), String> {
    if let Some(parent) = plist_path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create LaunchAgents dir: {e}"))?;
    }
    let content = build_launch_agent_plist(&executable_path.to_string_lossy());
    fs::write(plist_path, content)
        .map_err(|e| format!("failed to write LaunchAgent plist: {e}"))
}

#[cfg(any(target_os = "macos", test))]
fn remove_launch_agent_plist_at(plist_path: &Path) -> Result<(), String> {
    match fs::remove_file(plist_path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("failed to remove LaunchAgent plist: {e}")),
    }
}

#[cfg(any(target_os = "macos", test))]
fn is_installed_app_bundle_path(path: &Path) -> bool {
    let path_str = path.to_string_lossy();
    path_str.contains(".app/Contents/MacOS/")
        && !path_str.starts_with("/Volumes/")
        && !path_str.contains("/AppTranslocation/")
        && !path_str.contains("/target/")
        && !path_str.contains("/release/FilePurger.app/")
}

#[cfg(target_os = "macos")]
pub fn is_installed_app_bundle() -> bool {
    std::env::current_exe()
        .map(|exe| {
            let exe = fs::canonicalize(&exe).unwrap_or(exe);
            is_installed_app_bundle_path(&exe)
        })
        .unwrap_or(false)
}

#[cfg(not(target_os = "macos"))]
pub fn is_installed_app_bundle() -> bool {
    false
}

#[cfg(target_os = "macos")]
pub fn set_macos_autostart(enable: bool) -> Result<bool, String> {
    if enable {
        match sm_app_service_register() {
            Ok(()) => {
                if let Some(plist_path) = launch_agent_plist_path() {
                    let _ = remove_launch_agent_plist_at(&plist_path);
                }
                Ok(true)
            }
            Err(sm_err) => {
                eprintln!(
                    "[FilePurger] SMAppService register failed ({sm_err}), falling back to LaunchAgent"
                );
                let _ = sm_app_service_unregister();
                let exe = resolve_launch_executable()?;
                let plist_path = launch_agent_plist_path()
                    .ok_or_else(|| "failed to resolve ~/Library/LaunchAgents path".to_string())?;
                write_launch_agent_plist_at(&plist_path, &exe)?;
                Ok(true)
            }
        }
    } else {
        let sm_res = sm_app_service_unregister();
        let plist_res = launch_agent_plist_path()
            .map(|p| remove_launch_agent_plist_at(&p))
            .unwrap_or(Ok(()));

        if !get_macos_autostart_status() {
            Ok(false)
        } else {
            let mut errs = Vec::new();
            if let Err(e) = sm_res {
                errs.push(format!("SMAppService: {e}"));
            }
            if let Err(e) = plist_res {
                errs.push(format!("LaunchAgent: {e}"));
            }
            if errs.is_empty() {
                Err("autostart still appears enabled after unregister".to_string())
            } else {
                Err(errs.join("; "))
            }
        }
    }
}

#[cfg(not(target_os = "macos"))]
pub fn set_macos_autostart(enable: bool) -> Result<bool, String> {
    Ok(enable)
}

#[cfg(target_os = "macos")]
pub fn get_macos_autostart_status() -> bool {
    sm_app_service_status() == Some(SM_STATUS_ENABLED)
        || launch_agent_plist_path()
            .map(|p| p.exists())
            .unwrap_or(false)
}

#[cfg(not(target_os = "macos"))]
pub fn get_macos_autostart_status() -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn xml_escape_escapes_special_chars() {
        let raw = r#"a&b<c>d"e'f"#;
        assert_eq!(xml_escape(raw), "a&amp;b&lt;c&gt;d&quot;e&apos;f");
    }

    #[test]
    fn build_launch_agent_plist_contains_expected_keys_and_escaped_path() {
        let exe = "/Applications/File & Purger's.app/Contents/MacOS/file-purger";
        let plist = build_launch_agent_plist(exe);
        assert!(plist.contains("<key>Label</key>"));
        assert!(plist.contains(&format!("<string>{BUNDLE_IDENTIFIER}</string>")));
        assert!(plist.contains("<key>AssociatedBundleIdentifiers</key>"));
        assert!(plist.contains("<key>ProgramArguments</key>"));
        assert!(plist.contains(
            "<string>/Applications/File &amp; Purger&apos;s.app/Contents/MacOS/file-purger</string>"
        ));
        assert!(plist.contains("<key>RunAtLoad</key>\n\t<true/>"));
        assert!(plist.contains("<key>KeepAlive</key>\n\t<false/>"));
    }

    #[test]
    fn write_and_remove_launch_agent_plist_in_temp_dir() {
        let unique_dir = std::env::temp_dir().join(format!(
            "filepurger_autostart_test_{}",
            uuid::Uuid::new_v4()
        ));
        let plist_path = unique_dir.join("LaunchAgents").join(LAUNCH_AGENT_FILENAME);
        let exe_path = PathBuf::from("/Applications/FilePurger.app/Contents/MacOS/file-purger");

        write_launch_agent_plist_at(&plist_path, &exe_path).expect("write should succeed");
        assert!(plist_path.exists());
        let content = fs::read_to_string(&plist_path).expect("read should succeed");
        assert!(content.contains("/Applications/FilePurger.app/Contents/MacOS/file-purger"));

        remove_launch_agent_plist_at(&plist_path).expect("remove should succeed");
        assert!(!plist_path.exists());
        // Removing a non-existent plist should remain idempotent.
        remove_launch_agent_plist_at(&plist_path).expect("second remove should succeed");

        let _ = fs::remove_dir_all(&unique_dir);
    }

    #[test]
    fn is_installed_app_bundle_path_filters_non_installed_locations() {
        assert!(is_installed_app_bundle_path(Path::new(
            "/Applications/FilePurger.app/Contents/MacOS/file-purger"
        )));
        assert!(is_installed_app_bundle_path(Path::new(
            "/Users/alice/Applications/FilePurger.app/Contents/MacOS/file-purger"
        )));
        assert!(!is_installed_app_bundle_path(Path::new(
            "/Volumes/FilePurger/FilePurger.app/Contents/MacOS/file-purger"
        )));
        assert!(!is_installed_app_bundle_path(Path::new(
            "/Users/alice/repo/src-tauri/target/release/bundle/macos/FilePurger.app/Contents/MacOS/file-purger"
        )));
        assert!(!is_installed_app_bundle_path(Path::new(
            "/Users/alice/repo/release/FilePurger.app/Contents/MacOS/file-purger"
        )));
        assert!(!is_installed_app_bundle_path(Path::new(
            "/private/var/folders/xx/yy/T/AppTranslocation/1234/d/FilePurger.app/Contents/MacOS/file-purger"
        )));
    }
}
