import { afterAll, beforeEach, expect, test, vi } from "vitest"

import { auth } from "@/lib/auth"

import { getRateLimitConnection } from "@/lib/rateLimit/connection"

import { makeAttachment, makeClient, makeMember, makeOrganization } from "@/tests/factories"

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  getDocumentObjectStream: vi.fn()
}))

// The session is real: `next/headers` is stubbed only to carry the sign-up cookie into the route, so
// the route's own `auth.api.getSession` and `getCurrentRole` resolve against the test database. Only
// the S3 read is stubbed, the external-IO boundary.
vi.mock("next/headers", () => ({
  headers: mocks.headers
}))

vi.mock("@/lib/storage/s3", () => ({
  getDocumentObjectStream: mocks.getDocumentObjectStream
}))

afterAll(async () => {
  const connection = await getRateLimitConnection()

  connection.disconnect()
})

// The first sign-up on an empty instance is admitted and returns a full session; the returned user
// is not a member of the business organization until a membership is created for it.
async function signUpSession(email: string): Promise<{ headers: Headers; userId: string }> {
  const signUp = await auth.api.signUpEmail({
    body: { email, password: "AttachmentRoute123!", name: "Route User" },
    returnHeaders: true
  })

  const cookie = signUp.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ")

  if (!cookie) throw new Error("Sign-up returned no session cookie")

  return { headers: new Headers({ cookie }), userId: signUp.response.user.id }
}

beforeEach(() => {
  vi.clearAllMocks()
})

test("refuses a signed-in non-member with the same not-found a missing attachment returns", async () => {
  const { headers } = await signUpSession("attachments-nonmember@example.test")

  await makeOrganization()

  const client = await makeClient()
  const attachment = await makeAttachment({ clientId: client.id })

  mocks.headers.mockResolvedValue(headers)

  const { GET } = await import("../route")

  const response = await GET(new Request("http://localhost/api/attachments/x"), {
    params: Promise.resolve({ id: attachment.id })
  })

  expect(response.status).toBe(404)
  expect(mocks.getDocumentObjectStream).not.toHaveBeenCalled()
})

test("serves a member the attachment the same setup refuses a non-member", async () => {
  const { headers, userId } = await signUpSession("attachments-member@example.test")

  const organization = await makeOrganization()

  await makeMember({ userId, organizationId: organization.id, role: "assistant" })

  const client = await makeClient()
  const attachment = await makeAttachment({ clientId: client.id })

  mocks.headers.mockResolvedValue(headers)
  mocks.getDocumentObjectStream.mockResolvedValue({
    body: new ReadableStream(),
    contentLength: 1024
  })

  const { GET } = await import("../route")

  const response = await GET(new Request("http://localhost/api/attachments/x"), {
    params: Promise.resolve({ id: attachment.id })
  })

  expect(response.status).toBe(200)
})
