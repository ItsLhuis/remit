import { toCookieHeader } from "./cookies"
import { SPIKE_BASE_URL, WORKFORCE_BASE_PATH } from "./instances"
import {
  MOCK_SAML_IDP_ENTITY_ID,
  type MockSamlIdp,
  type MockSamlUser,
  type SamlPostForm,
  type SamlResponseFault
} from "./mockSamlIdp"
import { type AuthEndpoint, postJson } from "./requests"

export const SSO_CALLBACK_URL = `${SPIKE_BASE_URL}/dashboard`

export type SsoSignInStart = {
  authorizationUrl: URL
  cookies: Headers
}

// The provider is found by the email's domain; `authorizationUrl` is the IdP's, and `cookies` hold
// the signed state the OIDC callback is checked against.
export async function startSsoSignIn(auth: AuthEndpoint, email: string): Promise<SsoSignInStart> {
  const response = await auth.handler(
    postJson(`${WORKFORCE_BASE_PATH}/sign-in/sso`, { email, callbackURL: SSO_CALLBACK_URL })
  )
  const body = (await response.json()) as { url: string }

  return { authorizationUrl: new URL(body.url), cookies: toCookieHeader(response.headers) }
}

// The browser's visit to the OIDC IdP: the mock signs the user in and redirects back with a code.
export async function authorizeAtOidcIdp(authorizationUrl: URL): Promise<URL> {
  const response = await fetch(authorizationUrl, { redirect: "manual" })
  const location = response.headers.get("location")

  if (!location) throw new Error(`The IdP answered ${response.status} without a redirect`)

  return new URL(location)
}

export async function completeOidcSignIn(
  auth: AuthEndpoint,
  email: string
): Promise<{ signIn: SsoSignInStart; callback: Response }> {
  const signIn = await startSsoSignIn(auth, email)
  const callbackUrl = await authorizeAtOidcIdp(signIn.authorizationUrl)
  const callback = await auth.handler(new Request(callbackUrl, { headers: signIn.cookies }))

  return { signIn, callback }
}

export function samlAcsUrl(providerId: string): string {
  return `${SPIKE_BASE_URL}${WORKFORCE_BASE_PATH}/sso/saml2/sp/acs/${providerId}`
}

export async function fetchServiceProviderMetadata(
  auth: AuthEndpoint,
  providerId: string
): Promise<string> {
  const response = await auth.handler(
    new Request(
      `${SPIKE_BASE_URL}${WORKFORCE_BASE_PATH}/sso/saml2/sp/metadata?providerId=${providerId}`
    )
  )

  return response.text()
}

// The browser's cross-site POST from the SAML IdP: it carries the IdP's origin and no Remit cookie.
export function postToAcs(
  auth: AuthEndpoint,
  providerId: string,
  form: SamlPostForm
): Promise<Response> {
  return auth.handler(
    new Request(samlAcsUrl(providerId), {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: new URL(MOCK_SAML_IDP_ENTITY_ID).origin
      },
      body: new URLSearchParams(form)
    })
  )
}

export async function signInAtSamlIdp(
  auth: AuthEndpoint,
  {
    providerId,
    idp,
    user,
    fault
  }: { providerId: string; idp: MockSamlIdp; user: MockSamlUser; fault?: SamlResponseFault }
): Promise<SamlPostForm> {
  const { authorizationUrl } = await startSsoSignIn(auth, user.email)
  const serviceProviderMetadata = await fetchServiceProviderMetadata(auth, providerId)

  return idp.answerAuthnRequest({
    signInUrl: authorizationUrl,
    serviceProviderMetadata,
    user,
    fault
  })
}
