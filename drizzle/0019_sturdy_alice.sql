CREATE TABLE "offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"layout" varchar(16) DEFAULT 'composed' NOT NULL,
	"placement" varchar(24) DEFAULT 'home' NOT NULL,
	"title" varchar(80) NOT NULL,
	"subtitle" varchar(140),
	"badge" varchar(24),
	"code" varchar(24),
	"theme" varchar(16) DEFAULT 'violet' NOT NULL,
	"image_key" text,
	"icon_key" text,
	"caption_visible" boolean DEFAULT true NOT NULL,
	"cta_type" varchar(16) DEFAULT 'none' NOT NULL,
	"cta_label" varchar(24),
	"service_id" uuid,
	"cta_url" text,
	"priority" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ends_at" timestamp with time zone,
	"impressions" integer DEFAULT 0 NOT NULL,
	"clicks" integer DEFAULT 0 NOT NULL,
	"created_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_service_id_services_id_fk" FOREIGN KEY ("service_id") REFERENCES "public"."services"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offers" ADD CONSTRAINT "offers_created_by_user_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "offers_placement_active_idx" ON "offers" USING btree ("placement","is_active");--> statement-breakpoint
CREATE INDEX "offers_window_idx" ON "offers" USING btree ("starts_at","ends_at");