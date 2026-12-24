ALTER TABLE "expenses" DROP CONSTRAINT "chk_expenses_markup";--> statement-breakpoint
ALTER TABLE "invoices" ALTER COLUMN "exchange_rate" SET DATA TYPE numeric(28, 12);--> statement-breakpoint
ALTER TABLE "invoices" ALTER COLUMN "discount_percentage" SET DATA TYPE numeric(9, 6);--> statement-breakpoint
ALTER TABLE "line_items" ALTER COLUMN "quantity" SET DATA TYPE numeric(20, 6);--> statement-breakpoint
ALTER TABLE "line_items" ALTER COLUMN "discount_percentage" SET DATA TYPE numeric(9, 6);--> statement-breakpoint
ALTER TABLE "line_items" ALTER COLUMN "tax_percentage_snapshot" SET DATA TYPE numeric(9, 6);--> statement-breakpoint
ALTER TABLE "line_items" ALTER COLUMN "tax_percentage_snapshot" SET DEFAULT '0';--> statement-breakpoint
ALTER TABLE "proposals" ALTER COLUMN "discount_percentage" SET DATA TYPE numeric(9, 6);--> statement-breakpoint
ALTER TABLE "settings" ALTER COLUMN "late_fee_percentage" SET DATA TYPE numeric(9, 6);--> statement-breakpoint
ALTER TABLE "tax_rates" ALTER COLUMN "percentage" SET DATA TYPE numeric(9, 6);--> statement-breakpoint
ALTER TABLE "expenses" ALTER COLUMN "markup_percentage" SET DATA TYPE numeric(9, 6);--> statement-breakpoint
ALTER TABLE "expenses" ADD CONSTRAINT "chk_expenses_markup" CHECK ("expenses"."markup_percentage" IS NULL OR ("expenses"."markup_percentage" >= 0 AND "expenses"."markup_percentage" < 1000));