import Foundation
import Security

// Compiled into a scratch copy of the helper only. A private keychain outside
// Library/Keychains with a non-login name isn't added to the user's search list.
// Never set the default keychain, change the search list, or unlock another file.
private func isolatedKeychain(_ output: inout SecKeychain?) -> OSStatus {
    let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().resolvingSymlinksInPath()
    guard dir.lastPathComponent.hasPrefix("evani-youtube-keychain-"),
          !dir.path.contains("/Library/Keychains"), !dir.path.contains("/login.keychain") else { exit(77) }
    let file = dir.appendingPathComponent("fixture-only.keychain")
    guard file.resolvingSymlinksInPath() == file else { exit(77) }
    let code = "synthetic-tests-only".utf8CString.withUnsafeBufferPointer { password -> OSStatus in
        let count = UInt32(password.count - 1)
        if !FileManager.default.fileExists(atPath: file.path) {
            return SecKeychainCreate(file.path, count, password.baseAddress, false, nil, &output)
        }
        let status = SecKeychainOpen(file.path, &output)
        guard status == errSecSuccess, let opened = output else { exit(77) }
        if ProcessInfo.processInfo.environment["FIXTURE_LOCKED"] == "1" {
            return SecKeychainLock(opened)
        }
        return SecKeychainUnlock(opened, count, password.baseAddress, true)
    }
    guard code == errSecSuccess, let fixture = output else { exit(77) }

    // Before any SecItem operation, confirm the exact backing file and that
    // it isn't a member of the user's normal keychain search list.
    var path = [CChar](repeating: 0, count: 8192)
    var size = UInt32(path.count)
    var list: CFArray?
    guard SecKeychainGetPath(fixture, &size, &path) == errSecSuccess,
          URL(fileURLWithPath: String(cString: path)).resolvingSymlinksInPath() == file,
          SecKeychainCopySearchList(&list) == errSecSuccess,
          let chains = list as? [SecKeychain],
          !chains.contains(where: { CFEqual($0, fixture) }) else { exit(77) }
    return errSecSuccess
}
