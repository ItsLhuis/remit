import { randomUUID } from "node:crypto"
import { inflateRawSync } from "node:zlib"

import "reflect-metadata"

import { Extractor, IdPMetadata, SamlLib, SPMetadata } from "samlify"

import { escapeHtml } from "@remit/core"

export const MOCK_SAML_IDP_ENTITY_ID = "https://idp.example.test/saml"
export const MOCK_SAML_IDP_SSO_URL = "https://idp.example.test/saml/sso"

const REDIRECT_BINDING = "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect"
const RSA_SHA256 = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"
const SIGNING_KEY_ALGORITHM = {
  name: "RSASSA-PKCS1-v1_5",
  hash: "SHA-256",
  publicExponent: new Uint8Array([1, 0, 1]),
  modulusLength: 2048
}
const ASSERTION_LIFETIME_MS = 5 * 60 * 1000

export type MockSamlUser = {
  nameId: string
  email: string
  displayName: string
}

// How a response departs from a correct one, each in exactly one respect: `unsigned` carries no
// signature at all; `foreign-certificate` is signed by another key and carries that key's own
// certificate, as another IdP would; `foreign-key` is signed by another key but carries the
// trusted certificate, so only the cryptographic check can refuse it; `foreign-audience` is signed
// correctly for another service provider.
export type SamlResponseFault =
  "unsigned" | "foreign-certificate" | "foreign-key" | "foreign-audience"

// The form the browser posts to the SP's assertion consumer service.
export type SamlPostForm = {
  SAMLResponse: string
  RelayState?: string
}

export type MockSamlIdp = {
  entityId: string
  ssoUrl: string
  metadata: string
  answerAuthnRequest: (request: {
    signInUrl: URL
    serviceProviderMetadata: string
    user: MockSamlUser
    fault?: SamlResponseFault
  }) => SamlPostForm
  issueUnsolicitedResponse: (response: {
    serviceProviderMetadata: string
    user: MockSamlUser
  }) => SamlPostForm
}

type SigningIdentity = {
  privateKey: string
  certificate: string
}

type ServiceProvider = {
  entityId: string
  acsUrl: string
}

type ResponseInput = {
  serviceProvider: ServiceProvider
  user: MockSamlUser
  inResponseTo: string | null
  audience: string
}

// A SAML 2.0 identity provider in process: it publishes its metadata, answers an AuthnRequest sent
// by the HTTP-Redirect binding and issues IdP-initiated responses, both for the HTTP-POST binding,
// signing the assertion with RSA-SHA256. Its key pairs and self-signed certificates are generated
// per IdP, so none is ever committed.
export async function createMockSamlIdp(): Promise<MockSamlIdp> {
  const signing = await generateSigningIdentity("CN=Mock SAML IdP")
  const foreign = await generateSigningIdentity("CN=Another SAML IdP")
  const metadata = IdPMetadata({
    entityID: MOCK_SAML_IDP_ENTITY_ID,
    signingCert: signing.certificate,
    wantAuthnRequestsSigned: false,
    singleSignOnService: [{ Binding: REDIRECT_BINDING, Location: MOCK_SAML_IDP_SSO_URL }]
  }).getMetadata()

  const signResponse = (xml: string, fault?: SamlResponseFault): string => {
    if (fault === "unsigned") return xml

    const signer = fault === "foreign-certificate" || fault === "foreign-key" ? foreign : signing
    const presentedCertificate = fault === "foreign-key" ? signing.certificate : signer.certificate

    return SamlLib.constructSAMLSignature({
      rawSamlMessage: xml,
      referenceTagXPath: "/*[local-name(.)='Response']/*[local-name(.)='Assertion']",
      privateKey: signer.privateKey,
      signingCert: presentedCertificate,
      signatureAlgorithm: RSA_SHA256,
      isBase64Output: false,
      signatureConfig: {
        prefix: "ds",
        location: {
          reference:
            "/*[local-name(.)='Response']/*[local-name(.)='Assertion']/*[local-name(.)='Issuer']",
          action: "after"
        }
      }
    })
  }

  return {
    entityId: MOCK_SAML_IDP_ENTITY_ID,
    ssoUrl: MOCK_SAML_IDP_SSO_URL,
    metadata,
    answerAuthnRequest: ({ signInUrl, serviceProviderMetadata, user, fault }) => {
      const serviceProvider = readServiceProvider(serviceProviderMetadata)
      const authnRequest = readAuthnRequest(signInUrl)
      const relayState = signInUrl.searchParams.get("RelayState")

      if (`${signInUrl.origin}${signInUrl.pathname}` !== MOCK_SAML_IDP_SSO_URL) {
        throw new Error(`The sign-in URL ${signInUrl} is not this IdP's SSO endpoint`)
      }

      if (authnRequest.issuer !== serviceProvider.entityId) {
        throw new Error(`The AuthnRequest names the unknown SP ${authnRequest.issuer}`)
      }

      const audience =
        fault === "foreign-audience" ? "https://another-sp.example.test" : serviceProvider.entityId
      const xml = renderResponse({
        serviceProvider,
        user,
        inResponseTo: authnRequest.id,
        audience
      })

      return {
        SAMLResponse: Buffer.from(signResponse(xml, fault)).toString("base64"),
        ...(relayState ? { RelayState: relayState } : {})
      }
    },
    issueUnsolicitedResponse: ({ serviceProviderMetadata, user }) => {
      const serviceProvider = readServiceProvider(serviceProviderMetadata)
      const xml = renderResponse({
        serviceProvider,
        user,
        inResponseTo: null,
        audience: serviceProvider.entityId
      })

      return { SAMLResponse: Buffer.from(signResponse(xml)).toString("base64") }
    }
  }
}

async function generateSigningIdentity(name: string): Promise<SigningIdentity> {
  // Loaded here, never by a static import: `@peculiar/x509` 3 resolves its services through
  // `tsyringe`, which throws on import unless the `reflect-metadata` polyfill ran first, and the
  // import sorter would place a static import of it above the polyfill's.
  const { PemConverter, X509CertificateGenerator } = await import("@peculiar/x509")
  const keys = await crypto.subtle.generateKey(SIGNING_KEY_ALGORITHM, true, ["sign", "verify"])
  const notBefore = new Date()
  const certificate = await X509CertificateGenerator.createSelfSigned(
    {
      serialNumber: randomUUID().replaceAll("-", ""),
      name,
      notBefore,
      notAfter: new Date(notBefore.getTime() + 24 * 60 * 60 * 1000),
      signingAlgorithm: SIGNING_KEY_ALGORITHM,
      keys
    },
    crypto
  )
  const privateKey = await crypto.subtle.exportKey("pkcs8", keys.privateKey)

  return {
    privateKey: PemConverter.encode(privateKey, "PRIVATE KEY"),
    certificate: certificate.toString("base64")
  }
}

function readServiceProvider(serviceProviderMetadata: string): ServiceProvider {
  const metadata = SPMetadata(serviceProviderMetadata)
  const acsUrl = metadata.getAssertionConsumerService("post")

  if (typeof acsUrl !== "string") throw new Error("The SP metadata has no POST ACS endpoint")

  return { entityId: metadata.getEntityID(), acsUrl }
}

// The HTTP-Redirect binding carries the AuthnRequest DEFLATE-compressed and base64-encoded in the
// `SAMLRequest` query parameter (saml-bindings section 3.4.4.1).
function readAuthnRequest(signInUrl: URL): { id: string; issuer: string } {
  const encoded = signInUrl.searchParams.get("SAMLRequest")

  if (!encoded) throw new Error("The sign-in URL carries no SAMLRequest")

  const xml = inflateRawSync(Buffer.from(encoded, "base64")).toString()
  const extracted: Record<string, unknown> = Extractor.extract(xml, Extractor.loginRequestFields)
  const request = extracted.request
  const id = isRecord(request) ? request.id : undefined

  if (typeof id !== "string" || typeof extracted.issuer !== "string") {
    throw new Error("The AuthnRequest has no ID or Issuer")
  }

  return { id, issuer: extracted.issuer }
}

function renderResponse({ serviceProvider, user, inResponseTo, audience }: ResponseInput): string {
  const now = new Date()
  const issueInstant = now.toISOString()
  const notOnOrAfter = new Date(now.getTime() + ASSERTION_LIFETIME_MS).toISOString()
  const inResponseToAttribute = inResponseTo ? ` InResponseTo="${escapeHtml(inResponseTo)}"` : ""
  const acsUrl = escapeHtml(serviceProvider.acsUrl)

  return [
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_${randomUUID()}" Version="2.0" IssueInstant="${issueInstant}" Destination="${acsUrl}"${inResponseToAttribute}>`,
    `<saml:Issuer>${MOCK_SAML_IDP_ENTITY_ID}</saml:Issuer>`,
    `<samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>`,
    `<saml:Assertion ID="_${randomUUID()}" Version="2.0" IssueInstant="${issueInstant}">`,
    `<saml:Issuer>${MOCK_SAML_IDP_ENTITY_ID}</saml:Issuer>`,
    `<saml:Subject>`,
    `<saml:NameID Format="urn:oasis:names:tc:SAML:2.0:nameid-format:persistent">${escapeHtml(user.nameId)}</saml:NameID>`,
    `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">`,
    `<saml:SubjectConfirmationData NotOnOrAfter="${notOnOrAfter}" Recipient="${acsUrl}"${inResponseToAttribute}/>`,
    `</saml:SubjectConfirmation>`,
    `</saml:Subject>`,
    `<saml:Conditions NotBefore="${issueInstant}" NotOnOrAfter="${notOnOrAfter}">`,
    `<saml:AudienceRestriction><saml:Audience>${escapeHtml(audience)}</saml:Audience></saml:AudienceRestriction>`,
    `</saml:Conditions>`,
    `<saml:AuthnStatement AuthnInstant="${issueInstant}" SessionIndex="_${randomUUID()}">`,
    `<saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext>`,
    `</saml:AuthnStatement>`,
    `<saml:AttributeStatement>`,
    `<saml:Attribute Name="email"><saml:AttributeValue>${escapeHtml(user.email)}</saml:AttributeValue></saml:Attribute>`,
    `<saml:Attribute Name="displayName"><saml:AttributeValue>${escapeHtml(user.displayName)}</saml:AttributeValue></saml:Attribute>`,
    `</saml:AttributeStatement>`,
    `</saml:Assertion>`,
    `</samlp:Response>`
  ].join("")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}
