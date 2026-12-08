import CryptoKit
import Foundation
import Security

private let cacheLimit = 16_384
private let cacheOverhead = 28 // AES-GCM nonce and tag in CryptoKit's combined representation.

private enum LicenseKeyError: Error {
    case unavailable
    case invalidData
    case keychain(OSStatus)
}

private struct Keychain {
    let scope: String

    private func query(_ account: String) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "\(scope).local-license.v1",
            kSecAttrAccount as String: account,
        ]
    }

    func read(_ account: String, limit: Int) throws -> Data? {
        var attributes = query(account)
        attributes[kSecReturnData as String] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(attributes as CFDictionary, &result)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw LicenseKeyError.keychain(status) }
        guard let data = result as? Data, !data.isEmpty, data.count <= limit else {
            throw LicenseKeyError.invalidData
        }
        return data
    }

    func add(_ account: String, data: Data) throws -> Bool {
        var attributes = query(account)
        attributes[kSecValueData as String] = data
        let status = SecItemAdd(attributes as CFDictionary, nil)
        if status == errSecDuplicateItem { return false }
        guard status == errSecSuccess else { throw LicenseKeyError.keychain(status) }
        return true
    }

    func save(_ account: String, data: Data) throws {
        if try add(account, data: data) { return }
        let status = SecItemUpdate(query(account) as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        guard status == errSecSuccess else { throw LicenseKeyError.keychain(status) }
    }
}

private struct KeyMaterial: Codable {
    let signing: Data
    let agreement: Data
    let peer: Data
}

private final class Identity {
    let signing: SecureEnclave.P256.Signing.PrivateKey
    private let material: KeyMaterial
    private let scope: String

    private init(encoded: Data, scope: String) throws {
        let material = try PropertyListDecoder().decode(KeyMaterial.self, from: encoded)
        self.signing = try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: material.signing)
        self.material = material
        self.scope = scope
    }

    static func open(_ keychain: Keychain, create: Bool = false) throws -> Identity? {
        if let stored = try keychain.read("identity", limit: 4096) {
            return try Identity(encoded: stored, scope: keychain.scope)
        }
        guard create else { return nil }
        guard SecureEnclave.isAvailable,
              let control = SecAccessControlCreateWithFlags(
                  nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, .privateKeyUsage, nil
              ) else {
            throw LicenseKeyError.unavailable
        }
        let signing = try SecureEnclave.P256.Signing.PrivateKey(accessControl: control)
        let agreement = try SecureEnclave.P256.KeyAgreement.PrivateKey(accessControl: control)
        // Retain only the peer's public key. Deriving the shared secret then requires this Mac's enclave.
        let peer = P256.KeyAgreement.PrivateKey().publicKey.x963Representation
        let material = KeyMaterial(signing: signing.dataRepresentation, agreement: agreement.dataRepresentation, peer: peer)
        let data = try PropertyListEncoder().encode(material)
        if try keychain.add("identity", data: data) {
            return try Identity(encoded: data, scope: keychain.scope)
        }
        // A concurrent process may have enrolled this installation first.
        guard let stored = try keychain.read("identity", limit: 4096) else {
            throw LicenseKeyError.invalidData
        }
        return try Identity(encoded: stored, scope: keychain.scope)
    }

    func cacheKey() throws -> SymmetricKey {
        let agreement = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: material.agreement)
        let peer = try P256.KeyAgreement.PublicKey(x963Representation: material.peer)
        let secret = try agreement.sharedSecretFromKeyAgreement(with: peer)
        return secret.hkdfDerivedSymmetricKey(
            using: SHA256.self,
            salt: Data("Nexora local license cache v1".utf8),
            sharedInfo: Data(scope.utf8) + signing.publicKey.x963Representation,
            outputByteCount: 32
        )
    }
}

@_cdecl("nexora_local_license_open")
func openIdentity(_ scope: UnsafePointer<CChar>, _ create: Int32, _ target: UnsafeMutablePointer<UnsafeMutableRawPointer?>) -> Int32 {
    target.pointee = nil
    do {
        let keychain = Keychain(scope: String(cString: scope))
        guard let identity = try Identity.open(keychain, create: create != 0) else { return 1 }
        target.pointee = Unmanaged.passRetained(identity).toOpaque()
        return 0
    } catch { return -1 }
}

@_cdecl("nexora_local_license_release")
func releaseIdentity(_ pointer: UnsafeMutableRawPointer) {
    Unmanaged<Identity>.fromOpaque(pointer).release()
}

@_cdecl("nexora_local_license_public")
func publicKey(_ pointer: UnsafeMutableRawPointer, _ output: UnsafeMutablePointer<UInt8>) -> Int32 {
    let identity = Unmanaged<Identity>.fromOpaque(pointer).takeUnretainedValue()
    let bytes = identity.signing.publicKey.x963Representation
    guard bytes.count == 65 else { return -1 }
    bytes.copyBytes(to: output, count: bytes.count)
    return 0
}

@_cdecl("nexora_local_license_sign")
func sign(_ pointer: UnsafeMutableRawPointer, _ message: UnsafePointer<UInt8>, _ count: Int, _ output: UnsafeMutablePointer<UInt8>) -> Int32 {
    let identity = Unmanaged<Identity>.fromOpaque(pointer).takeUnretainedValue()
    do {
        let signature = try identity.signing.signature(for: Data(bytes: message, count: count)).rawRepresentation
        guard signature.count == 64 else { return -1 }
        signature.copyBytes(to: output, count: signature.count)
        return 0
    } catch { return -1 }
}

@_cdecl("nexora_local_license_read")
func readCache(_ scope: UnsafePointer<CChar>, _ output: UnsafeMutablePointer<UInt8>, _ capacity: Int) -> Int32 {
    let keychain = Keychain(scope: String(cString: scope))
    do {
        guard let encrypted = try keychain.read("permit", limit: cacheLimit + cacheOverhead) else { return 0 }
        guard let identity = try Identity.open(keychain) else { return -1 }
        let data = try AES.GCM.open(AES.GCM.SealedBox(combined: encrypted), using: identity.cacheKey())
        guard !data.isEmpty, data.count <= min(capacity, cacheLimit) else { return -1 }
        data.copyBytes(to: output, count: data.count)
        return Int32(data.count)
    } catch { return -1 }
}

@_cdecl("nexora_local_license_save")
func saveCache(_ scope: UnsafePointer<CChar>, _ input: UnsafePointer<UInt8>, _ count: Int) -> Int32 {
    guard count > 0, count <= cacheLimit else { return -1 }
    let keychain = Keychain(scope: String(cString: scope))
    do {
        guard let identity = try Identity.open(keychain) else { return -1 }
        let bytes = Data(bytesNoCopy: UnsafeMutableRawPointer(mutating: input), count: count, deallocator: .none)
        guard let encrypted = try AES.GCM.seal(bytes, using: identity.cacheKey()).combined else { return -1 }
        try keychain.save("permit", data: encrypted)
        return 0
    } catch { return -1 }
}
