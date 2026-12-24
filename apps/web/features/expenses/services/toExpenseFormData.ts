import { formatCentsForInput } from "@remit/core"

import { type ExpenseFormData, type ExpenseListItem } from "../types"

export function toExpenseFormData(expense: ExpenseListItem): ExpenseFormData {
  return {
    id: expense.id,
    projectId: expense.projectId ?? "",
    clientId: expense.clientId ?? "",
    spentAt: expense.spentAt.toISOString().slice(0, 10),
    amount: formatCentsForInput(expense.amountCents, expense.currency),
    currency: expense.currency,
    category: expense.category,
    description: expense.description,
    rebillable: expense.rebillable,
    markupPercentage: expense.markupPercentage ?? "",
    receipt: expense.receipt
      ? {
          objectKey: expense.receipt.path,
          filename: expense.receipt.filename,
          mimeType: expense.receipt.mimeType,
          sizeBytes: expense.receipt.sizeBytes
        }
      : null
  }
}
