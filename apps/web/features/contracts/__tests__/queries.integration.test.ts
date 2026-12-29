import { beforeEach, describe, expect, test } from "vitest"

import { makeClient, makeContract, makeProject, makeSettings } from "@/tests/factories"

import { getContractsPageData } from "../queries"

async function makeContractListFixture() {
  const target = await makeClient({ name: "Birch" })
  const other = await makeClient({ name: "Alder" })
  const targetProject = await makeProject({ clientId: target.id, name: "Website" })
  const archivedProject = await makeProject({
    clientId: target.id,
    name: "Rebrand",
    deletedAt: new Date("2026-07-01T00:00:00.000Z")
  })
  const otherProject = await makeProject({ clientId: other.id, name: "Audit" })

  await makeContract({ projectId: targetProject.id, number: "CTR-PROJECT", title: "Build" })
  await makeContract({ projectId: archivedProject.id, number: "CTR-ARCHIVED", title: "Design" })
  await makeContract({ clientId: target.id, number: "CTR-DIRECT", title: "Retainer" })
  await makeContract({ projectId: otherProject.id, number: "CTR-OTHER", title: "Review" })

  return { target, other }
}

describe("getContractsPageData", () => {
  beforeEach(async () => {
    await makeSettings()
  })

  test("links each contract to its client with or without a project", async () => {
    const { target, other } = await makeContractListFixture()

    const data = await getContractsPageData({})

    const parents = Object.fromEntries(
      data.contracts.map(({ number, parentLabel, clientId }) => [number, { parentLabel, clientId }])
    )

    expect(parents).toEqual({
      "CTR-PROJECT": { parentLabel: "Website", clientId: target.id },
      "CTR-ARCHIVED": { parentLabel: "Rebrand", clientId: target.id },
      "CTR-DIRECT": { parentLabel: "Birch", clientId: target.id },
      "CTR-OTHER": { parentLabel: "Audit", clientId: other.id }
    })
  })

  test("narrows to the requested client with or without a project", async () => {
    const { target } = await makeContractListFixture()

    const data = await getContractsPageData({ client: target.id })

    expect(data.contracts.map((contract) => contract.number).toSorted()).toEqual([
      "CTR-ARCHIVED",
      "CTR-DIRECT",
      "CTR-PROJECT"
    ])
    expect(data.rowCount).toBe(3)
  })

  test("finds a contract by the name of its client or of its project", async () => {
    await makeContractListFixture()

    const byClient = await getContractsPageData({ search: "birch" })
    const byProject = await getContractsPageData({ search: "website" })

    expect(byClient.contracts.map((contract) => contract.number).toSorted()).toEqual([
      "CTR-ARCHIVED",
      "CTR-DIRECT",
      "CTR-PROJECT"
    ])
    expect(byClient.rowCount).toBe(3)
    expect(byProject.contracts.map((contract) => contract.number)).toEqual(["CTR-PROJECT"])
    expect(byProject.rowCount).toBe(1)
  })

  test("offers each client of a listed contract once, by name, as a filter option", async () => {
    const { target, other } = await makeContractListFixture()

    const data = await getContractsPageData({})

    expect(data.filterOptions.clients).toEqual([
      { id: other.id, name: "Alder" },
      { id: target.id, name: "Birch" }
    ])
  })
})
