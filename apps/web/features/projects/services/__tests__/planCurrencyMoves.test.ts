import { describe, expect, test, vi } from "vitest"

import { planCurrencyMoves, planTaskRates, type MovableProject } from "../planCurrencyMoves"

vi.mock("@remit/core", async (importOriginal) => {
  const { withIsoRescale } = await import("@/tests/support/isoRescale")

  return withIsoRescale(await importOriginal<typeof import("@remit/core")>())
})

const DELETED_AT = new Date("2026-08-05T09:00:00.000Z")

function makeProject(overrides?: Partial<MovableProject>): MovableProject {
  return {
    id: "project",
    name: "Website",
    currency: "EUR",
    budgetCents: null,
    hourlyRateCents: null,
    deletedAt: null,
    hasTime: false,
    tasks: [],
    ...overrides
  }
}

function makeTask(overrides?: Partial<MovableProject["tasks"][number]>) {
  return { id: "task", title: "Layout", hourlyRateCents: null, deletedAt: null, ...overrides }
}

describe("planCurrencyMoves", () => {
  test("keeps the number of every amount that was typed", () => {
    const project = makeProject({
      budgetCents: 150_000,
      hourlyRateCents: 5000,
      tasks: [
        makeTask({ id: "rated", hourlyRateCents: 4500 }),
        makeTask({ id: "trashed", hourlyRateCents: 3000, deletedAt: DELETED_AT }),
        makeTask({ id: "free", hourlyRateCents: 0 }),
        makeTask({ id: "unrated" })
      ]
    })

    expect(planCurrencyMoves([project], "JPY")).toEqual({
      outcome: "convertible",
      moves: [
        {
          id: "project",
          budgetCents: 1500,
          hourlyRateCents: 50,
          changedFields: ["currency", "budgetCents", "hourlyRateCents"],
          taskRates: [
            { id: "rated", hourlyRateCents: 45 },
            { id: "trashed", hourlyRateCents: 30 }
          ]
        }
      ]
    })
  })

  test("changes only the currency when both have the same decimals", () => {
    const project = makeProject({
      budgetCents: 150_050,
      hourlyRateCents: null,
      tasks: [makeTask({ hourlyRateCents: 4550 })]
    })

    expect(planCurrencyMoves([project], "USD")).toEqual({
      outcome: "convertible",
      moves: [
        {
          id: "project",
          budgetCents: 150_050,
          hourlyRateCents: null,
          changedFields: ["currency"],
          taskRates: []
        }
      ]
    })
  })

  test("reads each project in its own currency", () => {
    const plan = planCurrencyMoves(
      [
        makeProject({ id: "euros", currency: "EUR", budgetCents: 50_000 }),
        makeProject({ id: "dinars", currency: "KWD", budgetCents: 50_000 })
      ],
      "JPY"
    )

    expect(plan).toMatchObject({
      moves: [
        { id: "euros", budgetCents: 500 },
        { id: "dinars", budgetCents: 50 }
      ]
    })
  })

  // 49.50 has no form in JPY, so each of these would refuse the change if it moved.
  test.each([
    ["has logged time", { hasTime: true }],
    ["is in the new currency already", { currency: "JPY" }]
  ])("leaves a project that %s as it is", (_, overrides) => {
    const project = makeProject({
      budgetCents: 4950,
      tasks: [makeTask({ hourlyRateCents: 4950 })],
      ...overrides
    })

    expect(planCurrencyMoves([project], "JPY")).toEqual({ outcome: "convertible", moves: [] })
  })

  test.each([
    {
      name: "a budget",
      overrides: { budgetCents: 4950 },
      amount: { kind: "budget", restore: null }
    },
    {
      name: "a rate",
      overrides: { hourlyRateCents: 4950 },
      amount: { kind: "projectRate", restore: null }
    },
    {
      name: "the budget of a project in the trash",
      overrides: { budgetCents: 4950, deletedAt: DELETED_AT },
      amount: { kind: "budget", restore: "project" }
    },
    {
      name: "the rate of a task",
      overrides: { tasks: [makeTask({ hourlyRateCents: 4950 })] },
      amount: { kind: "taskRate", task: "Layout", restore: null }
    },
    {
      name: "the rate of a task in the trash",
      overrides: { tasks: [makeTask({ hourlyRateCents: 4950, deletedAt: DELETED_AT })] },
      amount: { kind: "taskRate", task: "Layout", restore: "task" }
    },
    {
      name: "the rate of a task whose project is in the trash too",
      overrides: {
        deletedAt: DELETED_AT,
        tasks: [makeTask({ hourlyRateCents: 4950, deletedAt: DELETED_AT })]
      },
      amount: { kind: "taskRate", task: "Layout", restore: "project" }
    }
  ])("refuses every move and names $name of 49.50 in JPY", ({ overrides, amount }) => {
    const plan = planCurrencyMoves(
      [makeProject({ id: "convertible", budgetCents: 5000 }), makeProject(overrides)],
      "JPY"
    )

    expect(plan).toEqual({ outcome: "inconvertible", amount: { project: "Website", ...amount } })
  })

  test("refuses an amount that is too large in the new currency", () => {
    const project = makeProject({ budgetCents: 9_007_199_254_740_991 })

    expect(planCurrencyMoves([project], "KWD")).toEqual({
      outcome: "inconvertible",
      amount: { kind: "budget", project: "Website", restore: null }
    })
  })
})

test("rescales the rates of the tasks of one project from its currency", () => {
  const project = makeProject({ currency: "JPY" })

  expect(planTaskRates(project, [makeTask({ hourlyRateCents: 50 })], "EUR")).toEqual({
    outcome: "convertible",
    taskRates: [{ id: "task", hourlyRateCents: 5000 }]
  })
})
