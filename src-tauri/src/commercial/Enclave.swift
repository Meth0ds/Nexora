import Foundation
import Security
import CryptoKit

@_cdecl("nx_commercial_key")
public func commercialKey(_ scope: UInt8, _ create: UInt8, _ message: UnsafePointer<UInt8>?,
                          _ length: Int, _ output: UnsafeMutablePointer<UInt8>) -> Int32 {
    guard scope == 1 || scope == 2 else { return -1 }
    guard SecureEnclave.isAvailable else { return -7 }
    let identity: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "com.nexora.commercial.device.v1",
        kSecAttrAccount as String: scope == 1 ? "staging" : "production",
        kSecUseDataProtectionKeychain as String: true,
        kSecAttrSynchronizable as String: false
    ]
    var query = identity
    query[kSecReturnData as String] = true
    var value: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &value)
    do {
        let key: SecureEnclave.P256.Signing.PrivateKey
        if status == errSecSuccess, let handle = value as? Data {
            key = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: handle)
        } else if status == errSecItemNotFound && create == 1 && message == nil {
            guard let access = SecAccessControlCreateWithFlags(nil,
                kSecAttrAccessibleWhenUnlockedThisDeviceOnly, [.privateKeyUsage], nil) else { return -2 }
            key = try SecureEnclave.P256.Signing.PrivateKey(accessControl: access)
            var item = identity
            item[kSecValueData as String] = key.dataRepresentation
            item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            let saved = SecItemAdd(item as CFDictionary, nil)
            guard saved == errSecSuccess else { return saved }
        } else { return status == errSecSuccess ? -3 : status }
        if let message {
            let signature = try key.signature(for: Data(bytes: message, count: length)).rawRepresentation
            guard signature.count == 64 else { return -4 }
            signature.copyBytes(to: output, count: 64)
        } else {
            let point = key.publicKey.x963Representation
            guard point.count == 65 else { return -5 }
            point.copyBytes(to: output, count: 65)
        }
        return 0
    } catch { return -6 }
}
