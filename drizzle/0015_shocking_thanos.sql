CREATE TABLE "booking_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" text NOT NULL,
	"amount_paisa" bigint NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"request_id" uuid,
	"job_id" uuid,
	"gateway" varchar(20) DEFAULT 'local',
	"gateway_order_id" varchar(128),
	"gateway_payment_id" varchar(128),
	"gateway_refund_id" varchar(128),
	"idempotency_key" varchar(128),
	"refunded_paisa" bigint DEFAULT 0 NOT NULL,
	"paid_at" timestamp with time zone,
	"applied_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"forfeited_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_payments_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "booking_payments_request_unique" UNIQUE("request_id")
);
--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "booking_payment_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "booking_credit_paisa" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "amount_due_paisa" bigint;--> statement-breakpoint
ALTER TABLE "booking_payments" ADD CONSTRAINT "booking_payments_customer_id_user_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_payments" ADD CONSTRAINT "booking_payments_request_id_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "booking_payments" ADD CONSTRAINT "booking_payments_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "booking_payments_customer_status_idx" ON "booking_payments" USING btree ("customer_id","status");--> statement-breakpoint
CREATE INDEX "booking_payments_gateway_order_idx" ON "booking_payments" USING btree ("gateway_order_id");--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_booking_payment_id_booking_payments_id_fk" FOREIGN KEY ("booking_payment_id") REFERENCES "public"."booking_payments"("id") ON DELETE no action ON UPDATE no action;