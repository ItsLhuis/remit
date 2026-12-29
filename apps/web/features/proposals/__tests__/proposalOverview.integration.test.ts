import { describe, expect, test } from "vitest"

import { makeClient, makeProject, makeProposal, makeSettings } from "@/tests/factories"
import { toStoredAmount } from "@/tests/support/storedAmount"

async function makeOverviewFixture() {
  await makeSettings()

  const liveClient = await makeClient({ name: "Live client" })
  const deletedClient = await makeClient({
    name: "Deleted client",
    deletedAt: new Date("2026-06-01T10:00:00.000Z")
  })

  const liveProject = await makeProject({ clientId: liveClient.id, name: "Live project" })
  const deletedProject = await makeProject({
    clientId: liveClient.id,
    name: "Deleted project",
    deletedAt: new Date("2026-06-02T10:00:00.000Z")
  })
  const orphanedProject = await makeProject({
    clientId: deletedClient.id,
    name: "Orphaned project"
  })

  await makeProposal({ projectId: liveProject.id, number: "PROP-LIVE", status: "sent" })
  await makeProposal({
    projectId: liveProject.id,
    number: "PROP-DELETED",
    deletedAt: new Date("2026-06-03T10:00:00.000Z")
  })
  await makeProposal({ projectId: deletedProject.id, number: "PROP-DEAD-PROJECT" })
  await makeProposal({ projectId: orphanedProject.id, number: "PROP-DEAD-CLIENT" })
  await makeProposal({ projectId: null, clientId: liveClient.id, number: "PROP-CLIENT-LEVEL" })

  return { liveClient, deletedClient, liveProject }
}

describe("getProposalOverviewPageData", () => {
  // Only the proposal's own soft delete hides it. A soft-deleted project or client does not,
  // because a proposal outlives both parents and `/proposals/[proposalId]` resolves
  // it on its own id — the same rule the contract list already follows.
  test("lists every live proposal regardless of what happened to its parents", async () => {
    await makeOverviewFixture()

    const { getProposalOverviewPageData } = await import("../overviewQueries")

    const data = await getProposalOverviewPageData({})

    expect(data.proposals.map((proposal) => proposal.number).toSorted()).toEqual([
      "PROP-CLIENT-LEVEL",
      "PROP-DEAD-CLIENT",
      "PROP-DEAD-PROJECT",
      "PROP-LIVE"
    ])
    expect(data.rowCount).toBe(4)
  })

  test("lists a proposal that hangs off a client with no project at all", async () => {
    const { liveClient } = await makeOverviewFixture()

    const { getProposalOverviewPageData } = await import("../overviewQueries")

    const data = await getProposalOverviewPageData({})
    const clientLevel = data.proposals.find((proposal) => proposal.number === "PROP-CLIENT-LEVEL")

    expect(clientLevel).toMatchObject({
      projectId: null,
      projectName: null,
      clientId: liveClient.id,
      clientName: liveClient.name
    })
  })

  test("summarizes exactly the population the table pages through", async () => {
    await makeOverviewFixture()

    const { getProposalOverviewPageData } = await import("../overviewQueries")

    const data = await getProposalOverviewPageData({})

    expect(data.summary.total).toBe(4)
    expect(data.summary.awaiting).toBe(1)
    expect(data.summary.draft).toBe(3)
  })

  test("offers each client of a listed proposal once, by name, as a filter option", async () => {
    const { liveClient, deletedClient } = await makeOverviewFixture()

    const { getProposalOverviewPageData } = await import("../overviewQueries")

    const data = await getProposalOverviewPageData({})

    expect(data.filterOptions.clients).toEqual([
      { id: deletedClient.id, name: deletedClient.name },
      { id: liveClient.id, name: liveClient.name }
    ])
  })

  test("carries the project and client of each row so the list reads out of project scope", async () => {
    const { liveClient, liveProject } = await makeOverviewFixture()

    const { getProposalOverviewPageData } = await import("../overviewQueries")

    const data = await getProposalOverviewPageData({})
    const proposal = data.proposals.find((row) => row.number === "PROP-LIVE")

    expect(proposal).toMatchObject({
      projectId: liveProject.id,
      projectName: liveProject.name,
      clientId: liveClient.id,
      clientName: liveClient.name
    })
  })

  test("orders by the soonest validity window and sorts rows without one last", async () => {
    await makeSettings()

    const project = await makeProject()

    await makeProposal({ projectId: project.id, number: "PROP-NONE", validUntil: null })
    await makeProposal({
      projectId: project.id,
      number: "PROP-LATE",
      validUntil: new Date("2026-09-01T00:00:00.000Z")
    })
    await makeProposal({
      projectId: project.id,
      number: "PROP-SOON",
      validUntil: new Date("2026-08-01T00:00:00.000Z")
    })

    const { getProposalOverviewPageData } = await import("../overviewQueries")

    const data = await getProposalOverviewPageData({})

    expect(data.proposals.map((proposal) => proposal.number)).toEqual([
      "PROP-SOON",
      "PROP-LATE",
      "PROP-NONE"
    ])
  })

  test("narrows to the requested statuses and clients from the search params", async () => {
    await makeSettings()

    const targetClient = await makeClient({ name: "Target" })
    const otherClient = await makeClient({ name: "Other" })
    const targetProject = await makeProject({ clientId: targetClient.id })
    const otherProject = await makeProject({ clientId: otherClient.id })

    await makeProposal({ projectId: targetProject.id, number: "PROP-WANTED", status: "sent" })
    await makeProposal({ projectId: targetProject.id, number: "PROP-DRAFT", status: "draft" })
    await makeProposal({ projectId: otherProject.id, number: "PROP-OTHER", status: "sent" })

    const { getProposalOverviewPageData } = await import("../overviewQueries")

    const data = await getProposalOverviewPageData({
      status: "sent",
      client: targetClient.id
    })

    expect(data.proposals.map((proposal) => proposal.number)).toEqual(["PROP-WANTED"])
    expect(data.rowCount).toBe(1)
  })

  test("narrows to the requested client with or without a project", async () => {
    const { liveClient } = await makeOverviewFixture()

    const { getProposalOverviewPageData } = await import("../overviewQueries")

    const data = await getProposalOverviewPageData({ client: liveClient.id })

    expect(data.proposals.map((proposal) => proposal.number).toSorted()).toEqual([
      "PROP-CLIENT-LEVEL",
      "PROP-DEAD-PROJECT",
      "PROP-LIVE"
    ])
    expect(data.rowCount).toBe(3)
  })

  test("sorts by the client's name with or without a project", async () => {
    await makeSettings()

    const firstClient = await makeClient({ name: "Alder" })
    const secondClient = await makeClient({ name: "Birch" })
    const thirdClient = await makeClient({ name: "Cedar" })
    const firstProject = await makeProject({ clientId: firstClient.id, name: "Zenith" })
    const thirdProject = await makeProject({ clientId: thirdClient.id, name: "Apex" })

    await makeProposal({ projectId: thirdProject.id, number: "PROP-CEDAR" })
    await makeProposal({ projectId: firstProject.id, number: "PROP-ALDER" })
    await makeProposal({ clientId: secondClient.id, number: "PROP-BIRCH" })

    const { getProposalOverviewPageData } = await import("../overviewQueries")

    const ascending = await getProposalOverviewPageData({ sort: '[{"id":"client","desc":false}]' })
    const descending = await getProposalOverviewPageData({ sort: '[{"id":"client","desc":true}]' })

    expect(ascending.proposals.map((proposal) => proposal.number)).toEqual([
      "PROP-ALDER",
      "PROP-BIRCH",
      "PROP-CEDAR"
    ])
    expect(descending.proposals.map((proposal) => proposal.number)).toEqual([
      "PROP-CEDAR",
      "PROP-BIRCH",
      "PROP-ALDER"
    ])
  })

  test("matches the search term against the number, the project, and the client", async () => {
    await makeSettings()

    const client = await makeClient({ name: "Northwind" })
    const project = await makeProject({ clientId: client.id, name: "Rebrand" })

    await makeProposal({ projectId: project.id, number: "PROP-AAA" })

    const { getProposalOverviewPageData } = await import("../overviewQueries")

    const byClient = await getProposalOverviewPageData({ search: "northwind" })
    const byProject = await getProposalOverviewPageData({ search: "rebrand" })
    const byNumber = await getProposalOverviewPageData({ search: "AAA" })
    const byNothing = await getProposalOverviewPageData({ search: "zzz" })

    expect(byClient.rowCount).toBe(1)
    expect(byProject.rowCount).toBe(1)
    expect(byNumber.rowCount).toBe(1)
    expect(byNothing.rowCount).toBe(0)
  })
})

test("filters and sorts totals in several currencies by the number a person reads", async () => {
  await makeSettings()

  const project = await makeProject()

  for (const [typed, currency] of [
    ["500", "JPY"],
    ["400.00", "EUR"],
    ["5.00", "EUR"],
    ["1.250", "KWD"]
  ] as const) {
    await makeProposal({
      projectId: project.id,
      number: `${typed} ${currency}`,
      currency,
      totalCents: toStoredAmount(typed, currency)
    })
  }

  const { getProposalOverviewPageData } = await import("../overviewQueries")

  const filtered = await getProposalOverviewPageData({ total: "100,600" })
  const sorted = await getProposalOverviewPageData({ sort: '[{"id":"total","desc":true}]' })

  expect(filtered.rowCount).toBe(2)
  expect(filtered.proposals.map((proposal) => proposal.number).toSorted()).toEqual([
    "400.00 EUR",
    "500 JPY"
  ])
  expect(sorted.proposals.map((proposal) => proposal.number)).toEqual([
    "500 JPY",
    "400.00 EUR",
    "5.00 EUR",
    "1.250 KWD"
  ])
})
