import { describe, expect, test } from "vitest"

import { makeOrganization, makeSettings } from "@/tests/factories"

describe("instance singletons", () => {
  test("refuses a second organization", async () => {
    await makeOrganization()

    await expect(makeOrganization()).rejects.toThrow()
  })

  test("refuses a second settings row", async () => {
    await makeSettings()

    await expect(makeSettings()).rejects.toThrow()
  })
})
