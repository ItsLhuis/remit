import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto"

import {
  type AuthenticationResponseJSON,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON
} from "@simplewebauthn/server"
import { cose, isoBase64URL, isoCBOR } from "@simplewebauthn/server/helpers"

// Authenticator data flag bits (WebAuthn Level 3, "Authenticator Data").
const USER_PRESENT = 0x01
const USER_VERIFIED = 0x04
const ATTESTED_CREDENTIAL_DATA = 0x40
// A `none` attestation carries no authenticator model, so the AAGUID is all zeros.
const ANONYMOUS_AAGUID = Buffer.alloc(16)

type Ceremony = {
  userVerified: boolean
}

export type SoftwareAuthenticator = {
  register(
    options: PublicKeyCredentialCreationOptionsJSON,
    ceremony: Ceremony
  ): RegistrationResponseJSON
  authenticate(
    options: PublicKeyCredentialRequestOptionsJSON,
    ceremony: Ceremony
  ): AuthenticationResponseJSON
}

// One ES256 credential with a key pair generated per authenticator, answering ceremonies as a
// browser and a platform authenticator together would: user presence is always asserted, user
// verification only when the ceremony says so, whatever the options asked for.
export function createSoftwareAuthenticator({
  rpID,
  origin
}: {
  rpID: string
  origin: string
}): SoftwareAuthenticator {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const credentialIdBytes = randomBytes(16)
  const credentialId = isoBase64URL.fromBuffer(credentialIdBytes)
  const rpIdHash = sha256(Buffer.from(rpID))
  let signCount = 0

  const authenticatorData = (
    flags: number,
    attestedCredentialData = Buffer.alloc(0)
  ): Buffer<ArrayBuffer> => {
    const counter = Buffer.alloc(4)

    counter.writeUInt32BE(signCount)

    return Buffer.concat([rpIdHash, Buffer.from([flags]), counter, attestedCredentialData])
  }

  return {
    register(options, { userVerified }) {
      const clientDataJSON = encodeClientData("webauthn.create", options.challenge, origin)
      const credentialIdLength = Buffer.alloc(2)

      credentialIdLength.writeUInt16BE(credentialIdBytes.length)

      const attestedCredentialData = Buffer.concat([
        ANONYMOUS_AAGUID,
        credentialIdLength,
        credentialIdBytes,
        encodeCosePublicKey(publicKey.export({ format: "jwk" }))
      ])
      const authData = authenticatorData(
        flagsFor(userVerified) | ATTESTED_CREDENTIAL_DATA,
        attestedCredentialData
      )
      const attestationObject = isoCBOR.encode(
        new Map<string, string | Uint8Array | Map<string, never>>([
          ["fmt", "none"],
          ["attStmt", new Map<string, never>()],
          ["authData", authData]
        ])
      )

      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        response: {
          clientDataJSON: isoBase64URL.fromBuffer(clientDataJSON),
          attestationObject: isoBase64URL.fromBuffer(attestationObject),
          transports: ["internal"]
        },
        authenticatorAttachment: "platform",
        clientExtensionResults: {}
      }
    },
    authenticate(options, { userVerified }) {
      signCount += 1

      const clientDataJSON = encodeClientData("webauthn.get", options.challenge, origin)
      const authData = authenticatorData(flagsFor(userVerified))
      // An assertion signs authenticatorData || SHA-256(clientDataJSON); Node's ECDSA output is
      // already the DER encoding WebAuthn expects for ES256.
      const signature = sign(
        "sha256",
        Buffer.concat([authData, sha256(clientDataJSON)]),
        privateKey
      )

      return {
        id: credentialId,
        rawId: credentialId,
        type: "public-key",
        response: {
          clientDataJSON: isoBase64URL.fromBuffer(clientDataJSON),
          authenticatorData: isoBase64URL.fromBuffer(authData),
          signature: isoBase64URL.fromBuffer(signature)
        },
        authenticatorAttachment: "platform",
        clientExtensionResults: {}
      }
    }
  }
}

function flagsFor(userVerified: boolean): number {
  return userVerified ? USER_PRESENT | USER_VERIFIED : USER_PRESENT
}

function encodeClientData(type: string, challenge: string, origin: string): Buffer<ArrayBuffer> {
  return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }))
}

function encodeCosePublicKey(jwk: { x?: string; y?: string }): Uint8Array {
  if (!jwk.x || !jwk.y) throw new Error("The generated P-256 key exported no coordinates")

  return isoCBOR.encode(
    new Map<number, number | Uint8Array>([
      [cose.COSEKEYS.kty, cose.COSEKTY.EC2],
      [cose.COSEKEYS.alg, cose.COSEALG.ES256],
      [cose.COSEKEYS.crv, cose.COSECRV.P256],
      [cose.COSEKEYS.x, isoBase64URL.toBuffer(jwk.x)],
      [cose.COSEKEYS.y, isoBase64URL.toBuffer(jwk.y)]
    ])
  )
}

function sha256(data: Buffer): Buffer<ArrayBuffer> {
  return createHash("sha256").update(data).digest()
}
