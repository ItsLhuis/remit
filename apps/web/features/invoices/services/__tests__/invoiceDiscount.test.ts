import { describe, expect, test } from "vitest"

import {
  toInvoiceColumnDiscount,
  toInvoiceDiscount,
  toInvoiceDiscountColumns
} from "../invoiceDiscount"

describe("toInvoiceDiscount", () => {
  test("reads a percentage discount from the form", () => {
    const discount = toInvoiceDiscount(
      {
        discountKind: "percentage",
        discountPercentage: "12.5",
        discountAmount: null
      },
      "EUR"
    )

    expect(discount).toEqual({ type: "percentage", percentage: "12.5" })
  })

  test("reads a fixed discount from the form in cents", () => {
    const discount = toInvoiceDiscount(
      {
        discountKind: "fixed",
        discountPercentage: null,
        discountAmount: "25.00"
      },
      "EUR"
    )

    expect(discount).toEqual({ type: "fixed", amountCents: 2500 })
  })

  test("throws for an amount the currency cannot store instead of reading no discount", () => {
    const values = { discountKind: "fixed" as const, discountPercentage: null }

    expect(() => toInvoiceDiscount({ ...values, discountAmount: "500.5" }, "JPY")).toThrow(/JPY/)
    expect(() => toInvoiceDiscountColumns({ ...values, discountAmount: "" }, "EUR")).toThrow(/EUR/)
  })

  test("reads no discount when the kind is none, whatever the fields still hold", () => {
    const discount = toInvoiceDiscount(
      {
        discountKind: "none",
        discountPercentage: "10",
        discountAmount: "5.00"
      },
      "EUR"
    )

    expect(discount).toBeNull()
  })

  test("reads no discount when the chosen kind has no value", () => {
    const percentage = toInvoiceDiscount(
      {
        discountKind: "percentage",
        discountPercentage: null,
        discountAmount: "5.00"
      },
      "EUR"
    )
    const fixed = toInvoiceDiscount(
      {
        discountKind: "fixed",
        discountPercentage: "10",
        discountAmount: null
      },
      "EUR"
    )

    expect(percentage).toBeNull()
    expect(fixed).toBeNull()
  })
})

describe("toInvoiceDiscountColumns", () => {
  test("stores a percentage with no amount", () => {
    const columns = toInvoiceDiscountColumns(
      {
        discountKind: "percentage",
        discountPercentage: "7.5",
        discountAmount: "9.00"
      },
      "EUR"
    )

    expect(columns).toEqual({
      discountType: "percentage",
      discountPercentage: "7.5",
      discountAmountCents: null
    })
  })

  test("stores a fixed amount with no percentage", () => {
    const columns = toInvoiceDiscountColumns(
      {
        discountKind: "fixed",
        discountPercentage: "20",
        discountAmount: "15.00"
      },
      "EUR"
    )

    expect(columns).toEqual({
      discountType: "fixed",
      discountPercentage: null,
      discountAmountCents: 1500
    })
  })

  test("stores all three columns empty when there is no discount", () => {
    const columns = toInvoiceDiscountColumns(
      {
        discountKind: "fixed",
        discountPercentage: null,
        discountAmount: null
      },
      "EUR"
    )

    expect(columns).toEqual({
      discountType: null,
      discountPercentage: null,
      discountAmountCents: null
    })
  })
})

describe("toInvoiceColumnDiscount", () => {
  test("reads a stored percentage as the text of its column", () => {
    const discount = toInvoiceColumnDiscount({
      discountType: "percentage",
      discountPercentage: "12.50",
      discountAmountCents: null
    })

    expect(discount).toEqual({ type: "percentage", percentage: "12.50" })
  })

  test("reads a stored fixed amount back in cents", () => {
    const discount = toInvoiceColumnDiscount({
      discountType: "fixed",
      discountPercentage: null,
      discountAmountCents: 4200
    })

    expect(discount).toEqual({ type: "fixed", amountCents: 4200 })
  })

  test("reads no discount from a row whose type has no matching value", () => {
    const percentage = toInvoiceColumnDiscount({
      discountType: "percentage",
      discountPercentage: null,
      discountAmountCents: 4200
    })
    const fixed = toInvoiceColumnDiscount({
      discountType: "fixed",
      discountPercentage: "10",
      discountAmountCents: null
    })
    const none = toInvoiceColumnDiscount({
      discountType: null,
      discountPercentage: null,
      discountAmountCents: null
    })

    expect(percentage).toBeNull()
    expect(fixed).toBeNull()
    expect(none).toBeNull()
  })

  test("round-trips a submitted discount through its stored columns", () => {
    const submitted = {
      discountKind: "percentage" as const,
      discountPercentage: "15",
      discountAmount: null
    }

    const stored = toInvoiceColumnDiscount(toInvoiceDiscountColumns(submitted, "EUR"))

    expect(stored).toEqual(toInvoiceDiscount(submitted, "EUR"))
  })
})
