import Darwin
import Foundation
import Security

// The studio owns the JSON schema. The helper transports one bounded object
// without re-encoding it. Neither the command line nor errors include secrets.
@main
struct YouTubeKeychain {
    private static let limit = 32 * 1024
#if OPENAI_KEY
    private static let service = "live.evani.studio.openai"
#else
    private static let service = "live.evani.studio.youtube"
#endif
    private static let identity: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: service,
        kSecAttrAccount as String: "desktop-v1",
        kSecAttrSynchronizable as String: false,
        kSecUseDataProtectionKeychain as String: false,
    ]

    // Node's child-process pipes may be Unix sockets. Don't print a grant to
    // an interactive terminal or allow a shell redirect to a regular file.
    private static func piped(_ fd: Int32) -> Bool {
        var info = stat()
        guard fstat(fd, &info) == 0 else { return false }
        let kind = info.st_mode & S_IFMT
        return kind == S_IFIFO || kind == S_IFSOCK
    }

    private static func valid(_ bytes: Data) -> Bool {
        guard !bytes.isEmpty, bytes.count <= limit, String(data: bytes, encoding: .utf8) != nil else { return false }
        return (try? JSONSerialization.jsonObject(with: bytes)) is [String: Any]
    }

    private static func input() throws -> Data? {
        var bytes = Data()
        while bytes.count <= limit {
            let remaining = limit + 1 - bytes.count
            guard let chunk = try FileHandle.standardInput.read(upToCount: remaining), !chunk.isEmpty else { break }
            bytes.append(chunk)
        }
        return valid(bytes) ? bytes : nil
    }

    private static func run() throws -> Int32 {
        let args = CommandLine.arguments
        guard args.count == 2, ["read", "write", "delete"].contains(args[1]) else { return 64 }
        let operation = args[1]
        var payload: Data?
        if operation == "write" {
            guard piped(STDIN_FILENO), let bytes = try input() else { return 64 }
            payload = bytes
        }
        if operation == "read", !piped(STDOUT_FILENO) { return 64 }

        // The standalone CLI has no provisioned keychain access group.
        // Scope all operations to the user's local default keychain. The
        // interaction switch is process-local and covers the file-based API.
        var keychain: SecKeychain?
        var status: SecKeychainStatus = 0
        guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess,
              SecKeychainCopyDomainDefault(.user, &keychain) == errSecSuccess,
              let keychain,
              SecKeychainGetStatus(keychain, &status) == errSecSuccess,
              status & kSecUnlockStateStatus != 0 else { return 1 }

        var query = identity
        query[kSecMatchSearchList as String] = [keychain]
        switch operation {
        case "read":
            query[kSecReturnData as String] = true
            query[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: CFTypeRef?
            let code = SecItemCopyMatching(query as CFDictionary, &result)
            if code == errSecItemNotFound { return 2 }
            guard code == errSecSuccess else { return 1 }
            guard let bytes = result as? Data, valid(bytes) else { return 3 }
            try FileHandle.standardOutput.write(contentsOf: bytes)
            return 0
        case "write":
            guard let payload else { return 64 }
            let change = [kSecValueData as String: payload]
            let code = SecItemUpdate(query as CFDictionary, change as CFDictionary)
            if code == errSecSuccess { return 0 }
            guard code == errSecItemNotFound else { return 1 }
            var item = identity
            item[kSecUseKeychain as String] = keychain
#if OPENAI_KEY
            item[kSecAttrLabel as String] = "Evani Live · OpenAI"
#else
            item[kSecAttrLabel as String] = "Evani Live · YouTube"
#endif
            item[kSecValueData as String] = payload
            return SecItemAdd(item as CFDictionary, nil) == errSecSuccess ? 0 : 1
        case "delete":
            let code = SecItemDelete(query as CFDictionary)
            return code == errSecSuccess || code == errSecItemNotFound ? 0 : 1
        default:
            return 64
        }
    }

    static func main() {
        do {
            exit(try run())
        } catch {
            exit(1)
        }
    }
}
