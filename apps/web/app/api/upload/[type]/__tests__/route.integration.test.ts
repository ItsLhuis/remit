import { NextRequest } from "next/server"

import { afterAll, beforeEach, expect, test, vi } from "vitest"

import { auth } from "@/lib/auth"

import { getRateLimitConnection } from "@/lib/rateLimit/connection"

import { makeMember, makeOrganization } from "@/tests/factories"

const mocks = vi.hoisted(() => ({
  headers: vi.fn(),
  putUploadedObject: vi.fn()
}))

// The session is real: `next/headers` is stubbed only to carry the sign-up cookie into the route, so
// the route's own `auth.api.getSession` and `getCurrentRole` resolve against the test database. Only
// the S3 write is stubbed, the external-IO boundary.
vi.mock("next/headers", () => ({
  headers: mocks.headers
}))

vi.mock("@/lib/storage/s3", () => ({
  putUploadedObject: mocks.putUploadedObject
}))

afterAll(async () => {
  const connection = await getRateLimitConnection()

  connection.disconnect()
})

// The first sign-up on an empty instance is admitted and returns a full session; the returned user
// is not a member of the business organization until a membership is created for it.
async function signUpSession(email: string): Promise<{ headers: Headers; userId: string }> {
  const signUp = await auth.api.signUpEmail({
    body: { email, password: "UploadRoute123!", name: "Route User" },
    returnHeaders: true
  })

  const cookie = signUp.headers
    .getSetCookie()
    .map((entry) => entry.split(";")[0])
    .join("; ")

  if (!cookie) throw new Error("Sign-up returned no session cookie")

  return { headers: new Headers({ cookie }), userId: signUp.response.user.id }
}

function avatarUpload(): NextRequest {
  return new NextRequest("https://remit.test/api/upload/avatar", {
    method: "POST",
    headers: new Headers({ "content-type": "image/png", "content-length": "1024" }),
    body: new Uint8Array([1, 2, 3, 4])
  })
}

beforeEach(() => {
  vi.clearAllMocks()
})

test("refuses a signed-in non-member and stores nothing", async () => {
  const { headers } = await signUpSession("upload-nonmember@example.test")

  await makeOrganization()

  mocks.headers.mockResolvedValue(headers)

  const { POST } = await import("../route")

  const response = await POST(avatarUpload(), { params: Promise.resolve({ type: "avatar" }) })

  expect(response.status).toBe(403)
  expect(mocks.putUploadedObject).not.toHaveBeenCalled()
})

test("stores a member's valid image and returns the key it minted", async () => {
  const { headers, userId } = await signUpSession("upload-member@example.test")

  const organization = await makeOrganization()

  await makeMember({ userId, organizationId: organization.id, role: "owner" })

  mocks.headers.mockResolvedValue(headers)
  mocks.putUploadedObject.mockResolvedValue(undefined)

  const { POST } = await import("../route")

  const response = await POST(avatarUpload(), { params: Promise.resolve({ type: "avatar" }) })
  const body = (await response.json()) as { objectKey: string }

  expect(response.status).toBe(200)
  expect(body.objectKey).toMatch(/^avatars\/.+\.png$/)
})
