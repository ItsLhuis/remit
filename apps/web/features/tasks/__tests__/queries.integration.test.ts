import { expect, test } from "vitest"

import { makeClient, makeProject, makeSettings, makeTask } from "@/tests/factories"

import { getTaskBoardData } from "../queries"

test("shows the rate of a task in the currency of its project, not in that of its client", async () => {
  await makeSettings({ defaultCurrency: "EUR" })
  const client = await makeClient({ currency: "USD" })
  const project = await makeProject({ clientId: client.id, currency: "GBP" })

  await makeTask({ projectId: project.id, hourlyRateCents: 8000 })

  const board = await getTaskBoardData({ projectId: project.id })

  expect(board?.currency).toBe("GBP")
  expect(board?.tasks).toMatchObject([{ hourlyRateCents: 8000, currency: "GBP" }])
})
