import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http"
import { type AddressInfo } from "node:net"

import { eq, sql } from "drizzle-orm"

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

import { auditLogs, webhookDeliveries, webhookEndpoints } from "@/database/schema"

import { makeWebhookDelivery, makeWebhookEndpoint } from "@/tests/factories"
import { database } from "@/tests/integration/database"

import { sendWebhookDelivery, settleExhaustedWebhookDelivery, WebhookRetryError } from "../delivery"
import { WEBHOOK_DISABLE_AFTER_FAILURES, WEBHOOK_MAX_ATTEMPTS } from "../services/deliveryPolicy"
import { verifyWebhookSignature } from "../services/signature"

// `127.0.0.1` is allowlisted so the local receiver below is reachable over plain HTTP, the way an
// operator would allow an automation server on their own network. `localhost` deliberately is not:
// the exact-hostname allowlist is what makes the name case below a real refusal.
vi.mock("@/lib/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/config/env")>()

  return { ...actual, env: { ...actual.env, REMIT_WEBHOOK_ALLOWED_HOSTS: ["127.0.0.1"] } }
})

type ReceivedRequest = {
  headers: IncomingHttpHeaders
  body: string
}

let server: Server
let received: ReceivedRequest[]
let respond: (response: ServerResponse) => void
let receiverUrl: string

beforeEach(async () => {
  received = []
  respond = (response) => {
    response.statusCode = 204
    response.end()
  }

  server = createServer((request, response) => {
    let body = ""

    request.on("data", (chunk: Buffer) => {
      body += chunk.toString("utf8")
    })
    request.on("end", () => {
      received.push({ headers: request.headers, body })
      respond(response)
    })
  })

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))

  receiverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`
})

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

async function readDelivery(id: string) {
  const [row] = await database.select().from(webhookDeliveries).where(eq(webhookDeliveries.id, id))

  return row
}

function firstOutcome(attempts: unknown): unknown {
  return Array.isArray(attempts) ? (attempts[0] as { outcome?: unknown }).outcome : undefined
}

async function waitUntilBlockedOnALock(): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const rows = await database.execute<{ waiting: number }>(
      sql`select count(*)::int as waiting from pg_stat_activity where wait_event_type = 'Lock'`
    )

    if (Number(rows[0]?.waiting ?? 0) > 0) return

    await new Promise((resolve) => setTimeout(resolve, 20))
  }

  throw new Error("the settle never blocked on the endpoint row")
}

// Another connection holds the endpoint row, so the settle parks on its failure-count update; the
// delivery row read then is what a poller sees between the delivery settling and the count moving.
async function readDeliveryWhileEndpointLocked(
  deliveryId: string,
  endpointId: string,
  settle: () => Promise<unknown>
) {
  let release = () => {}
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  let markLocked = () => {}
  const locked = new Promise<void>((resolve) => {
    markLocked = resolve
  })

  const holder = database.transaction(async (transaction) => {
    await transaction
      .select({ id: webhookEndpoints.id })
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.id, endpointId))
      .for("update")
    markLocked()
    await released
  })

  await locked

  const settling = settle()

  try {
    await waitUntilBlockedOnALock()

    return await readDelivery(deliveryId)
  } finally {
    release()
    await Promise.allSettled([holder, settling])
  }
}

async function readConsecutiveFailures(endpointId: string) {
  const [row] = await database
    .select({ consecutiveFailures: webhookEndpoints.consecutiveFailures })
    .from(webhookEndpoints)
    .where(eq(webhookEndpoints.id, endpointId))

  return row?.consecutiveFailures
}

describe("webhook delivery", () => {
  test("delivers a payload the receiver can verify with the endpoint's secret", async () => {
    const endpoint = await makeWebhookEndpoint({ url: receiverUrl })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id })

    const decision = await sendWebhookDelivery(delivery.id)

    const [request] = received

    expect(decision).toBe("succeeded")
    expect(request?.headers["webhook-id"]).toBe(delivery.id)
    expect(
      verifyWebhookSignature({
        messageId: String(request?.headers["webhook-id"]),
        timestampSeconds: Number(request?.headers["webhook-timestamp"]),
        body: request?.body ?? "",
        secret: endpoint.secret,
        signatureHeader: String(request?.headers["webhook-signature"]),
        nowSeconds: Math.floor(Date.now() / 1000)
      })
    ).toBe(true)
    expect((await readDelivery(delivery.id))?.status).toBe("succeeded")
  })

  test("retries a failing receiver, stops at the bound, and records every attempt", async () => {
    respond = (response) => {
      response.statusCode = 503
      response.end()
    }

    const endpoint = await makeWebhookEndpoint({ url: receiverUrl })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id })

    for (let attempt = 1; attempt < WEBHOOK_MAX_ATTEMPTS; attempt++) {
      await expect(sendWebhookDelivery(delivery.id)).rejects.toBeInstanceOf(WebhookRetryError)
    }

    const finalDecision = await sendWebhookDelivery(delivery.id)
    const row = await readDelivery(delivery.id)

    expect(finalDecision).toBe("failed")
    expect(received).toHaveLength(WEBHOOK_MAX_ATTEMPTS)
    expect(row?.attemptCount).toBe(WEBHOOK_MAX_ATTEMPTS)
    expect(row?.attempts).toHaveLength(WEBHOOK_MAX_ATTEMPTS)
    expect(row?.lastStatusCode).toBe(503)
  })

  test("never follows a redirect, even to a private address", async () => {
    respond = (response) => {
      response.statusCode = 302
      response.setHeader("location", "http://10.0.0.1/admin")
      response.end()
    }

    const endpoint = await makeWebhookEndpoint({ url: receiverUrl })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id })

    const decision = await sendWebhookDelivery(delivery.id)

    expect(decision).toBe("failed")
    expect(received).toHaveLength(1)
    expect(firstOutcome((await readDelivery(delivery.id))?.attempts)).toBe("redirect")
  })

  test("refuses loopback reached through a hostname the operator did not allowlist", async () => {
    const port = (server.address() as AddressInfo).port
    const endpoint = await makeWebhookEndpoint({ url: `https://localhost:${port}/hook` })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id })

    const decision = await sendWebhookDelivery(delivery.id)

    expect(decision).toBe("failed")
    expect(received).toHaveLength(0)
    expect(firstOutcome((await readDelivery(delivery.id))?.attempts)).toBe("blocked")
  })

  test("refuses a private-range address literal without opening a connection", async () => {
    const endpoint = await makeWebhookEndpoint({ url: "https://10.0.0.5/hook" })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id })

    const decision = await sendWebhookDelivery(delivery.id)

    expect(decision).toBe("failed")
    expect(firstOutcome((await readDelivery(delivery.id))?.attempts)).toBe("blocked")
  })

  test("refuses a public-looking name that resolves to a private address", async () => {
    const endpoint = await makeWebhookEndpoint({ url: "https://hooks.example.test/hook" })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id })

    const decision = await sendWebhookDelivery(delivery.id, {
      resolve: async () => [{ address: "192.168.1.50", family: 4 }]
    })

    expect(decision).toBe("failed")
    expect(firstOutcome((await readDelivery(delivery.id))?.attempts)).toBe("blocked")
  })

  test("refuses a name whose records mix a public address with a private one", async () => {
    const endpoint = await makeWebhookEndpoint({ url: "https://hooks.example.test/hook" })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id })

    await sendWebhookDelivery(delivery.id, {
      resolve: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.1", family: 4 }
      ]
    })

    expect(firstOutcome((await readDelivery(delivery.id))?.attempts)).toBe("blocked")
  })

  test("switches an endpoint off and audits it once its failure streak reaches the threshold", async () => {
    const endpoint = await makeWebhookEndpoint({
      url: "https://10.0.0.5/hook",
      consecutiveFailures: WEBHOOK_DISABLE_AFTER_FAILURES - 1
    })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id })

    await sendWebhookDelivery(delivery.id)

    const [row] = await database
      .select()
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.id, endpoint.id))
    const audits = await database
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.event, "webhook.endpoint.auto_disabled"))

    expect(row?.active).toBe(false)
    expect(row?.disabledReason).toBe("consecutive_failures")
    expect(audits).toEqual([
      expect.objectContaining({
        actorType: "system",
        actorId: "webhook.delivery.send",
        targetEntityType: "webhook_endpoint",
        targetEntityId: endpoint.id
      })
    ])
  })

  test("a failed delivery never reads failed before its endpoint's streak counts it", async () => {
    const endpoint = await makeWebhookEndpoint({ url: "https://10.0.0.5/hook" })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id })

    const seen = await readDeliveryWhileEndpointLocked(delivery.id, endpoint.id, () =>
      sendWebhookDelivery(delivery.id)
    )

    expect(seen?.status).toBe("pending")
    expect((await readDelivery(delivery.id))?.status).toBe("failed")
    expect(await readConsecutiveFailures(endpoint.id)).toBe(1)
  })

  test("sends nothing for a delivery that already finished when its job is re-delivered", async () => {
    const endpoint = await makeWebhookEndpoint({ url: receiverUrl })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id, status: "succeeded" })

    const decision = await sendWebhookDelivery(delivery.id)

    expect(decision).toBeNull()
    expect(received).toHaveLength(0)
  })

  test("records a failure without a request when the endpoint was disabled after queueing", async () => {
    const endpoint = await makeWebhookEndpoint({
      url: receiverUrl,
      active: false,
      disabledReason: "manual"
    })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id })

    const decision = await sendWebhookDelivery(delivery.id)

    expect(decision).toBe("failed")
    expect(received).toHaveLength(0)
    expect(firstOutcome((await readDelivery(delivery.id))?.attempts)).toBe("endpoint_inactive")
  })
})

describe("deliveries that outlive their job", () => {
  test("an exhausted job settles its still-pending delivery failed and extends the streak", async () => {
    const endpoint = await makeWebhookEndpoint({ url: receiverUrl })
    const delivery = await makeWebhookDelivery({
      endpointId: endpoint.id,
      attemptCount: 2,
      lastStatusCode: 502
    })

    const settled = await settleExhaustedWebhookDelivery(delivery.id)

    const row = await readDelivery(delivery.id)
    const [endpointRow] = await database
      .select({ consecutiveFailures: webhookEndpoints.consecutiveFailures })
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.id, endpoint.id))

    expect(settled).toBe(true)
    expect(row?.status).toBe("failed")
    expect(row?.lastStatusCode).toBe(502)
    expect(row?.completedAt).not.toBeNull()
    expect(endpointRow?.consecutiveFailures).toBe(1)
  })

  test("an exhausted delivery never reads failed before its endpoint's streak counts it", async () => {
    const endpoint = await makeWebhookEndpoint({ url: receiverUrl })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id, attemptCount: 2 })

    const seen = await readDeliveryWhileEndpointLocked(delivery.id, endpoint.id, () =>
      settleExhaustedWebhookDelivery(delivery.id)
    )

    expect(seen?.status).toBe("pending")
    expect((await readDelivery(delivery.id))?.status).toBe("failed")
    expect(await readConsecutiveFailures(endpoint.id)).toBe(1)
  })

  test("an exhausted job leaves a delivery that already finished as it was", async () => {
    const endpoint = await makeWebhookEndpoint({ url: receiverUrl })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id, status: "succeeded" })

    const settled = await settleExhaustedWebhookDelivery(delivery.id)

    expect(settled).toBe(false)
    expect((await readDelivery(delivery.id))?.status).toBe("succeeded")
  })

  test("a completed delivery fails every day-old pending one without counting it against its endpoint", async () => {
    const now = new Date()
    const strandedEndpoint = await makeWebhookEndpoint({ url: receiverUrl })
    const stranded = await makeWebhookDelivery({
      endpointId: strandedEndpoint.id,
      createdAt: new Date(now.getTime() - 25 * 60 * 60 * 1000)
    })
    const recent = await makeWebhookDelivery({
      endpointId: strandedEndpoint.id,
      createdAt: new Date(now.getTime() - 60 * 60 * 1000)
    })
    const endpoint = await makeWebhookEndpoint({ url: receiverUrl })
    const delivery = await makeWebhookDelivery({ endpointId: endpoint.id })

    await sendWebhookDelivery(delivery.id)

    const [strandedEndpointRow] = await database
      .select({ consecutiveFailures: webhookEndpoints.consecutiveFailures })
      .from(webhookEndpoints)
      .where(eq(webhookEndpoints.id, strandedEndpoint.id))

    expect((await readDelivery(stranded.id))?.status).toBe("failed")
    expect((await readDelivery(recent.id))?.status).toBe("pending")
    expect(strandedEndpointRow?.consecutiveFailures).toBe(0)
  })
})
