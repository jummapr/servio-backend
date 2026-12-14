ALTER TABLE "worker_locations" ADD COLUMN "label" text;--> statement-breakpoint
ALTER TABLE "worker_locations" ADD COLUMN "place_id" text;--> statement-breakpoint
ALTER TABLE "worker_locations" ADD COLUMN "place_kind" text;--> statement-breakpoint
ALTER TABLE "worker_locations" ADD COLUMN "area" text;--> statement-breakpoint
ALTER TABLE "worker_locations" ADD COLUMN "source" text DEFAULT 'gps' NOT NULL;