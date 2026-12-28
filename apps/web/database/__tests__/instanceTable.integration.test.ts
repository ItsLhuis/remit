import { describe, expect, test } from "vitest"

import { instance } from "@/database/schema"

import { database } from "@/tests/integration/database"

describe("instance", () => {
  test("stores the single instance claim", async () => {
    await database.insert(instance).values({ singleton: true })

    expect(await database.select().from(instance)).toHaveLength(1)
  })

  test("refuses a second instance claim", async () => {
    await database.insert(instance).values({ singleton: true })

    await expect(database.insert(instance).values({ singleton: true })).rejects.toThrow()
  })
})
