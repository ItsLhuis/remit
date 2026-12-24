ALTER TABLE "line_items" DROP CONSTRAINT "chk_line_items_unit_price";--> statement-breakpoint
ALTER TABLE "line_items" ADD COLUMN "unit_price" numeric(28, 10) NOT NULL;--> statement-breakpoint
ALTER TABLE "line_items" ADD CONSTRAINT "chk_line_items_unit_price" CHECK ("line_items"."unit_price" >= 0);