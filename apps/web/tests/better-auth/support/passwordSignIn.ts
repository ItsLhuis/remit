import { toCookieHeader } from "./cookies"
import { WORKFORCE_BASE_PATH } from "./instances"
import { type AuthEndpoint, postJson, type SignedIn } from "./requests"

export const WORKFORCE_PASSWORD = "Correct-Horse-Battery-1"

// Sign-up signs the user in, as `autoSignIn` does in production.
export async function signUpWithPassword(auth: AuthEndpoint, email: string): Promise<SignedIn> {
  const response = await auth.handler(
    postJson(`${WORKFORCE_BASE_PATH}/sign-up/email`, {
      email,
      password: WORKFORCE_PASSWORD,
      name: "Workforce User"
    })
  )
  const body = (await response.json()) as { user: { id: string } }

  return { userId: body.user.id, cookies: toCookieHeader(response.headers) }
}

// `extraBody` is sent as the browser sends it, so a client can add fields the endpoint ignores.
export function signInWithPassword(
  auth: AuthEndpoint,
  email: string,
  extraBody: Record<string, unknown> = {}
): Promise<Response> {
  return auth.handler(
    postJson(`${WORKFORCE_BASE_PATH}/sign-in/email`, {
      ...extraBody,
      email,
      password: WORKFORCE_PASSWORD
    })
  )
}
