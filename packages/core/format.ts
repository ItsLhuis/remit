import { getCurrencyDigits } from "./currencies"
import { toHundredthHours } from "./datetime"
import { isDecimalText, toDecimalText } from "./decimal"
import {
  approximateMajorUnits,
  getAmountDigits,
  PERCENTAGE_DECIMALS,
  QUANTITY_DECIMALS,
  toMajorUnits,
  UNIT_PRICE_DECIMALS
} from "./money"

const FILE_SIZE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const

const COMPACT_CURRENCY_THRESHOLD = 10_000

// Intl formatters are cached by option signature rather than constructed per call: building one is
// orders of magnitude more expensive than formatting with it, and these run per row across list
// and dashboard renders. Any new formatter must contribute every option that varies to its cache
// key, or it will silently hand back a formatter configured for a different locale or currency.
const dateTimeFormatters = new Map<string, Intl.DateTimeFormat>()

const numberFormatters = new Map<string, Intl.NumberFormat>()

function getDateTimeFormatter(
  cacheKey: string,
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat {
  let formatter = dateTimeFormatters.get(cacheKey)

  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options)
    dateTimeFormatters.set(cacheKey, formatter)
  }

  return formatter
}

function getNumberFormatter(
  cacheKey: string,
  locale: string | undefined,
  options: Intl.NumberFormatOptions
): Intl.NumberFormat {
  let formatter = numberFormatters.get(cacheKey)

  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, options)
    numberFormatters.set(cacheKey, formatter)
  }

  return formatter
}

type FormatDateOptions = {
  locale: string
  timeZone?: string
}

export function formatDate(date: Date, { locale, timeZone }: FormatDateOptions): string {
  return getDateTimeFormatter(`${locale}|${timeZone ?? ""}`, locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone
  }).format(date)
}

// `timeZone` matters for a value that came from a `date` column: Drizzle reads it back as UTC
// midnight, so formatting it in the server's local zone prints the previous day anywhere west of
// Greenwich. Callers holding a calendar day rather than an instant pass "UTC".
export function formatDay(date: Date, locale: string, timeZone?: string): string {
  return getDateTimeFormatter(`day|${locale}|${timeZone ?? ""}`, locale, {
    dateStyle: "medium",
    timeZone
  }).format(date)
}

export function formatIsoDay(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")

  return `${year}-${month}-${day}`
}

export function formatMonthDay(date: Date, locale: string): string {
  return getDateTimeFormatter(`monthDay|${locale}`, locale, {
    month: "short",
    day: "numeric"
  }).format(date)
}

export function formatMonthShort(monthKey: string, locale: string): string {
  const [year, month] = monthKey.split("-").map(Number)

  return getDateTimeFormatter(`month|${locale}`, locale, { month: "short" }).format(
    new Date(Date.UTC(year, month - 1, 1))
  )
}

export function formatMonthYear(monthKey: string, locale: string): string {
  const [year, month] = monthKey.split("-").map(Number)

  return getDateTimeFormatter(`monthYear|${locale}`, locale, {
    month: "short",
    year: "numeric",
    timeZone: "UTC"
  }).format(new Date(Date.UTC(year, month - 1, 1)))
}

// `Intl` has its own digits for a currency, and they are not always those of ISO 4217: it shows no
// decimals for HUF, IDR or COP. Every currency formatter therefore states them from the table,
// except `formatCompactCurrency` for an amount large enough to abbreviate, which shows at most one.
export function formatCurrency(cents: number, currency: string, locale?: string): string {
  const digits = getCurrencyDigits(currency)

  const formatter = getNumberFormatter(`currency|${locale ?? ""}|${currency}`, locale, {
    style: "currency",
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits
  })

  return formatAmount(formatter, cents, currency)
}

// A price is in major units and may be below one minor unit, so it shows every decimal it has.
export function formatUnitPrice(unitPrice: string, currency: string, locale?: string): string {
  const formatter = getNumberFormatter(`unitPrice|${locale ?? ""}|${currency}`, locale, {
    style: "currency",
    currency,
    minimumFractionDigits: getCurrencyDigits(currency),
    maximumFractionDigits: UNIT_PRICE_DECIMALS
  })

  return formatDecimalText(formatter, unitPrice)
}

export function formatCompactNumber(value: number, locale?: string): string {
  return getNumberFormatter(`compactNumber|${locale ?? ""}`, locale, {
    notation: "compact",
    maximumFractionDigits: 1
  }).format(value)
}

export function formatCompactCurrency(cents: number, currency: string, locale?: string): string {
  const threshold = COMPACT_CURRENCY_THRESHOLD * 10 ** getAmountDigits(currency)

  if (Math.abs(cents) < threshold) return formatCurrency(cents, currency, locale)

  const formatter = getNumberFormatter(`compactCurrency|${locale ?? ""}|${currency}`, locale, {
    style: "currency",
    currency,
    notation: "compact",
    maximumFractionDigits: 1
  })

  return formatAmount(formatter, cents, currency)
}

export function formatNumber(value: number, locale?: string): string {
  return getNumberFormatter(`number|${locale ?? ""}`, locale, {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
  }).format(value)
}

export function formatQuantity(quantity: string, locale?: string): string {
  const formatter = getNumberFormatter(`quantity|${locale ?? ""}`, locale, {
    maximumFractionDigits: QUANTITY_DECIMALS
  })

  return formatDecimalText(formatter, quantity)
}

// Takes a value already expressed in percent (20 means 20%) and returns a bare localized number
// with no percent sign — `style: "percent"` would divide by 100 and append the symbol. The sign
// belongs to the caller's translated string, so that ICU controls its placement per locale.
export function formatPercentage(percentage: string, locale?: string): string {
  const formatter = getNumberFormatter(`percentage|${locale ?? ""}`, locale, {
    maximumFractionDigits: PERCENTAGE_DECIMALS
  })

  return formatDecimalText(formatter, percentage)
}

// Decimal hours rather than "3h 30m": the value sits in a report column beside money columns a
// reader totals, and a mixed unit cannot be summed by eye or by a spreadsheet. The integer
// hundredths come from `toHundredthHours` so the displayed figure and the exported one round once,
// in the same place.
export function formatHours(seconds: number, locale: string): string {
  return getNumberFormatter(`hours|${locale}`, locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(toHundredthHours(seconds) / 100)
}

// Machine-readable, so it takes no locale: a CSV cell keeps the point as its separator wherever the
// file is opened. `formatHours` is the one a person reads.
export function formatHundredthHours(hundredths: number): string {
  return toDecimalText({ units: BigInt(hundredths), scale: 2 })
}

export function formatBytes(bytes: number, locale: string): string {
  let value = bytes
  let unitIndex = 0

  while (value >= 1024 && unitIndex < FILE_SIZE_UNITS.length - 1) {
    value /= 1024
    unitIndex += 1
  }

  const fractionDigits = unitIndex === 0 ? 0 : 1
  const formattedValue = getNumberFormatter(`bytes|${locale}|${fractionDigits}`, locale, {
    maximumFractionDigits: fractionDigits,
    minimumFractionDigits: fractionDigits
  }).format(value)

  return `${formattedValue} ${FILE_SIZE_UNITS[unitIndex]}`
}

// An amount reaches `Intl` as a decimal string, which it formats without a float. A number that is
// not an amount goes through a float instead of throwing, because a throw here takes the page down
// and a summary can add up amounts beyond the safe range. Zero goes with it because BigInt would
// drop the sign of a negated zero.
function formatAmount(formatter: Intl.NumberFormat, cents: number, currency: string): string {
  if (cents === 0 || !Number.isSafeInteger(cents)) {
    return formatter.format(approximateMajorUnits(cents, currency))
  }

  return formatDecimalText(formatter, toMajorUnits(cents, currency))
}

function formatDecimalText(formatter: Intl.NumberFormat, value: string): string {
  if (!isDecimalText(value)) throw new Error(`Not a plain decimal: "${value}"`)

  return formatter.format(value)
}
