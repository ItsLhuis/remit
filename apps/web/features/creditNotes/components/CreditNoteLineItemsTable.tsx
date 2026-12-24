"use client"

import { formatCurrency, formatPercentage, formatQuantity, formatUnitPrice } from "@remit/core"

import { useTranslation } from "@/lib/i18n"

import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@/components/ui"

import { type CreditNoteDetailLineItem } from "../types"

type CreditNoteLineItemsTableProps = {
  lineItems: CreditNoteDetailLineItem[]
  currency: string
  locale: string
}

const CreditNoteLineItemsTable = ({
  lineItems,
  currency,
  locale
}: CreditNoteLineItemsTableProps) => {
  const { t } = useTranslation()

  return (
    <div className="ring-foreground/10 overflow-x-auto rounded-xl ring-1">
      <Table>
        <TableCaption className="sr-only">{t("creditNotes.lineItems.tableTitle")}</TableCaption>
        <TableHeader>
          <TableRow className="bg-muted/40 hover:bg-muted/40">
            <TableHead className="text-muted-foreground h-9 text-xs font-medium">
              {t("creditNotes.lineItems.descriptionColumn")}
            </TableHead>
            <TableHead className="text-muted-foreground h-9 text-right text-xs font-medium">
              {t("creditNotes.lineItems.quantityColumn")}
            </TableHead>
            <TableHead className="text-muted-foreground h-9 text-right text-xs font-medium">
              {t("creditNotes.lineItems.unitPriceColumn")}
            </TableHead>
            <TableHead className="text-muted-foreground h-9 text-right text-xs font-medium">
              {t("creditNotes.lineItems.taxColumn")}
            </TableHead>
            <TableHead className="text-muted-foreground h-9 text-right text-xs font-medium">
              {t("creditNotes.lineItems.totalColumn")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lineItems.map((lineItem) => (
            <TableRow key={lineItem.id}>
              <TableCell className="py-2.5">
                <div className="flex flex-col">
                  <span className="font-medium">{lineItem.description}</span>
                  {lineItem.unit ? (
                    <span className="text-muted-foreground text-xs">{lineItem.unit}</span>
                  ) : null}
                </div>
              </TableCell>
              <TableCell className="py-2.5 text-right font-mono text-sm tabular-nums">
                {formatQuantity(lineItem.quantity, locale)}
              </TableCell>
              <TableCell className="py-2.5 text-right font-mono text-sm tabular-nums">
                {formatUnitPrice(lineItem.unitPrice, currency, locale)}
              </TableCell>
              <TableCell className="text-muted-foreground py-2.5 text-right font-mono text-sm tabular-nums">
                {formatPercentage(lineItem.taxPercentage, locale)}%
              </TableCell>
              <TableCell className="py-2.5 text-right font-mono text-sm font-medium tabular-nums">
                {formatCurrency(lineItem.totalCents, currency, locale)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

export { CreditNoteLineItemsTable }
