// For a test that needs an amount which another currency cannot hold, or whose stored number
// changes with the currency. Rescales between the minor units ISO 4217 gives each one: 50.00 is
// 5000 in EUR, 50 in JPY and 50000 in KWD, and 49.50 has no form in JPY. `rescaleAmount` itself
// keeps every number and never fails while `getAmountDigits` stores all currencies at one scale.
export function withIsoRescale(core: typeof import("@remit/core")): typeof import("@remit/core") {
  return {
    ...core,
    rescaleAmount: (amount, { from, to }) => {
      const rescaled =
        (amount * 10 ** core.getCurrencyDigits(to)) / 10 ** core.getCurrencyDigits(from)

      return Number.isInteger(rescaled) ? core.toSafeAmount(rescaled) : null
    }
  }
}

// For a test of code that reads the scale from `getAmountDigits`, so that it meets a currency
// stored at another scale than the rest.
export function withIsoDigits(core: typeof import("@remit/core")): typeof import("@remit/core") {
  return { ...core, getAmountDigits: core.getCurrencyDigits }
}
