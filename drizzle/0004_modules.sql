CREATE TABLE "module_versions" (
	"id" uuid NOT NULL,
	"version" integer NOT NULL,
	"creator_id" uuid,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"definition" jsonb NOT NULL,
	"content_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "module_versions_id_version_pk" PRIMARY KEY("id","version"),
	CONSTRAINT "module_versions_version_positive" CHECK ("module_versions"."version" >= 1),
	CONSTRAINT "module_versions_kind" CHECK ("module_versions"."kind" in ('transform', 'object', 'fragment', 'layout')),
	CONSTRAINT "module_versions_title_length" CHECK (char_length("module_versions"."title") between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "module_versions" ADD CONSTRAINT "module_versions_creator_id_creators_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."creators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "module_versions_created_idx" ON "module_versions" USING btree ("created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "module_versions_creator_idx" ON "module_versions" USING btree ("creator_id");--> statement-breakpoint
-- Module versions are immutable (apps pin them). Only the creator link may be cleared when its
-- account is deleted; rows are never deleted or rewritten.
CREATE OR REPLACE FUNCTION foundry_module_versions_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'module versions are immutable: delete is not allowed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.version IS DISTINCT FROM OLD.version OR NEW.kind IS DISTINCT FROM OLD.kind
    OR NEW.title IS DISTINCT FROM OLD.title OR NEW.description IS DISTINCT FROM OLD.description OR NEW.definition IS DISTINCT FROM OLD.definition
    OR NEW.content_hash IS DISTINCT FROM OLD.content_hash OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (NEW.creator_id IS DISTINCT FROM OLD.creator_id AND NEW.creator_id IS NOT NULL) THEN
    RAISE EXCEPTION 'module versions are immutable: publish a new version instead' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER module_versions_immutable BEFORE UPDATE OR DELETE ON "module_versions" FOR EACH ROW EXECUTE FUNCTION foundry_module_versions_guard();
