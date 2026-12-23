import {
  getAmountDigits,
  getCurrencyDigits,
  isSelectableCurrency,
  rescaleDecimal
} from "@remit/core"

// The one place an amount crosses between Remit and Stripe. The rules are those of Stripe's
// Supported currencies page (https://docs.stripe.com/currencies), as read on 2026-12-23. By default
// Stripe takes minor units; the two lists below are the exceptions the page names. The page states
// that default for the currencies Stripe supports, so `getStripeAmountRule` applies it only to
// current currencies: a withdrawn code (BGN) or a fund code (COU) is not assumed to be supported,
// although both have two decimals.
//
// The lists are literals because they are Stripe's and not ISO 4217's: the ariary has two decimals
// in ISO and is sent without them, and the króna and the Uganda shilling have none and are sent with
// two. A currency the page gives no rule for, as every one with three decimals, cannot be charged:
// a guessed scale takes ten or a hundred times what is due, or a fraction of it.
const MAJOR_UNIT_CURRENCIES = new Set([
  "BIF",
  "CLP",
  "DJF",
  "GNF",
  "JPY",
  "KMF",
  "KRW",
  "MGA",
  "PYG",
  "RWF",
  "VND",
  "VUV",
  "XAF",
  "XOF",
  "XPF"
])

const TWO_DECIMAL_WHOLE_CURRENCIES = new Set(["ISK", "UGX"])

type StripeAmountRule = {
  // The decimals of Stripe's integer: at 2, 500 is 5.00.
  digits: number
  // The decimals that may be other than zero. Below `digits`, the integer always ends in zeros.
  usedDigits: number
}

type ScaleChange = {
  from: number
  through: number
  to: number
}

export function hasStripeAmountRule(currency: string): boolean {
  return getStripeAmountRule(currency) !== null
}

// Null when Stripe cannot charge exactly this amount: rounding it would charge a sum the invoice
// does not show.
export function toStripeAmount(amountCents: number, currency: string): number | null {
  const rule = getStripeAmountRule(currency)

  if (!rule) return null

  return changeScale(amountCents, {
    from: getAmountDigits(currency),
    through: rule.usedDigits,
    to: rule.digits
  })
}

// Null when the amount has no exact value in Remit, so that a payment is never recorded for a sum
// Stripe did not take.
export function fromStripeAmount(stripeAmount: number, currency: string): number | null {
  const rule = getStripeAmountRule(currency)

  if (!rule) return null

  return changeScale(stripeAmount, {
    from: rule.digits,
    through: rule.usedDigits,
    to: getAmountDigits(currency)
  })
}

function getStripeAmountRule(currency: string): StripeAmountRule | null {
  if (!isSelectableCurrency(currency)) return null
  if (MAJOR_UNIT_CURRENCIES.has(currency)) return { digits: 0, usedDigits: 0 }
  if (TWO_DECIMAL_WHOLE_CURRENCIES.has(currency)) return { digits: 2, usedDigits: 0 }

  return getCurrencyDigits(currency) === 2 ? { digits: 2, usedDigits: 2 } : null
}

function changeScale(amount: number, { from, through, to }: ScaleChange): number | null {
  const used = rescaleDecimal({ units: BigInt(amount), scale: from }, through)
  const changed = used && rescaleDecimal(used, to)

  if (!changed) return null

  const result = Number(changed.units)

  return Number.isSafeInteger(result) ? result : null
}
