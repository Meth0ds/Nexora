import CryptoKit
import Foundation
import Darwin

umask(0o077)
guard CommandLine.arguments.count == 3, SecureEnclave.isAvailable else {
    exit(EXIT_FAILURE)
}

let command = CommandLine.arguments[1]
let handle = URL(fileURLWithPath: CommandLine.arguments[2])
do {
    switch command {
    case "create":
        let key = try SecureEnclave.P256.Signing.PrivateKey()
        try key.dataRepresentation.write(to: handle, options: .withoutOverwriting)
        print(key.publicKey.x963Representation.base64EncodedString())
    case "sign":
        let message = FileHandle.standardInput.readData(ofLength: 4097)
        guard !message.isEmpty, message.count <= 4096 else { exit(EXIT_FAILURE) }
        let key = try SecureEnclave.P256.Signing.PrivateKey(
            dataRepresentation: Data(contentsOf: handle)
        )
        let signature = try key.signature(for: message)
        FileHandle.standardOutput.write(signature.derRepresentation)
    default:
        exit(EXIT_FAILURE)
    }
} catch {
    FileHandle.standardError.write(Data("Secure Enclave operation failed\n".utf8))
    exit(EXIT_FAILURE)
}
