import { z } from "zod"

import {
  hasCurrencyDigits,
  isAmountText,
  isPercentage,
  isQuantity,
  isUnitPrice,
  PERCENTAGE_DECIMALS,
  QUANTITY_DECIMALS,
  QUANTITY_WHOLE_DIGITS,
  toPlainDecimal,
  UNIT_PRICE_DECIMALS,
  UNIT_PRICE_WHOLE_DIGITS
} from "@remit/core"

import i18n from "@/lib/i18n/i18n"

import {
  readArrayParam,
  readDateAt,
  readIntParam,
  readNumberAt,
  readSortParam,
  readStringParam,
  refineAmounts,
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE
} from "@/lib/utils"

const PROPOSAL_DESCRIPTION_MAX_LENGTH = 500
const PROPOSAL_UNIT_MAX_LENGTH = 50
const PROPOSAL_NOTES_MAX_LENGTH = 5000
const PROPOSAL_REJECTION_REASON_MAX_LENGTH = 1000
const PROPOSAL_TOKEN_MAX_LENGTH = 128
const PROPOSAL_EMAIL_MAX_LENGTH = 320
const OTP_CODE_PATTERN = /^\d{6}$/

export const PROPOSAL_STATUS_VALUES = ["draft", "sent", "accepted", "rejected"] as const
export type ProposalStatus = (typeof PROPOSAL_STATUS_VALUES)[number]

export const PROPOSAL_DISCOUNT_KINDS = ["none", "percentage", "fixed"] as const
export type ProposalDiscountKind = (typeof PROPOSAL_DISCOUNT_KINDS)[number]

export const proposalStatusSchema = z.enum(PROPOSAL_STATUS_VALUES)

const quantitySchema = z
  .string()
  .trim()
  .refine(isQuantity, {
    message: i18n.t("proposals.validation.quantityInvalid", {
      digits: QUANTITY_WHOLE_DIGITS,
      decimals: QUANTITY_DECIMALS
    })
  })
  .transform(toPlainDecimal)

const unitPriceSchema = z
  .string()
  .trim()
  .min(1, i18n.t("proposals.validation.amountRequired"))
  .refine(isUnitPrice, {
    message: i18n.t("proposals.validation.unitPriceInvalid", {
      digits: UNIT_PRICE_WHOLE_DIGITS,
      decimals: UNIT_PRICE_DECIMALS
    })
  })
  .transform(toPlainDecimal)

// Neither value of a discount is refused here, because whether it is checked depends on the kind of
// the discount (`refineDiscountShape`).
const discountPercentageSchema = z
  .string()
  .trim()
  .transform((value) => {
    if (value === "") return null

    return isPercentage(value) ? toPlainDecimal(value) : value
  })

const discountAmountSchema = z
  .string()
  .trim()
  .transform((value) => (value === "" ? null : value))

const optionalDateSchema = z
  .string()
  .trim()
  .refine((value) => value === "" || /^\d{4}-\d{2}-\d{2}$/.test(value), {
    message: i18n.t("proposals.validation.dateInvalid")
  })
  // Pinned to UTC midnight for the same reason as tasks' due date: handing the bare "YYYY-MM-DD" to
  // `new Date` reads it in the server's local zone, so an instance west of UTC would persist the
  // previous day (see `money-and-dates.md`).
  .transform((value) => (value === "" ? null : new Date(`${value}T00:00:00.000Z`)))

const optionalUuidSchema = z
  .string()
  .trim()
  .refine((value) => value === "" || z.uuid().safeParse(value).success, {
    message: i18n.t("proposals.validation.taxRateInvalid")
  })
  .transform((value) => (value === "" ? null : value))

const optionalParentIdSchema = z
  .string()
  .trim()
  .refine((value) => value === "" || z.uuid().safeParse(value).success, {
    message: i18n.t("proposals.validation.parentInvalid")
  })
  .transform((value) => (value === "" ? null : value))

const discountKindSchema = z.enum(PROPOSAL_DISCOUNT_KINDS)

// `chk_line_items_discount_shape` and `chk_proposals_discount_shape` demand that exactly the
// columns matching the discount kind are populated. This refinement is that constraint restated at
// the trust boundary, so an inconsistent shape is a field error rather than a database exception.
// The value of another kind is not checked: it is not on screen, so refusing one left behind would
// block the form with nothing to correct.
function refineDiscountShape<
  TValues extends {
    discountKind: ProposalDiscountKind
    discountPercentage: string | null
    discountAmount: string | null
  }
>(values: TValues, context: z.RefinementCtx): void {
  const { discountKind, discountPercentage, discountAmount } = values

  if (discountKind === "percentage" && !isPercentage(discountPercentage ?? "")) {
    context.addIssue({
      code: "custom",
      path: ["discountPercentage"],
      message:
        discountPercentage === null
          ? i18n.t("proposals.validation.discountPercentageRequired")
          : i18n.t("proposals.validation.percentageInvalid", { decimals: PERCENTAGE_DECIMALS })
    })
  }

  if (discountKind === "fixed" && !isAmountText(discountAmount ?? "")) {
    context.addIssue({
      code: "custom",
      path: ["discountAmount"],
      message:
        discountAmount === null
          ? i18n.t("proposals.validation.discountAmountRequired")
          : i18n.t("proposals.validation.amountInvalid")
    })
  }
}

export const proposalLineItemSchema = z
  .object({
    description: z
      .string()
      .trim()
      .min(1, i18n.t("proposals.validation.descriptionRequired"))
      .max(
        PROPOSAL_DESCRIPTION_MAX_LENGTH,
        i18n.t("proposals.validation.descriptionTooLong", {
          count: PROPOSAL_DESCRIPTION_MAX_LENGTH
        })
      ),
    unit: z
      .string()
      .trim()
      .max(
        PROPOSAL_UNIT_MAX_LENGTH,
        i18n.t("proposals.validation.unitTooLong", { count: PROPOSAL_UNIT_MAX_LENGTH })
      ),
    quantity: quantitySchema,
    unitPrice: unitPriceSchema,
    discountKind: discountKindSchema,
    discountPercentage: discountPercentageSchema,
    discountAmount: discountAmountSchema,
    taxRateId: optionalUuidSchema
  })
  .superRefine(refineDiscountShape)

export type ProposalLineItemInputValues = z.input<typeof proposalLineItemSchema>
export type ProposalLineItemValues = z.infer<typeof proposalLineItemSchema>

// `chk_proposals_parent` restated at the trust boundary, so a proposal with neither parent is a
// field error rather than a database exception. The agreement half of the rule —
// `chk_proposals_project_requires_client` and `fk_proposals_project_client` — cannot be checked
// here because it needs the project's own client; `mutations.ts`'s `resolveProposalScope` owns it.
function refineProposalParent(
  values: { projectId: string | null; clientId: string | null },
  context: z.RefinementCtx
): void {
  if (!values.projectId && !values.clientId) {
    context.addIssue({
      code: "custom",
      path: ["clientId"],
      message: i18n.t("proposals.validation.parentRequired")
    })
  }
}

type DiscountAmountValues = {
  discountKind: ProposalDiscountKind
  discountAmount: string | null
}

function getFixedDiscountAmount(values: DiscountAmountValues): string | null {
  return values.discountKind === "fixed" ? values.discountAmount : null
}

function refineDiscountAmounts(
  values: DiscountAmountValues & { currency: string; lineItems: DiscountAmountValues[] },
  context: z.RefinementCtx
): void {
  const lineAmounts = values.lineItems.map((item, index) => ({
    path: ["lineItems", index, "discountAmount"],
    value: getFixedDiscountAmount(item)
  }))

  refineAmounts(
    {
      currency: values.currency,
      amounts: [{ path: ["discountAmount"], value: getFixedDiscountAmount(values) }, ...lineAmounts]
    },
    context
  )
}

function refineProposalFields(
  values: DiscountAmountValues & {
    currency: string
    discountPercentage: string | null
    lineItems: DiscountAmountValues[]
    projectId: string | null
    clientId: string | null
  },
  context: z.RefinementCtx
): void {
  refineDiscountShape(values, context)
  refineDiscountAmounts(values, context)
  refineProposalParent(values, context)
}

const proposalFieldsShape = {
  projectId: optionalParentIdSchema,
  clientId: optionalParentIdSchema,
  currency: z
    .string()
    .trim()
    .transform((value) => value.toUpperCase())
    .refine(hasCurrencyDigits, { message: i18n.t("proposals.validation.currencyInvalid") }),
  templateId: optionalUuidSchema,
  validUntil: optionalDateSchema,
  notes: z
    .string()
    .trim()
    .max(
      PROPOSAL_NOTES_MAX_LENGTH,
      i18n.t("proposals.validation.notesTooLong", { count: PROPOSAL_NOTES_MAX_LENGTH })
    ),
  discountKind: discountKindSchema,
  discountPercentage: discountPercentageSchema,
  discountAmount: discountAmountSchema,
  lineItems: z
    .array(proposalLineItemSchema)
    .min(1, i18n.t("proposals.validation.lineItemsRequired"))
}

export const proposalFormSchema = z.object(proposalFieldsShape).superRefine(refineProposalFields)

export type ProposalFormInputValues = z.input<typeof proposalFormSchema>
export type ProposalFormValues = z.infer<typeof proposalFormSchema>

// The same shape the form holds, not a second definition of it: the form resolves with `raw: true`
// (`forms.md`), so the strings the controls carry are exactly what this action re-parses.
export const createProposalSchema = proposalFormSchema

export type CreateProposalValues = z.infer<typeof createProposalSchema>

export const updateProposalSchema = z
  .object({
    ...proposalFieldsShape,
    id: z.uuid(i18n.t("proposals.validation.idInvalid"))
  })
  .superRefine(refineProposalFields)

export type UpdateProposalValues = z.infer<typeof updateProposalSchema>

export const proposalIdSchema = z.object({
  id: z.uuid(i18n.t("proposals.validation.idInvalid"))
})

export type ProposalIdValues = z.infer<typeof proposalIdSchema>

const PROPOSAL_ACTIONS = ["accept", "reject"] as const
export type ProposalAction = (typeof PROPOSAL_ACTIONS)[number]

const proposalActionSchema = z.enum(PROPOSAL_ACTIONS, i18n.t("proposals.public.validation.action"))

// Bounded, not shaped: the stored token is always 43 base64url characters, but validating that here
// would turn a malformed token into a distinguishable rejection. Anything within the bound falls
// through to the same constant-time miss as a well-formed token that does not exist.
const publicTokenSchema = z
  .string()
  .trim()
  .min(1, i18n.t("proposals.public.validation.tokenInvalid"))
  .max(PROPOSAL_TOKEN_MAX_LENGTH, i18n.t("proposals.public.validation.tokenInvalid"))

const proposalRecipientEmailSchema = z
  .email(i18n.t("proposals.public.validation.emailInvalid"))
  .max(PROPOSAL_EMAIL_MAX_LENGTH, i18n.t("proposals.public.validation.emailInvalid"))

const proposalOtpCodeSchema = z
  .string()
  .trim()
  .regex(OTP_CODE_PATTERN, i18n.t("proposals.public.validation.codeInvalid"))

const proposalRejectionReasonSchema = z
  .string()
  .trim()
  .max(
    PROPOSAL_REJECTION_REASON_MAX_LENGTH,
    i18n.t("proposals.public.validation.reasonTooLong", {
      count: PROPOSAL_REJECTION_REASON_MAX_LENGTH
    })
  )

// `chk_proposals_response` does not demand a reason, but a decline with no explanation is worthless
// to the freelancer reading it later, so the requirement is enforced at the boundary instead.
function refineRejectionReason(
  values: { action: ProposalAction; rejectionReason: string },
  context: z.RefinementCtx
): void {
  if (values.action === "reject" && values.rejectionReason.length === 0) {
    context.addIssue({
      code: "custom",
      path: ["rejectionReason"],
      message: i18n.t("proposals.public.validation.reasonRequired")
    })
  }
}

export const publicProposalTokenSchema = z.object({
  token: publicTokenSchema
})

export const proposalOtpRequestSchema = z.object({
  action: proposalActionSchema,
  email: proposalRecipientEmailSchema
})

export type ProposalOtpRequestValues = z.infer<typeof proposalOtpRequestSchema>

export const proposalOtpVerifySchema = z
  .object({
    action: proposalActionSchema,
    email: proposalRecipientEmailSchema,
    code: proposalOtpCodeSchema,
    rejectionReason: proposalRejectionReasonSchema
  })
  .superRefine(refineRejectionReason)

export type ProposalOtpVerifyValues = z.infer<typeof proposalOtpVerifySchema>

export const proposalResponseIdentitySchema = z
  .object({
    action: proposalActionSchema,
    email: proposalRecipientEmailSchema,
    rejectionReason: proposalRejectionReasonSchema
  })
  .superRefine(refineRejectionReason)

export type ProposalResponseIdentityValues = z.infer<typeof proposalResponseIdentitySchema>

export const proposalResponseCodeSchema = z.object({
  code: proposalOtpCodeSchema
})

export type ProposalResponseCodeValues = z.infer<typeof proposalResponseCodeSchema>

export const proposalListParamsSchema = z.object({
  projectId: z.uuid(i18n.t("proposals.validation.projectRequired"))
})

export type ProposalListParams = z.infer<typeof proposalListParamsSchema>

// Null is the top-level `/proposals/new` route, where no project is chosen yet and the form's own
// parent selector picks one; a uuid is the project-scoped route the editor was opened from.
export const proposalEditorParamsSchema = z.object({
  projectId: z.uuid(i18n.t("proposals.validation.projectRequired")).nullable()
})

export type ProposalEditorParams = z.infer<typeof proposalEditorParamsSchema>

export const PROPOSAL_SORT_FIELDS = [
  "number",
  "project",
  "client",
  "validUntil",
  "total",
  "created"
] as const

export type ProposalSortField = (typeof PROPOSAL_SORT_FIELDS)[number]

const proposalSortItemSchema = z.object({
  id: z.enum(PROPOSAL_SORT_FIELDS),
  desc: z.boolean()
})

// The soonest-closing validity window first, because the overview exists to surface the proposals
// still waiting on a client. Every read path that falls back to a default order uses this one.
export const PROPOSAL_DEFAULT_SORT = [{ id: "validUntil", desc: false }] as const

export const proposalListQuerySchema = z.object({
  search: z.string().trim().default(""),
  statuses: z.array(z.enum(PROPOSAL_STATUS_VALUES)).default([]),
  clientIds: z.array(z.uuid()).default([]),
  totalMin: z.number().int().nonnegative().nullable().default(null),
  totalMax: z.number().int().nonnegative().nullable().default(null),
  validUntilFrom: z.coerce.date().nullable().catch(null),
  validUntilTo: z.coerce.date().nullable().catch(null),
  page: z.number().int().positive().catch(1),
  perPage: z.number().int().positive().max(MAX_PAGE_SIZE).catch(DEFAULT_PAGE_SIZE),
  sort: z.array(proposalSortItemSchema).catch([...PROPOSAL_DEFAULT_SORT])
})

export type ProposalListQuery = z.infer<typeof proposalListQuerySchema>

export function parseProposalListQuery(input: unknown): ProposalListQuery {
  const total = readArrayParam(input, "total")
  const validUntil = readArrayParam(input, "validUntil")

  return proposalListQuerySchema.parse({
    search: readStringParam(input, "search"),
    statuses: readArrayParam(input, "status").filter((value): value is ProposalStatus =>
      (PROPOSAL_STATUS_VALUES as readonly string[]).includes(value)
    ),
    clientIds: readArrayParam(input, "client").filter((value) => z.uuid().safeParse(value).success),
    totalMin: readNumberAt(total, 0),
    totalMax: readNumberAt(total, 1),
    validUntilFrom: readDateAt(validUntil, 0),
    validUntilTo: readDateAt(validUntil, 1),
    page: readIntParam(input, "page", 1),
    perPage: readIntParam(input, "perPage", DEFAULT_PAGE_SIZE),
    sort: readSortParam(input, [...PROPOSAL_DEFAULT_SORT])
  })
}
