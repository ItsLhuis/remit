import { randomBytes } from "node:crypto"

import {
  scim,
  type SCIMIdentityState,
  type SCIMProjectedUserState,
  type SCIMProjection
} from "@better-auth/scim"

import { type BetterAuthPlugin } from "better-auth"

import { sql } from "drizzle-orm"
import { type PgTable } from "drizzle-orm/pg-core"

import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest"

import { database } from "@/tests/integration/database"

import { toCookieHeader } from "./support/cookies"
import {
  buildWorkforceAuth,
  SPIKE_BASE_URL,
  WORKFORCE_EMAIL_AND_PASSWORD
} from "./support/instances"
import { createSpikeSchema, dropSpikeSchema, type SpikeTables } from "./support/spikeSchema"

const SCIM_BASE_URL = `${SPIKE_BASE_URL}/api/auth/scim/v2`
const SCIM_USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User"
const SCIM_GROUP_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:Group"
const SCIM_PATCH_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:PatchOp"
const PROVISIONING_DOMAIN_ID = "remit-workforce"
const PASSWORD = "Correct-Horse-Battery-1"
const EMPLOYEE = {
  externalId: "acme-employee-7",
  email: "employee@acme.example",
  givenName: "Acme",
  familyName: "Employee"
}
const FINANCE_GROUP = { externalId: "acme-finance", displayName: "Acme Finance" }
const AUDITORS_GROUP = { externalId: "acme-auditors", displayName: "Acme Auditors" }
// The Remit side of the mapping, keyed by the IdP group's `externalId`: `auditor` is not a Remit
// role, so the existence check rejects what the auditors group maps to.
const REMIT_ROLE_BY_GROUP = new Map([
  [FINANCE_GROUP.externalId, "accountant"],
  [AUDITORS_GROUP.externalId, "auditor"]
])
const REMIT_ROLES: ReadonlySet<string> = new Set(["owner", "accountant", "assistant"])
const GRANT_MODEL = "remitRoleGrant"

// The test-owned grant table. The plugin hands `projection.reconcileUser` a Better Auth transaction
// adapter, which addresses a table only by a model Better Auth knows, so a Remit table written
// through it must be declared as a plugin model; that also builds it in the spike schema.
const roleGrantModel = {
  id: "remit-role-grant",
  schema: {
    [GRANT_MODEL]: {
      fields: {
        userId: {
          type: "string",
          required: true,
          references: { model: "user", field: "id", onDelete: "cascade" }
        },
        role: { type: "string", required: true }
      }
    }
  }
} satisfies BetterAuthPlugin

type ScimInstanceOptions = {
  rejectReconciliation?: (state: SCIMProjectedUserState) => boolean
}

type ScimGroup = {
  externalId: string
  displayName: string
}

type ScimRequest = {
  method: "POST" | "PATCH"
  path: string
  body: Record<string, unknown>
  bearer: string | undefined
}

type ScimResponse = {
  status: number
  body: Record<string, unknown>
}

type GrantRow = {
  userId: string
  role: string
}

// Native adapter transactions are on for this instance only: without them every SCIM route answers
// 501.
function buildScimAuth({ rejectReconciliation }: ScimInstanceOptions = {}) {
  const projectedStates: SCIMProjectedUserState[] = []
  const identityStates: SCIMIdentityState[] = []
  const resetTokens: string[] = []
  const grantCountsBeforeRefusal: number[] = []
  const projection: SCIMProjection = {
    roles: {
      map: ({ source }) => {
        const role = source.externalId ? REMIT_ROLE_BY_GROUP.get(source.externalId) : undefined

        return role ? [role] : []
      },
      exists: ({ role }) => REMIT_ROLES.has(role)
    },
    reconcileUser: async (state, { database: transaction }) => {
      projectedStates.push(state)

      await transaction.deleteMany({
        model: GRANT_MODEL,
        where: [{ field: "userId", value: state.userId }]
      })

      for (const role of new Set(state.grants.map((grant) => grant.role))) {
        await transaction.create({ model: GRANT_MODEL, data: { userId: state.userId, role } })
      }

      if (!rejectReconciliation?.(state)) return

      // Counted through the transaction, the only reader that sees its uncommitted writes: a rollback
      // test then tells a grant written and rolled back from a write that threw before the refusal.
      grantCountsBeforeRefusal.push(
        await transaction.count({
          model: GRANT_MODEL,
          where: [{ field: "userId", value: state.userId }]
        })
      )

      throw new Error("Remit refused the grants")
    }
  }
  const { auth, tables } = buildWorkforceAuth({
    transaction: true,
    plugins: [
      roleGrantModel,
      scim({
        connections: [],
        managedConnections: { credentialHashSecret: randomBytes(32).toString("hex") },
        projection,
        identity: {
          reconcileUser: (state) => {
            identityStates.push(state)
          }
        }
      })
    ],
    options: {
      emailAndPassword: {
        ...WORKFORCE_EMAIL_AND_PASSWORD,
        sendResetPassword: async ({ token }) => {
          resetTokens.push(token)
        }
      }
    }
  })

  return { auth, tables, projectedStates, identityStates, resetTokens, grantCountsBeforeRefusal }
}

type ScimAuth = ReturnType<typeof buildScimAuth>["auth"]

function requireTable(tables: SpikeTables, model: string): PgTable {
  const table = tables[model]

  if (!table) throw new Error(`No spike table for the model ${model}`)

  return table
}

// The managed connection is created through the server-only API, which takes no session: the actor
// is whatever id the caller passes, so who may create one is the caller's to check.
async function issueBearer(auth: ScimAuth): Promise<string> {
  const { token } = await auth.api.createSCIMManagedConnection({
    body: {
      creationRequestId: `remit-${randomBytes(12).toString("hex")}`,
      provisioningDomainId: PROVISIONING_DOMAIN_ID,
      actorId: "remit-operator",
      scopes: ["scim.users.read", "scim.users.write", "scim.groups.read", "scim.groups.write"],
      expiresAt: new Date(Date.now() + 60 * 60 * 1000)
    }
  })

  return token
}

// The directory's requests carry a bearer and no cookie or `Origin`, as an IdP's SCIM client sends.
async function sendScim(auth: ScimAuth, request: ScimRequest): Promise<ScimResponse> {
  const headers = new Headers({ "content-type": "application/scim+json" })

  if (request.bearer) headers.set("authorization", `Bearer ${request.bearer}`)

  const response = await auth.handler(
    new Request(`${SCIM_BASE_URL}${request.path}`, {
      method: request.method,
      headers,
      body: JSON.stringify(request.body)
    })
  )

  return { status: response.status, body: (await response.json()) as Record<string, unknown> }
}

function createEmployeeRequest(bearer: string | undefined): ScimRequest {
  return {
    method: "POST",
    path: "/Users",
    body: {
      schemas: [SCIM_USER_SCHEMA],
      externalId: EMPLOYEE.externalId,
      userName: EMPLOYEE.email,
      name: { givenName: EMPLOYEE.givenName, familyName: EMPLOYEE.familyName },
      emails: [{ value: EMPLOYEE.email, type: "work", primary: true }],
      active: true
    },
    bearer
  }
}

function createGroupRequest(group: ScimGroup, memberIds: string[], bearer: string): ScimRequest {
  return {
    method: "POST",
    path: "/Groups",
    body: {
      schemas: [SCIM_GROUP_SCHEMA],
      ...group,
      members: memberIds.map((value) => ({ value }))
    },
    bearer
  }
}

function patchRequest(
  path: string,
  operation: Record<string, unknown>,
  bearer: string
): ScimRequest {
  return {
    method: "PATCH",
    path,
    body: { schemas: [SCIM_PATCH_SCHEMA], Operations: [operation] },
    bearer
  }
}

function setActiveRequest(scimUserId: string, active: boolean, bearer: string): ScimRequest {
  return patchRequest(
    `/Users/${scimUserId}`,
    { op: "replace", path: "active", value: active },
    bearer
  )
}

function requireCreatedId(response: ScimResponse): string {
  const { id } = response.body

  if (response.status !== 201 || typeof id !== "string") {
    throw new Error(`SCIM answered ${response.status}: ${JSON.stringify(response.body)}`)
  }

  return id
}

describe("SCIM group-to-role projection and deactivation on the workforce instance", () => {
  const instance = buildScimAuth()
  const { auth, tables } = instance
  const userTable = requireTable(tables, "user")
  const sessionTable = requireTable(tables, "session")
  const scimUserTable = requireTable(tables, "scimUser")
  const scimGroupTable = requireTable(tables, "scimGroup")
  const scimGroupMemberTable = requireTable(tables, "scimGroupMember")
  const projectionGrantTable = requireTable(tables, "scimProjectionGrant")
  const managedCredentialTable = requireTable(tables, "scimManagedCredential")
  const grantTable = requireTable(tables, GRANT_MODEL)

  const listGrants = async (): Promise<GrantRow[]> =>
    database.execute<GrantRow>(sql`SELECT "userId", role FROM ${grantTable} ORDER BY role`)

  const findEmployee = async (): Promise<{ id: string } | undefined> => {
    const rows = await database.execute<{ id: string }>(
      sql`SELECT id FROM ${userTable} WHERE email = ${EMPLOYEE.email}`
    )

    return rows[0]
  }

  const countSessions = async (userId: string): Promise<number> =>
    database.$count(sessionTable, sql`"userId" = ${userId}`)

  const provisionFinanceEmployee = async (bearer: string) => {
    const scimUserId = requireCreatedId(await sendScim(auth, createEmployeeRequest(bearer)))
    const groupId = requireCreatedId(
      await sendScim(auth, createGroupRequest(FINANCE_GROUP, [scimUserId], bearer))
    )
    const employee = await findEmployee()

    if (!employee) throw new Error("SCIM provisioned no Better Auth user")

    return { scimUserId, groupId, userId: employee.id }
  }

  // A SCIM-provisioned user has no password and the workforce instance offers no passwordless
  // sign-in, so the user takes the one path open to them: a password reset, then a password
  // sign-in, which sets real session cookies, the cookie-cached session data included.
  const signInEmployee = async (): Promise<Headers> => {
    await auth.api.requestPasswordReset({ body: { email: EMPLOYEE.email } })

    const token = instance.resetTokens.at(-1)

    if (!token) throw new Error("No password reset token was sent")

    await auth.api.resetPassword({ body: { token, newPassword: PASSWORD } })

    const { headers } = await auth.api.signInEmail({
      body: { email: EMPLOYEE.email, password: PASSWORD },
      returnHeaders: true
    })

    return toCookieHeader(headers)
  }

  beforeAll(async () => {
    await createSpikeSchema([tables])
  })

  // `tests/integration/setup.ts` truncates only `public`, so the spike schema is reset here.
  beforeEach(async () => {
    const tableList = sql.join(
      Object.values(tables).map((table) => sql`${table}`),
      sql.raw(", ")
    )

    await database.execute(sql`TRUNCATE TABLE ${tableList} CASCADE`)
    instance.projectedStates.length = 0
    instance.identityStates.length = 0
    instance.resetTokens.length = 0
  })

  afterAll(async () => {
    await dropSpikeSchema()
  })

  test("a managed connection issues a bearer credential and stores only its digest when the server API creates it", async () => {
    const bearer = await issueBearer(auth)
    const credentials = await database.execute<Record<string, unknown>>(
      sql`SELECT * FROM ${managedCredentialTable}`
    )

    expect(bearer).toMatch(/^ba_scim_credential_[\w-]+\.[\w-]+$/)
    expect(credentials).toHaveLength(1)
    expect(Object.values(credentials[0] ?? {})).not.toContain(bearer)
  })

  test("a group pushed over SCIM grants its mapped Remit role when the user is a member", async () => {
    const bearer = await issueBearer(auth)

    const { userId } = await provisionFinanceEmployee(bearer)

    expect(await listGrants()).toEqual([{ userId, role: "accountant" }])
    expect(instance.projectedStates.at(-1)).toEqual({
      provisioningDomainId: PROVISIONING_DOMAIN_ID,
      userId,
      active: true,
      sources: [
        expect.objectContaining({ provisioningDomainId: PROVISIONING_DOMAIN_ID, active: true })
      ],
      grants: [
        { role: "accountant", source: { type: "group", id: expect.any(String), ...FINANCE_GROUP } }
      ]
    })
  })

  test("removing the user from the group revokes the role when the group is patched", async () => {
    const bearer = await issueBearer(auth)
    const { scimUserId, groupId, userId } = await provisionFinanceEmployee(bearer)

    const response = await sendScim(
      auth,
      patchRequest(
        `/Groups/${groupId}`,
        { op: "remove", path: `members[value eq "${scimUserId}"]` },
        bearer
      )
    )

    expect(response.status).toBe(200)
    expect(instance.projectedStates.at(-1)).toMatchObject({ userId, active: true, grants: [] })
    expect(await listGrants()).toEqual([])
    expect(await database.$count(projectionGrantTable)).toBe(0)
  })

  test("deactivation reaches the callbacks, revokes the role and deletes the sessions when active is set to false", async () => {
    const bearer = await issueBearer(auth)
    const { scimUserId, userId } = await provisionFinanceEmployee(bearer)
    const cookies = await signInEmployee()
    const sessionsBefore = await countSessions(userId)

    const response = await sendScim(auth, setActiveRequest(scimUserId, false, bearer))
    const session = await auth.api.getSession({
      headers: cookies,
      query: { disableCookieCache: true }
    })

    expect(sessionsBefore).toBe(1)
    expect(response.status).toBe(200)
    expect(response.body.active).toBe(false)
    expect(instance.projectedStates.at(-1)).toMatchObject({ userId, active: false, grants: [] })
    expect(instance.identityStates.at(-1)).toMatchObject({ userId, active: false })
    expect(await listGrants()).toEqual([])
    expect(await countSessions(userId)).toBe(0)
    expect(session).toBeNull()
  })

  test.each([
    {
      description: "without a bearer",
      present: () => undefined,
      detail: "SCIM bearer token is required"
    },
    {
      description: "with a wrong secret for an issued credential",
      present: (issued: string) => `${issued.slice(0, issued.indexOf(".") + 1)}${"x".repeat(48)}`,
      detail: "Invalid SCIM bearer token"
    }
  ])(
    "a SCIM request $description is refused and provisions nothing when it creates a user",
    async ({ present, detail }) => {
      const issued = await issueBearer(auth)

      const response = await sendScim(auth, createEmployeeRequest(present(issued)))

      expect(response.status).toBe(401)
      expect(response.body.detail).toBe(detail)
      expect(await findEmployee()).toBeUndefined()
      expect(await database.$count(scimUserTable)).toBe(0)
      expect(instance.projectedStates).toHaveLength(0)
      expect(instance.identityStates).toHaveLength(0)
    }
  )

  test("a group whose mapped role fails the existence check grants nothing when the user is a member", async () => {
    const bearer = await issueBearer(auth)
    const scimUserId = requireCreatedId(await sendScim(auth, createEmployeeRequest(bearer)))

    const response = await sendScim(auth, createGroupRequest(AUDITORS_GROUP, [scimUserId], bearer))

    expect(response.status).toBe(201)
    expect(instance.projectedStates.at(-1)).toMatchObject({ active: true, grants: [] })
    expect(await listGrants()).toEqual([])
    expect(await database.$count(projectionGrantTable)).toBe(0)
  })

  test("re-activation restores the role when active is set back to true", async () => {
    const bearer = await issueBearer(auth)
    const { scimUserId, userId } = await provisionFinanceEmployee(bearer)

    await sendScim(auth, setActiveRequest(scimUserId, false, bearer))
    const response = await sendScim(auth, setActiveRequest(scimUserId, true, bearer))

    expect(response.status).toBe(200)
    expect(instance.projectedStates.at(-1)).toMatchObject({ userId, active: true })
    expect(await listGrants()).toEqual([{ userId, role: "accountant" }])
  })

  // Deactivation deletes session rows only: Better Auth keeps no disabled state on a user.
  test("a deactivated user signs in again with a password when nothing refuses the sign-in", async () => {
    const bearer = await issueBearer(auth)
    const { scimUserId, userId } = await provisionFinanceEmployee(bearer)

    await signInEmployee()
    await sendScim(auth, setActiveRequest(scimUserId, false, bearer))
    const signIn = await auth.api.signInEmail({
      body: { email: EMPLOYEE.email, password: PASSWORD }
    })

    expect(signIn.user.id).toBe(userId)
    expect(await countSessions(userId)).toBe(1)
  })

  test("a cookie-cached session still resolves after deactivation when the cache has not expired", async () => {
    const bearer = await issueBearer(auth)
    const { scimUserId, userId } = await provisionFinanceEmployee(bearer)
    const cookies = await signInEmployee()

    await sendScim(auth, setActiveRequest(scimUserId, false, bearer))
    const session = await auth.api.getSession({ headers: cookies })

    expect(await countSessions(userId)).toBe(0)
    expect(session?.user.id).toBe(userId)
  })

  describe("when the projection callback throws", () => {
    test("the SCIM request is rolled back and leaves no user when it provisions the user", async () => {
      const failing = buildScimAuth({ rejectReconciliation: () => true })
      const bearer = await issueBearer(failing.auth)

      const response = await sendScim(failing.auth, createEmployeeRequest(bearer))

      expect(failing.projectedStates).toHaveLength(1)
      expect(response.status).toBe(500)
      expect(response.body.detail).toBe("SCIM projection reconciliation failed")
      expect(await findEmployee()).toBeUndefined()
      expect(await database.$count(scimUserTable)).toBe(0)
    })

    test("the SCIM request is rolled back and leaves no membership or grant when the callback wrote the grant", async () => {
      const failing = buildScimAuth({ rejectReconciliation: (state) => state.grants.length > 0 })
      const bearer = await issueBearer(failing.auth)
      const scimUserId = requireCreatedId(
        await sendScim(failing.auth, createEmployeeRequest(bearer))
      )

      const response = await sendScim(
        failing.auth,
        createGroupRequest(FINANCE_GROUP, [scimUserId], bearer)
      )

      expect(failing.grantCountsBeforeRefusal).toEqual([1])
      expect(response.status).toBe(500)
      expect(response.body.detail).toBe("SCIM projection reconciliation failed")
      expect(await listGrants()).toEqual([])
      expect(await database.$count(scimGroupTable)).toBe(0)
      expect(await database.$count(scimGroupMemberTable)).toBe(0)
      expect(await database.$count(projectionGrantTable)).toBe(0)
    })
  })
})
