CREATE TABLE "payment_intents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"listing_id" uuid,
	"application_id" uuid,
	"payer_id" uuid NOT NULL,
	"payee_id" uuid,
	"payer_wallet" text NOT NULL,
	"creator_wallet" text NOT NULL,
	"treasury_wallet" text NOT NULL,
	"amount_lamports" bigint NOT NULL,
	"creator_lamports" bigint NOT NULL,
	"platform_lamports" bigint NOT NULL,
	"network" text NOT NULL,
	"status" text NOT NULL,
	"signature" text,
	"idempotency_key" text,
	"failure_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone,
	CONSTRAINT "payment_intents_signature_unique" UNIQUE("signature"),
	CONSTRAINT "payment_intents_kind" CHECK ("payment_intents"."kind" in ('purchase', 'tip')),
	CONSTRAINT "payment_intents_network" CHECK ("payment_intents"."network" = 'devnet'),
	CONSTRAINT "payment_intents_status" CHECK ("payment_intents"."status" in ('pending', 'confirmed', 'cancelled', 'expired')),
	CONSTRAINT "payment_intents_split" CHECK ("payment_intents"."creator_lamports" + "payment_intents"."platform_lamports" = "payment_intents"."amount_lamports" and "payment_intents"."amount_lamports" > 0)
);
--> statement-breakpoint
CREATE TABLE "solana_attestations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"publication_id" uuid NOT NULL,
	"application_id" uuid,
	"version" integer,
	"content_hash" text NOT NULL,
	"creator_id" uuid,
	"wallet" text NOT NULL,
	"network" text NOT NULL,
	"signature" text NOT NULL,
	"slot" bigint NOT NULL,
	"block_time" timestamp with time zone,
	"memo" text NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	CONSTRAINT "solana_attestations_signature_unique" UNIQUE("signature"),
	CONSTRAINT "solana_attestations_network" CHECK ("solana_attestations"."network" = 'devnet')
);
--> statement-breakpoint
CREATE TABLE "wallet_links" (
	"wallet" text PRIMARY KEY NOT NULL,
	"creator_id" uuid NOT NULL,
	"linked_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "payment_records" DROP CONSTRAINT "payment_records_status";--> statement-breakpoint
ALTER TABLE "auth_challenges" ADD COLUMN "purpose" text DEFAULT 'signin' NOT NULL;--> statement-breakpoint
ALTER TABLE "auth_challenges" ADD COLUMN "creator_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_records" ADD COLUMN "tx_signature" text;--> statement-breakpoint
ALTER TABLE "payment_records" ADD COLUMN "intent_id" uuid;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_listing_id_marketplace_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."marketplace_listings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_payer_id_creators_id_fk" FOREIGN KEY ("payer_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_payee_id_creators_id_fk" FOREIGN KEY ("payee_id") REFERENCES "public"."creators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "solana_attestations" ADD CONSTRAINT "solana_attestations_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "solana_attestations" ADD CONSTRAINT "solana_attestations_creator_id_creators_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."creators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_links" ADD CONSTRAINT "wallet_links_creator_id_creators_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payment_intents_idempotency_idx" ON "payment_intents" USING btree ("payer_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "payment_intents_status_idx" ON "payment_intents" USING btree ("status","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "solana_attestations_publication_idx" ON "solana_attestations" USING btree ("publication_id","network");--> statement-breakpoint
CREATE INDEX "wallet_links_creator_idx" ON "wallet_links" USING btree ("creator_id");--> statement-breakpoint
ALTER TABLE "auth_challenges" ADD CONSTRAINT "auth_challenges_creator_id_creators_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_records" ADD CONSTRAINT "payment_records_tx_signature_unique" UNIQUE("tx_signature");--> statement-breakpoint
ALTER TABLE "payment_records" ADD CONSTRAINT "payment_records_intent_id_unique" UNIQUE("intent_id");--> statement-breakpoint
ALTER TABLE "auth_challenges" ADD CONSTRAINT "auth_challenges_purpose" CHECK ("auth_challenges"."purpose" in ('signin', 'link'));--> statement-breakpoint
ALTER TABLE "payment_records" ADD CONSTRAINT "payment_records_confirmed_tx" CHECK (("payment_records"."status" = 'confirmed') = ("payment_records"."tx_signature" is not null));--> statement-breakpoint
ALTER TABLE "payment_records" ADD CONSTRAINT "payment_records_status" CHECK ("payment_records"."status" in ('simulated', 'confirmed'));--> statement-breakpoint
-- Custom: confirmed payment records stay immutable, including the transaction that carried them.
CREATE OR REPLACE FUNCTION foundry_payment_records_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment records are immutable: delete is not allowed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.creator_share_minor IS DISTINCT FROM OLD.creator_share_minor OR NEW.platform_share_minor IS DISTINCT FROM OLD.platform_share_minor
    OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.network IS DISTINCT FROM OLD.network OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.created_at IS DISTINCT FROM OLD.created_at OR NEW.tx_signature IS DISTINCT FROM OLD.tx_signature OR NEW.intent_id IS DISTINCT FROM OLD.intent_id
    OR (NEW.payer_id IS DISTINCT FROM OLD.payer_id AND NEW.payer_id IS NOT NULL)
    OR (NEW.payee_id IS DISTINCT FROM OLD.payee_id AND NEW.payee_id IS NOT NULL)
    OR (NEW.listing_id IS DISTINCT FROM OLD.listing_id AND NEW.listing_id IS NOT NULL)
    OR (NEW.application_id IS DISTINCT FROM OLD.application_id AND NEW.application_id IS NOT NULL) THEN
    RAISE EXCEPTION 'payment records are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
-- Custom: a wallet identifies exactly one account. It cannot be linked while it is another
-- account's own sign-in wallet, and an account cannot take a wallet that is linked elsewhere.
CREATE OR REPLACE FUNCTION foundry_wallet_links_guard() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM creators WHERE wallet_address = NEW.wallet) THEN
    RAISE EXCEPTION 'wallet % already identifies an account', NEW.wallet USING ERRCODE = 'unique_violation', CONSTRAINT = 'wallet_links_identity';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER wallet_links_guard BEFORE INSERT OR UPDATE ON wallet_links FOR EACH ROW EXECUTE FUNCTION foundry_wallet_links_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION foundry_creators_wallet_guard() RETURNS trigger AS $$
BEGIN
  IF (TG_OP = 'INSERT' OR NEW.wallet_address IS DISTINCT FROM OLD.wallet_address) AND EXISTS (SELECT 1 FROM wallet_links WHERE wallet = NEW.wallet_address) THEN
    RAISE EXCEPTION 'wallet % is linked to another account', NEW.wallet_address USING ERRCODE = 'unique_violation', CONSTRAINT = 'wallet_links_identity';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER creators_wallet_guard BEFORE INSERT OR UPDATE ON creators FOR EACH ROW EXECUTE FUNCTION foundry_creators_wallet_guard();
