export function toCookieHeader(headers: Headers): Headers {
  const cookie = headers
    .getSetCookie()
    .map((setCookie) => setCookie.split(";")[0])
    .join("; ")

  return new Headers({ cookie })
}

// Later cookies replace earlier ones of the same name, as a browser's cookie jar does.
export function withResponseCookies(cookies: Headers, responseHeaders: Headers): Headers {
  const jar = new Map<string, string>()

  for (const header of [cookies, toCookieHeader(responseHeaders)]) {
    for (const pair of (header.get("cookie") ?? "").split("; ").filter(Boolean)) {
      jar.set(pair.slice(0, pair.indexOf("=")), pair)
    }
  }

  return new Headers({ cookie: [...jar.values()].join("; ") })
}
