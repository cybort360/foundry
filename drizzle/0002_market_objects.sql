CREATE TABLE "market_objects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"creator_id" uuid NOT NULL,
	"title" text NOT NULL,
	"definition" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "market_objects_title_length" CHECK (char_length("market_objects"."title") between 1 and 80)
);
--> statement-breakpoint
ALTER TABLE "market_objects" ADD CONSTRAINT "market_objects_creator_id_creators_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "market_objects_creator_idx" ON "market_objects" USING btree ("creator_id","updated_at" DESC NULLS LAST);