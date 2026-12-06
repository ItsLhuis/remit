import { describe, expect, test } from "vitest"

import { type AuditActor } from "../actor"
import { AuditMetadataError } from "../metadata"
import { buildAuditRow } from "../row"

const USER_ID = "00000000-0000-4000-8000-000000000001"
const OTHER_USER_ID = "00000000-0000-4000-8000-000000000002"
const TOKEN_ID = "00000000-0000-4000-8000-000000000003"
const INVOICE_ID = "00000000-0000-4000-8000-000000000004"

function buildFor(actor: AuditActor) {
  return buildAuditRow("auth.password.changed", { actor })
}

function buildWithMetadata(metadata: unknown) {
  return buildAuditRow("client.created", {
    actor: { type: "anonymous" },
    metadata: metadata as { changedFields: string[] }
  })
}

describe("principal columns", () => {
  test("records a user actor with its session, roles and sign-in method, and keeps actor_user_id", () => {
    const row = buildFor({
      type: "user",
      userId: USER_ID,
      sessionId: "session-row-id",
      roles: ["owner"],
      authMethod: "password_totp"
    })

    expect(row).toMatchObject({
      actorType: "user",
      actorId: USER_ID,
      onBehalfOfType: null,
      onBehalfOfId: null,
      sessionId: "session-row-id",
      authMethod: "password_totp",
      actorRoles: ["owner"],
      actorUserId: USER_ID
    })
  })

  test("records an API token as the actor on behalf of the user who created it", () => {
    const row = buildFor({
      type: "api_token",
      tokenId: TOKEN_ID,
      createdByUserId: USER_ID,
      roles: ["accountant"]
    })

    expect(row).toMatchObject({
      actorType: "api_token",
      actorId: TOKEN_ID,
      onBehalfOfType: "user",
      onBehalfOfId: USER_ID,
      sessionId: null,
      authMethod: "api_token",
      actorRoles: ["accountant"],
      actorUserId: null
    })
  })

  test("records a system actor by its job name, on behalf of the requester when there is one", () => {
    const requested = buildFor({
      type: "system",
      name: "data_export.assemble",
      onBehalfOfUserId: OTHER_USER_ID,
      authMethod: "none"
    })
    const scheduled = buildFor({
      type: "system",
      name: "stripe.webhook",
      onBehalfOfUserId: null,
      authMethod: "provider_signature"
    })

    expect(requested).toMatchObject({
      actorType: "system",
      actorId: "data_export.assemble",
      onBehalfOfType: "user",
      onBehalfOfId: OTHER_USER_ID,
      authMethod: "none",
      actorUserId: null
    })
    expect(scheduled).toMatchObject({
      actorType: "system",
      actorId: "stripe.webhook",
      onBehalfOfType: null,
      onBehalfOfId: null,
      authMethod: "provider_signature"
    })
  })

  test("records a public link by the id of the row that holds its token", () => {
    const row = buildFor({ type: "public_link", holderId: INVOICE_ID, authMethod: "link_otp" })

    expect(row).toMatchObject({
      actorType: "public_link",
      actorId: INVOICE_ID,
      onBehalfOfType: null,
      onBehalfOfId: null,
      sessionId: null,
      authMethod: "link_otp",
      actorRoles: null,
      actorUserId: null
    })
  })

  test("records a host command by its name with the host shell as its method", () => {
    const row = buildFor({ type: "host_cli", command: "remit:restore" })

    expect(row).toMatchObject({
      actorType: "host_cli",
      actorId: "remit:restore",
      onBehalfOfType: null,
      onBehalfOfId: null,
      authMethod: "host_shell",
      actorUserId: null
    })
  })

  test("records an anonymous actor with no id and nothing else", () => {
    const row = buildFor({ type: "anonymous" })

    expect(row).toMatchObject({
      actorType: "anonymous",
      actorId: null,
      onBehalfOfType: null,
      onBehalfOfId: null,
      sessionId: null,
      authMethod: null,
      actorRoles: null,
      actorUserId: null
    })
  })

  test("refuses an actor other than anonymous when its id is missing or empty", () => {
    const missing = { type: "user", userId: null, sessionId: null, roles: null, authMethod: null }

    expect(() => buildFor(missing as unknown as AuditActor)).toThrow(/null exactly when/)
    expect(() => buildFor({ type: "public_link", holderId: "", authMethod: "link" })).toThrow(
      /non-empty/
    )
  })

  test("refuses an on-behalf-of principal whose id is empty", () => {
    const actor: AuditActor = {
      type: "api_token",
      tokenId: TOKEN_ID,
      createdByUserId: "",
      roles: null
    }

    expect(() => buildFor(actor)).toThrow(/non-empty/)
  })
})

describe("row", () => {
  test("names the event and leaves target, address and user agent null when none is given", () => {
    const row = buildFor({ type: "anonymous" })

    expect(row).toMatchObject({
      event: "auth.password.changed",
      targetEntityType: null,
      targetEntityId: null,
      metadata: null,
      ipAddress: null,
      userAgent: null
    })
  })

  test("carries the target, the address and the user agent it is given", () => {
    const row = buildAuditRow("invoice.paid", {
      actor: { type: "host_cli", command: "remit:seed-demo" },
      target: { type: "invoice", id: INVOICE_ID },
      metadata: { projectId: null, clientId: null, paymentId: "payment-id" },
      ipAddress: "203.0.113.7",
      userAgent: "vitest"
    })

    expect(row).toMatchObject({
      targetEntityType: "invoice",
      targetEntityId: INVOICE_ID,
      metadata: { projectId: null, clientId: null, paymentId: "payment-id" },
      ipAddress: "203.0.113.7",
      userAgent: "vitest"
    })
  })
})

describe("metadata", () => {
  test("keeps strings, safe integers, booleans, null, and arrays and objects of those", () => {
    const metadata = {
      text: "id-1",
      count: Number.MAX_SAFE_INTEGER,
      negative: -3,
      flag: false,
      empty: null,
      list: ["a", 1, true, null, [], {}],
      nested: { deeper: { values: [{ id: "x" }] } }
    }

    expect(buildWithMetadata(metadata).metadata).toEqual(metadata)
  })

  test.each([
    ["a fraction", 1.5],
    ["NaN", Number.NaN],
    ["infinity", Number.POSITIVE_INFINITY],
    ["an unsafe integer", Number.MAX_SAFE_INTEGER + 1]
  ])("refuses %s, which is not a safe integer", (_name, value) => {
    expect(() => buildWithMetadata({ nested: { list: [value] } })).toThrow(
      'Audit metadata at "nested.list[0]" is not a safe integer'
    )
  })

  test.each([
    ["a date", new Date(0)],
    ["a map", new Map()],
    ["a class instance", new URL("https://example.com")],
    ["undefined", undefined],
    ["a bigint", 1n],
    ["a function", () => undefined]
  ])("refuses %s, which is not a plain value", (_name, value) => {
    expect(() => buildWithMetadata({ value })).toThrow(
      'Audit metadata at "value" is not a plain value'
    )
  })

  test("refuses metadata that is not a plain object at the top", () => {
    expect(() => buildWithMetadata(["id-1"])).toThrow(AuditMetadataError)
    expect(() => buildWithMetadata("id-1")).toThrow(AuditMetadataError)
  })

  test("refuses an object with a symbol key", () => {
    expect(() => buildWithMetadata({ [Symbol("hidden")]: "id-1" })).toThrow(/symbol key/)
  })

  // The directive is the assertion: `pnpm typecheck` fails if the catalog ever accepts the email.
  // At run time the key passes, because the validator checks values and the catalog checks keys.
  test("leaves a key the event's catalog entry does not declare to the compiler", () => {
    const row = buildAuditRow("auth.login.failed", {
      actor: { type: "anonymous" },
      // @ts-expect-error `auth.login.failed` records the stage and never the claimed email
      metadata: { stage: "password", email: "person@example.com" }
    })

    expect(row.event).toBe("auth.login.failed")
  })

  test("names the path and never the refused value", () => {
    const secret = "person@example.com"

    expect(() => buildWithMetadata({ email: [secret, 0.5] })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining(secret) as string })
    )
  })
})
