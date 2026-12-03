import { SPIKE_BASE_URL } from "./instances"

export type AuthHandler = (request: Request) => Promise<Response>

export type AuthEndpoint = {
  handler: AuthHandler
}

export type SignedIn = {
  userId: string
  cookies: Headers
}

export function getRequest(path: string, cookies = new Headers()): Request {
  return new Request(`${SPIKE_BASE_URL}${path}`, { headers: cookies })
}

export function postJson(
  path: string,
  body: Record<string, unknown>,
  cookies = new Headers()
): Request {
  const headers = new Headers(cookies)

  headers.set("content-type", "application/json")
  headers.set("origin", SPIKE_BASE_URL)

  return new Request(`${SPIKE_BASE_URL}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body)
  })
}
