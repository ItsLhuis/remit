import { toCookieHeader } from "./cookies"
import { PORTAL_BASE_PATH, type PortalMessage } from "./instances"
import { type AuthEndpoint, postJson, type SignedIn } from "./requests"

export type PortalEndpoint = {
  auth: AuthEndpoint
  outbox: PortalMessage[]
}

export async function signInByEmailOtp(portal: PortalEndpoint, email: string): Promise<SignedIn> {
  await portal.auth.handler(
    postJson(`${PORTAL_BASE_PATH}/email-otp/send-verification-otp`, { email, type: "sign-in" })
  )

  const message = portal.outbox.findLast((sent) => sent.email === email)

  if (message?.kind !== "email-otp") throw new Error("The portal sent no sign-in code")

  const response = await portal.auth.handler(
    postJson(`${PORTAL_BASE_PATH}/sign-in/email-otp`, { email, otp: message.otp })
  )
  const body = (await response.json()) as { user: { id: string } }

  return { userId: body.user.id, cookies: toCookieHeader(response.headers) }
}

export async function signInByMagicLink(portal: PortalEndpoint, email: string): Promise<Headers> {
  await portal.auth.handler(postJson(`${PORTAL_BASE_PATH}/sign-in/magic-link`, { email }))

  const message = portal.outbox.findLast((sent) => sent.email === email)

  if (message?.kind !== "magic-link") throw new Error("The portal sent no magic link")

  const response = await portal.auth.handler(new Request(message.url))

  return toCookieHeader(response.headers)
}
