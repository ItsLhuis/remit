import { useMemo } from "react"

import { cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"

import { NuqsTestingAdapter } from "nuqs/adapters/testing"

import { afterEach, describe, expect, test, vi } from "vitest"

import { useDataTable, type ColumnDef } from "@/hooks"

import { DataTableRangeFilter } from "../DataTableRangeFilter"

vi.mock("@/lib/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key })
}))

type Row = { id: string; total: number }

const NO_ROWS: Row[] = []

const Harness = () => {
  const columns = useMemo<ColumnDef<Row>[]>(
    () => [{ id: "total", accessorFn: (row) => row.total, enableColumnFilter: true }],
    []
  )

  const { table } = useDataTable({ data: NO_ROWS, columns, getRowId: (row) => row.id })

  const column = table.getColumn("total")

  return column ? <DataTableRangeFilter column={column} title="Total" /> : null
}

function renderFilter(searchParams = "") {
  const onUrlUpdate = vi.fn()

  render(
    <NuqsTestingAdapter searchParams={searchParams} onUrlUpdate={onUrlUpdate} hasMemory>
      <Harness />
    </NuqsTestingAdapter>
  )

  return {
    readTotal: () => onUrlUpdate.mock.lastCall?.[0].searchParams.get("total") ?? null
  }
}

afterEach(cleanup)

// Not a plain wrapper around two inputs: what it writes to the URL is what the query of the page
// reads as an amount, and only the row it is compared with has a currency.
describe("DataTableRangeFilter", () => {
  test("puts the bounds in the URL as they were typed", async () => {
    const { readTotal } = renderFilter()

    await userEvent.click(screen.getByRole("button", { name: /Total/ }))
    await userEvent.type(screen.getByLabelText("common.table.min"), "99.5")
    await userEvent.type(screen.getByLabelText("common.table.max"), "600")

    await waitFor(() => expect(readTotal()).toBe("99.5,600"))
  })

  test("keeps the place of the minimum when only a maximum is typed", async () => {
    const { readTotal } = renderFilter()

    await userEvent.click(screen.getByRole("button", { name: /Total/ }))
    await userEvent.type(screen.getByLabelText("common.table.max"), "600")

    await waitFor(() => expect(readTotal()).toBe(",600"))
  })

  test("shows the bounds of the URL as they are", async () => {
    renderFilter("?total=99.5,600")

    await userEvent.click(screen.getByRole("button", { name: /99\.5 – 600/ }))

    expect(screen.getByLabelText("common.table.min")).toHaveValue(99.5)
    expect(screen.getByLabelText("common.table.max")).toHaveValue(600)
  })
})
