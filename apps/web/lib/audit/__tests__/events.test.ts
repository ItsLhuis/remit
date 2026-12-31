import { describe, expectTypeOf, test } from "vitest"

import { type AuditEventCatalog } from "../events"
import { type AuditMetadataObject } from "../metadata"

type Amount = { totalCents: number }

type AmountWithCurrency = Amount & { currency: string }

type InOneMember<TMetadata> = { lineItemCount: number } | TMetadata

type Nested<TMetadata> = { policy: TMetadata }

type InArray<TMetadata> = { payments: readonly TMetadata[] }

type Shared = { projectId: string | null }

type SharedOrExtended<TAdded> = Shared | (Shared & TAdded)

// The directives are the assertions: `pnpm typecheck` fails on one that has no error to expect.
// Because a directive accepts any error, each refused catalog follows an accepted one that differs
// from it in the currency alone.
describe("the currency of an amount in the audit event catalog", () => {
  test("is required beside the amount", () => {
    expectTypeOf<AuditEventCatalog<{ event: AmountWithCurrency }>>().toBeObject()
    // @ts-expect-error the amount has no currency
    expectTypeOf<AuditEventCatalog<{ event: Amount }>>().toBeObject()
  })

  test("is required when only one member of a union holds an amount", () => {
    expectTypeOf<AuditEventCatalog<{ event: InOneMember<AmountWithCurrency> }>>().toBeObject()
    // @ts-expect-error the member that holds the amount has no currency
    expectTypeOf<AuditEventCatalog<{ event: InOneMember<Amount> }>>().toBeObject()
  })

  // The member with the amount is assignable to the shorter one, so a check of the union as a whole
  // would accept it as that one.
  test("is required when a member of a union only adds the amount to another member", () => {
    type Accepted = SharedOrExtended<AmountWithCurrency>
    type Refused = SharedOrExtended<Amount>

    expectTypeOf<AuditEventCatalog<{ event: Accepted }>>().toBeObject()
    // @ts-expect-error the longer member has no currency
    expectTypeOf<AuditEventCatalog<{ event: Refused }>>().toBeObject()

    expectTypeOf<AuditEventCatalog<{ event: Nested<Accepted> }>>().toBeObject()
    // @ts-expect-error the longer member of the nested union has no currency
    expectTypeOf<AuditEventCatalog<{ event: Nested<Refused> }>>().toBeObject()

    expectTypeOf<AuditEventCatalog<{ event: InArray<Accepted> }>>().toBeObject()
    // @ts-expect-error the longer member of the items has no currency
    expectTypeOf<AuditEventCatalog<{ event: InArray<Refused> }>>().toBeObject()
  })

  test("is required in the nested object that holds the amount", () => {
    expectTypeOf<AuditEventCatalog<{ event: Nested<AmountWithCurrency> }>>().toBeObject()
    // @ts-expect-error the nested object has no currency
    expectTypeOf<AuditEventCatalog<{ event: Nested<Amount> }>>().toBeObject()
    // @ts-expect-error the currency is beside the nested object, not beside its amount
    expectTypeOf<AuditEventCatalog<{ event: Nested<Amount> & { currency: string } }>>().toBeObject()
  })

  test("is required in the items of an array", () => {
    expectTypeOf<AuditEventCatalog<{ event: InArray<AmountWithCurrency> }>>().toBeObject()
    // @ts-expect-error the items have no currency
    expectTypeOf<AuditEventCatalog<{ event: InArray<Amount> }>>().toBeObject()
  })

  test("cannot be null or left out", () => {
    type NullableCurrency = Amount & { currency: string | null }
    type OptionalCurrency = Amount & { currency?: string }

    // @ts-expect-error the currency may be null
    expectTypeOf<AuditEventCatalog<{ event: NullableCurrency }>>().toBeObject()

    // The catalog takes an optional key, so the refusal below is about the amount.
    expectTypeOf<AuditEventCatalog<{ event: { currency?: string } }>>().toBeObject()
    // @ts-expect-error the currency may be missing
    expectTypeOf<AuditEventCatalog<{ event: OptionalCurrency }>>().toBeObject()
  })

  test("is required when the amount may be null", () => {
    type NullableAmount = { totalCents: number | null }

    expectTypeOf<AuditEventCatalog<{ event: NullableAmount & { currency: string } }>>().toBeObject()
    // @ts-expect-error the nullable amount has no currency
    expectTypeOf<AuditEventCatalog<{ event: NullableAmount }>>().toBeObject()
  })

  test("is required whatever the case of the key", () => {
    type LowerCase = { amount: number }
    type CamelCase = { stripeAmount: number }

    expectTypeOf<AuditEventCatalog<{ event: LowerCase & { currency: string } }>>().toBeObject()
    // @ts-expect-error `amount` has no currency
    expectTypeOf<AuditEventCatalog<{ event: LowerCase }>>().toBeObject()

    expectTypeOf<AuditEventCatalog<{ event: CamelCase & { currency: string } }>>().toBeObject()
    // @ts-expect-error `stripeAmount` has no currency
    expectTypeOf<AuditEventCatalog<{ event: CamelCase }>>().toBeObject()
  })

  test("is not asked of an event with no amount or of a record open to any key", () => {
    expectTypeOf<AuditEventCatalog<{ event: null }>>().toBeObject()
    expectTypeOf<AuditEventCatalog<{ event: { lineItemCount: number } }>>().toBeObject()
    expectTypeOf<AuditEventCatalog<{ event: Record<string, number> }>>().toBeObject()
    expectTypeOf<AuditEventCatalog<{ event: Nested<AuditMetadataObject> }>>().toBeObject()
  })
})
