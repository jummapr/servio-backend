CREATE TABLE "wallet_fundings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet_id" uuid NOT NULL,
	"source" varchar(20) NOT NULL,
	"source_id" uuid,
	"gateway" varchar(20) DEFAULT 'none' NOT NULL,
	"gateway_payment_id" varchar(128),
	"gateway_order_id" varchar(128),
	"amount_paisa" bigint NOT NULL,
	"consumed_paisa" bigint DEFAULT 0 NOT NULL,
	"refunded_paisa" bigint DEFAULT 0 NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallet_spend_fundings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"spend_id" uuid NOT NULL,
	"funding_id" uuid NOT NULL,
	"amount_paisa" bigint NOT NULL,
	"reversed_paisa" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallet_spend_fundings_unique" UNIQUE("spend_id","funding_id")
);
--> statement-breakpoint
CREATE TABLE "wallet_spends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet_id" uuid NOT NULL,
	"reference_type" varchar(20) NOT NULL,
	"reference_id" uuid NOT NULL,
	"amount_paisa" bigint NOT NULL,
	"reversed_paisa" bigint DEFAULT 0 NOT NULL,
	"status" varchar(20) DEFAULT 'spent' NOT NULL,
	"reversed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallet_spends_reference_unique" UNIQUE("reference_type","reference_id")
);
--> statement-breakpoint
CREATE TABLE "wallet_topups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" text NOT NULL,
	"amount_paisa" bigint NOT NULL,
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"gateway" varchar(20) DEFAULT 'local' NOT NULL,
	"gateway_order_id" varchar(128),
	"gateway_payment_id" varchar(128),
	"idempotency_key" varchar(128),
	"refunded_paisa" bigint DEFAULT 0 NOT NULL,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallet_topups_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "wallet_withdrawal_refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"withdrawal_id" uuid NOT NULL,
	"funding_id" uuid NOT NULL,
	"amount_paisa" bigint NOT NULL,
	"gateway_refund_id" varchar(128),
	"status" varchar(20) DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallet_withdrawals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" text NOT NULL,
	"wallet_id" uuid NOT NULL,
	"amount_paisa" bigint NOT NULL,
	"status" varchar(20) DEFAULT 'processing' NOT NULL,
	"idempotency_key" varchar(128),
	"failure_reason" text,
	"processed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wallet_withdrawals_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
ALTER TABLE "booking_payments" ADD COLUMN "credited_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "wallet_fundings" ADD CONSTRAINT "wallet_fundings_wallet_id_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."wallets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_spend_fundings" ADD CONSTRAINT "wallet_spend_fundings_spend_id_wallet_spends_id_fk" FOREIGN KEY ("spend_id") REFERENCES "public"."wallet_spends"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_spend_fundings" ADD CONSTRAINT "wallet_spend_fundings_funding_id_wallet_fundings_id_fk" FOREIGN KEY ("funding_id") REFERENCES "public"."wallet_fundings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_spends" ADD CONSTRAINT "wallet_spends_wallet_id_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."wallets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_topups" ADD CONSTRAINT "wallet_topups_customer_id_user_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_withdrawal_refunds" ADD CONSTRAINT "wallet_withdrawal_refunds_withdrawal_id_wallet_withdrawals_id_fk" FOREIGN KEY ("withdrawal_id") REFERENCES "public"."wallet_withdrawals"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_withdrawal_refunds" ADD CONSTRAINT "wallet_withdrawal_refunds_funding_id_wallet_fundings_id_fk" FOREIGN KEY ("funding_id") REFERENCES "public"."wallet_fundings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_withdrawals" ADD CONSTRAINT "wallet_withdrawals_customer_id_user_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_withdrawals" ADD CONSTRAINT "wallet_withdrawals_wallet_id_wallets_id_fk" FOREIGN KEY ("wallet_id") REFERENCES "public"."wallets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "wallet_fundings_wallet_created_idx" ON "wallet_fundings" USING btree ("wallet_id","created_at");--> statement-breakpoint
CREATE INDEX "wallet_fundings_source_idx" ON "wallet_fundings" USING btree ("source","source_id");--> statement-breakpoint
CREATE INDEX "wallet_spend_fundings_spend_idx" ON "wallet_spend_fundings" USING btree ("spend_id");--> statement-breakpoint
CREATE INDEX "wallet_spends_wallet_idx" ON "wallet_spends" USING btree ("wallet_id");--> statement-breakpoint
CREATE INDEX "wallet_topups_customer_status_idx" ON "wallet_topups" USING btree ("customer_id","status");--> statement-breakpoint
CREATE INDEX "wallet_topups_gateway_order_idx" ON "wallet_topups" USING btree ("gateway_order_id");--> statement-breakpoint
CREATE INDEX "wallet_withdrawal_refunds_withdrawal_idx" ON "wallet_withdrawal_refunds" USING btree ("withdrawal_id");--> statement-breakpoint
CREATE INDEX "wallet_withdrawal_refunds_gateway_idx" ON "wallet_withdrawal_refunds" USING btree ("gateway_refund_id");--> statement-breakpoint
CREATE INDEX "wallet_withdrawals_customer_created_idx" ON "wallet_withdrawals" USING btree ("customer_id","created_at");--> statement-breakpoint
CREATE INDEX "wallet_withdrawals_status_idx" ON "wallet_withdrawals" USING btree ("status");