"use client"

import { formatCompactCurrency, formatCompactNumber } from "@remit/core"

import { useTranslation } from "@/lib/i18n"

import { Typography } from "@/components/ui"

import { getOutstandingShares, type ClientsSummary } from "../../services"

const OUTSTANDING_RAMP = ["var(--chart-5)", "var(--chart-4)", "var(--chart-3)", "var(--chart-2)"]

type OutstandingBreakdownProps = {
  items: ClientsSummary["outstandingByCurrency"]
  owingClients: number
  locale: string
}

const OutstandingBreakdown = ({ items, owingClients, locale }: OutstandingBreakdownProps) => {
  const { t } = useTranslation()

  if (items.length <= 1) {
    return (
      <div className="mt-auto flex items-baseline justify-between gap-2 border-t pt-3">
        <Typography affects={["muted", "tiny"]}>{t("clients.summary.owingClients")}</Typography>
        <span className="font-mono text-sm font-medium tabular-nums">
          {formatCompactNumber(owingClients, locale)}
        </span>
      </div>
    )
  }

  const shares = getOutstandingShares(items)

  return (
    <div className="mt-auto flex flex-col gap-2">
      <div className="bg-muted flex h-2 overflow-hidden rounded-full" aria-hidden="true">
        {items.slice(0, 4).map((item, index) => (
          <div
            key={item.currency}
            className="h-full"
            style={{
              width: `${shares[index]}%`,
              backgroundColor: OUTSTANDING_RAMP[index % OUTSTANDING_RAMP.length]
            }}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {items.slice(0, 3).map((item, index) => (
          <div key={item.currency} className="flex items-center gap-1.5">
            <span
              className="size-2 rounded-full"
              style={{ backgroundColor: OUTSTANDING_RAMP[index % OUTSTANDING_RAMP.length] }}
              aria-hidden="true"
            />
            <Typography affects={["muted", "tiny"]}>
              {item.currency} {formatCompactCurrency(item.totalCents, item.currency, locale)}
            </Typography>
          </div>
        ))}
      </div>
    </div>
  )
}

export { OutstandingBreakdown }
