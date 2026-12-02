import { createHash, randomBytes, randomUUID } from "node:crypto"

import { type CryptoKey, exportJWK, generateKeyPair, type JWK, SignJWT } from "jose"

import { http, HttpResponse, type RequestHandler } from "msw"

export const MOCK_IDP_ISSUER = "https://idp.example.test"

const SIGNING_ALGORITHM = "RS256"
const SIGNING_KEY_ID = "mock-idp-signing-key"

export type MockIdpUser = {
  sub: string
  email: string
  name: string
  groups: string[]
}

// How the token endpoint departs from a correct ID token: `foreign-key` signs with a key the JWKS
// does not publish (under the published key id, so only the signature check can refuse it), and
// `foreign-audience` names a client other than the one the code was issued to.
export type IdTokenFault = "foreign-key" | "foreign-audience"

export type RecordedTokenRequest = {
  codeVerifier: string | null
}

export type MockOidcIdp = {
  issuer: string
  clientId: string
  clientSecret: string
  handlers: RequestHandler[]
  tokenRequests: RecordedTokenRequest[]
}

type PendingAuthorization = {
  user: MockIdpUser
  redirectUri: string
  codeChallenge: string | null
  codeChallengeMethod: string | null
  nonce: string | null
}

type ClientCredentials = {
  clientId: string | null
  clientSecret: string | null
}

// An OpenID Connect provider served on the wire through MSW: discovery, JWKS, an authorization
// endpoint that signs in the directory user named by `login_hint` without a login page, and a token
// endpoint that checks the client secret, the redirect URI and the PKCE verifier as a real IdP
// would. Keys are generated per IdP, so none is ever committed.
export async function createMockOidcIdp({
  users,
  idTokenFault
}: {
  users: MockIdpUser[]
  idTokenFault?: IdTokenFault
}): Promise<MockOidcIdp> {
  const issuer = MOCK_IDP_ISSUER
  const clientId = "remit-workforce"
  const clientSecret = randomBytes(32).toString("base64url")
  const signingKey = await generateKeyPair(SIGNING_ALGORITHM)
  const foreignKey = await generateKeyPair(SIGNING_ALGORITHM)
  const publicJwk: JWK = {
    ...(await exportJWK(signingKey.publicKey)),
    kid: SIGNING_KEY_ID,
    alg: SIGNING_ALGORITHM,
    use: "sig"
  }
  const pendingAuthorizations = new Map<string, PendingAuthorization>()
  const tokenRequests: RecordedTokenRequest[] = []
  const endpoints = {
    discovery: `${issuer}/.well-known/openid-configuration`,
    authorization: `${issuer}/authorize`,
    token: `${issuer}/token`,
    jwks: `${issuer}/jwks`
  }

  const signIdToken = (authorization: PendingAuthorization): Promise<string> => {
    const { user, nonce } = authorization
    const audience = idTokenFault === "foreign-audience" ? "another-client" : clientId
    const key: CryptoKey =
      idTokenFault === "foreign-key" ? foreignKey.privateKey : signingKey.privateKey

    return new SignJWT({
      email: user.email,
      email_verified: true,
      name: user.name,
      groups: user.groups,
      ...(nonce ? { nonce } : {})
    })
      .setProtectedHeader({ alg: SIGNING_ALGORITHM, kid: SIGNING_KEY_ID, typ: "JWT" })
      .setIssuer(issuer)
      .setSubject(user.sub)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(key)
  }

  const handlers = [
    http.get(endpoints.discovery, () =>
      HttpResponse.json({
        issuer,
        authorization_endpoint: endpoints.authorization,
        token_endpoint: endpoints.token,
        jwks_uri: endpoints.jwks,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: [SIGNING_ALGORITHM],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
        code_challenge_methods_supported: ["S256"],
        scopes_supported: ["openid", "email", "profile", "offline_access"]
      })
    ),
    http.get(endpoints.jwks, () => HttpResponse.json({ keys: [publicJwk] })),
    http.get(endpoints.authorization, ({ request }) => {
      const query = new URL(request.url).searchParams
      const redirectUri = query.get("redirect_uri")

      if (query.get("client_id") !== clientId || !redirectUri) {
        return HttpResponse.json({ error: "invalid_request" }, { status: 400 })
      }

      const callback = new URL(redirectUri)
      const state = query.get("state")
      const user = users.find((candidate) => candidate.email === query.get("login_hint"))

      if (state) callback.searchParams.set("state", state)

      if (!user) {
        callback.searchParams.set("error", "access_denied")

        return redirectTo(callback)
      }

      const code = randomUUID()

      pendingAuthorizations.set(code, {
        user,
        redirectUri,
        codeChallenge: query.get("code_challenge"),
        codeChallengeMethod: query.get("code_challenge_method"),
        nonce: query.get("nonce")
      })
      callback.searchParams.set("code", code)

      return redirectTo(callback)
    }),
    http.post(endpoints.token, async ({ request }) => {
      const form = new URLSearchParams(await request.text())
      const client = readClientCredentials(request.headers, form)
      const code = form.get("code") ?? ""
      const codeVerifier = form.get("code_verifier")
      const authorization = pendingAuthorizations.get(code)

      tokenRequests.push({ codeVerifier })
      pendingAuthorizations.delete(code)

      if (client.clientId !== clientId || client.clientSecret !== clientSecret) {
        return HttpResponse.json({ error: "invalid_client" }, { status: 401 })
      }

      if (
        form.get("grant_type") !== "authorization_code" ||
        !authorization ||
        form.get("redirect_uri") !== authorization.redirectUri ||
        !isPkceSatisfied(authorization, codeVerifier)
      ) {
        return HttpResponse.json({ error: "invalid_grant" }, { status: 400 })
      }

      return HttpResponse.json({
        access_token: randomBytes(32).toString("base64url"),
        token_type: "Bearer",
        expires_in: 300,
        scope: "openid email profile",
        id_token: await signIdToken(authorization)
      })
    })
  ]

  return { issuer, clientId, clientSecret, handlers, tokenRequests }
}

// RFC 7636 section 4.2: the S256 challenge is the base64url SHA-256 of the verifier.
export function toS256Challenge(codeVerifier: string): string {
  return createHash("sha256").update(codeVerifier).digest("base64url")
}

function isPkceSatisfied(
  authorization: PendingAuthorization,
  codeVerifier: string | null
): boolean {
  if (!authorization.codeChallenge) return true
  if (authorization.codeChallengeMethod !== "S256" || !codeVerifier) return false

  return toS256Challenge(codeVerifier) === authorization.codeChallenge
}

function readClientCredentials(headers: Headers, form: URLSearchParams): ClientCredentials {
  const authorization = headers.get("authorization")

  if (!authorization?.startsWith("Basic ")) {
    return { clientId: form.get("client_id"), clientSecret: form.get("client_secret") }
  }

  const decoded = Buffer.from(authorization.slice("Basic ".length), "base64").toString()
  const separator = decoded.indexOf(":")

  return { clientId: decoded.slice(0, separator), clientSecret: decoded.slice(separator + 1) }
}

function redirectTo(location: URL): HttpResponse<null> {
  return new HttpResponse(null, { status: 302, headers: { location: location.toString() } })
}
