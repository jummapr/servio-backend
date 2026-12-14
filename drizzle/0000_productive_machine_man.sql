CREATE TABLE "services" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"icon_url" text,
	"description" text,
	"category" text DEFAULT 'home-services' NOT NULL,
	"price_band_low_paisa" integer,
	"price_band_high_paisa" integer,
	"commission_pct" integer DEFAULT 10,
	"is_active" boolean DEFAULT true,
	CONSTRAINT "services_slug_unique" UNIQUE("slug")
);
