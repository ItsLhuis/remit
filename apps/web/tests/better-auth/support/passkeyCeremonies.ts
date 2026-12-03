import {
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON
} from "@simplewebauthn/server"

import { toCookieHeader, withResponseCookies } from "./cookies"
import { type AuthHandler, getRequest, postJson } from "./requests"
import { type SoftwareAuthenticator } from "./softwareAuthenticator"

export type PasskeyEndpoint = {
  basePath: string
  handler: AuthHandler
}

export type Ceremony<Options> = {
  options: Options
  cookies: Headers
}

// `cookies` are the signed-in user's: registration adds a passkey to the session's user.
export async function requestRegistrationOptions(
  endpoint: PasskeyEndpoint,
  cookies: Headers
): Promise<Ceremony<PublicKeyCredentialCreationOptionsJSON>> {
  const response = await endpoint.handler(
    getRequest(`${endpoint.basePath}/passkey/generate-register-options`, cookies)
  )

  return {
    options: (await response.json()) as PublicKeyCredentialCreationOptionsJSON,
    cookies: withResponseCookies(cookies, response.headers)
  }
}

export async function registerPasskey(
  endpoint: PasskeyEndpoint,
  cookies: Headers,
  authenticator: SoftwareAuthenticator,
  userVerified: boolean
): Promise<Response> {
  const ceremony = await requestRegistrationOptions(endpoint, cookies)
  const credential = authenticator.register(ceremony.options, { userVerified })

  return endpoint.handler(
    postJson(
      `${endpoint.basePath}/passkey/verify-registration`,
      { response: credential },
      ceremony.cookies
    )
  )
}

// A sign-in starts from a browser with no session, so the only cookie is the challenge cookie.
export async function requestAuthenticationOptions(
  endpoint: PasskeyEndpoint
): Promise<Ceremony<PublicKeyCredentialRequestOptionsJSON>> {
  const response = await endpoint.handler(
    getRequest(`${endpoint.basePath}/passkey/generate-authenticate-options`)
  )

  return {
    options: (await response.json()) as PublicKeyCredentialRequestOptionsJSON,
    cookies: toCookieHeader(response.headers)
  }
}

export async function signInWithPasskey(
  endpoint: PasskeyEndpoint,
  authenticator: SoftwareAuthenticator,
  userVerified: boolean
): Promise<Response> {
  const { options, cookies } = await requestAuthenticationOptions(endpoint)
  const assertion = authenticator.authenticate(options, { userVerified })

  return endpoint.handler(
    postJson(`${endpoint.basePath}/passkey/verify-authentication`, { response: assertion }, cookies)
  )
}
