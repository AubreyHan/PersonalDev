import Foundation
import AppKit

func fail(_ message: String) -> Never {
    fputs("ERROR: \(message)\n", stderr)
    exit(1)
}

func runOrFail(_ executable: String, _ arguments: [String]) {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: executable)
    p.arguments = arguments
    do {
        try p.run()
    } catch {
        fail("Failed to run \(executable) \(arguments.joined(separator: " ")): \(error)")
    }
    p.waitUntilExit()
    if p.terminationStatus != 0 {
        fail("Command exited with status \(p.terminationStatus): \(executable) \(arguments.joined(separator: " "))")
    }
}

let repoRoot = URL(fileURLWithPath: #file)
    .deletingLastPathComponent()
    .deletingLastPathComponent()

let bundleRoot = repoRoot.appendingPathComponent("src-tauri/target/release/bundle")
let dmgDir = bundleRoot.appendingPathComponent("dmg").path
let macosDir = bundleRoot.appendingPathComponent("macos").path
let stagingDir = bundleRoot.appendingPathComponent("dmg_staging").path
let releaseDir = repoRoot.appendingPathComponent("release").path
let iconPath = repoRoot.appendingPathComponent("src-tauri/icons/icon.icns").path
let tauriConfPath = repoRoot.appendingPathComponent("src-tauri/tauri.conf.json")

guard let confData = try? Data(contentsOf: tauriConfPath),
      let confJson = try? JSONSerialization.jsonObject(with: confData) as? [String: Any],
      let version = confJson["version"] as? String,
      !version.isEmpty else {
    fail("Cannot read version from \(tauriConfPath.path)")
}

#if arch(arm64)
let arch = "aarch64"
#elseif arch(x86_64)
let arch = "x64"
#else
fail("Unsupported CPU architecture")
#endif

guard let icon = NSImage(contentsOfFile: iconPath) else {
    fail("Cannot find icon at \(iconPath)")
}

let fm = FileManager.default
let srcApp = "\(macosDir)/FilePurger.app"
guard fm.fileExists(atPath: srcApp) else {
    fail("Built app bundle not found at \(srcApp)")
}

// 1. Ad-hoc sign and verify the built .app BEFORE packaging into DMG
print("Signing \(srcApp)...")
runOrFail("/usr/bin/codesign", ["--force", "--deep", "-s", "-", srcApp])
runOrFail("/usr/bin/codesign", ["--verify", "--deep", "--strict", srcApp])

// 2. Ensure release/ directory exists and cleanly copy signed .app
try? fm.createDirectory(atPath: releaseDir, withIntermediateDirectories: true, attributes: nil)
let destApp = "\(releaseDir)/FilePurger.app"
if fm.fileExists(atPath: destApp) {
    do {
        try fm.removeItem(atPath: destApp)
    } catch {
        fail("Failed to remove existing \(destApp): \(error)")
    }
}
print("Copying signed app to \(destApp)...")
runOrFail("/usr/bin/ditto", [srcApp, destApp])
runOrFail("/usr/bin/codesign", ["--verify", "--deep", "--strict", destApp])

// 3. Prepare clean DMG staging folder with signed FilePurger.app
if fm.fileExists(atPath: stagingDir) {
    do {
        try fm.removeItem(atPath: stagingDir)
    } catch {
        fail("Failed to clean staging dir \(stagingDir): \(error)")
    }
}
do {
    try fm.createDirectory(atPath: stagingDir, withIntermediateDirectories: true, attributes: nil)
} catch {
    fail("Failed to create staging dir \(stagingDir): \(error)")
}

let stagedApp = "\(stagingDir)/FilePurger.app"
runOrFail("/usr/bin/ditto", [srcApp, stagedApp])
do {
    try fm.createSymbolicLink(atPath: "\(stagingDir)/Applications", withDestinationPath: "/Applications")
} catch {
    fail("Failed to create /Applications symlink in staging dir: \(error)")
}

let stagedVolIcon = "\(stagingDir)/.VolumeIcon.icns"
do {
    try fm.copyItem(atPath: iconPath, toPath: stagedVolIcon)
} catch {
    fail("Failed to copy .VolumeIcon.icns: \(error)")
}
runOrFail("/usr/bin/SetFile", ["-a", "C", stagingDir])
runOrFail("/usr/bin/SetFile", ["-a", "V", stagedVolIcon])

// 4. Remove stale DMGs in release/ and create fresh DMG from signed bundle
do {
    try fm.createDirectory(atPath: dmgDir, withIntermediateDirectories: true, attributes: nil)
} catch {
    fail("Failed to create dmg dir \(dmgDir): \(error)")
}

if let releaseFiles = try? fm.contentsOfDirectory(atPath: releaseDir) {
    for f in releaseFiles where f.hasPrefix("FilePurger_") && f.hasSuffix(".dmg") {
        let stalePath = "\(releaseDir)/\(f)"
        do {
            try fm.removeItem(atPath: stalePath)
            print("Removed stale DMG \(stalePath)")
        } catch {
            fail("Failed to remove stale DMG \(stalePath): \(error)")
        }
    }
}

let dmgName = "FilePurger_\(version)_\(arch).dmg"
let targetDmgPath = "\(dmgDir)/\(dmgName)"
if fm.fileExists(atPath: targetDmgPath) {
    do {
        try fm.removeItem(atPath: targetDmgPath)
    } catch {
        fail("Failed to remove existing target DMG \(targetDmgPath): \(error)")
    }
}

print("Creating \(targetDmgPath)...")
runOrFail("/usr/bin/hdiutil", [
    "create",
    "-volname", "FilePurger",
    "-srcfolder", stagingDir,
    "-ov",
    "-format", "UDZO",
    targetDmgPath,
])

do {
    try fm.removeItem(atPath: stagingDir)
} catch {
    fail("Failed to remove staging dir \(stagingDir): \(error)")
}

// 5. Stamp custom icon onto DMG and copy to release/
let targetStamped = NSWorkspace.shared.setIcon(icon, forFile: targetDmgPath, options: [])
print("Stamped icon onto \(targetDmgPath): \(targetStamped)")

let destDmgPath = "\(releaseDir)/\(dmgName)"
do {
    try fm.copyItem(atPath: targetDmgPath, toPath: destDmgPath)
} catch {
    fail("Failed to copy \(targetDmgPath) to \(destDmgPath): \(error)")
}
let destStamped = NSWorkspace.shared.setIcon(icon, forFile: destDmgPath, options: [])
print("Copied \(dmgName) to release/ (stamped: \(destStamped))")

print("Done: \(destDmgPath) and \(destApp)")

