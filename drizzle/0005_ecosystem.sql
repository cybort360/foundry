CREATE TABLE "application_versions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"application_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"publication_id" uuid NOT NULL,
	"notes" text NOT NULL,
	"summary" jsonb NOT NULL,
	"rolled_back_from" integer,
	"created_by" uuid,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "application_versions_publication_id_unique" UNIQUE("publication_id"),
	CONSTRAINT "application_versions_number_positive" CHECK ("application_versions"."number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"project_id" uuid,
	"owner_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"category" text NOT NULL,
	"tags" text[] NOT NULL,
	"sources" text[] NOT NULL,
	"visibility" text NOT NULL,
	"status" text NOT NULL,
	"remix_policy" text NOT NULL,
	"license" text NOT NULL,
	"latest_version" integer NOT NULL,
	"featured_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	CONSTRAINT "applications_slug_unique" UNIQUE("slug"),
	CONSTRAINT "applications_slug_format" CHECK ("applications"."slug" ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
	CONSTRAINT "applications_visibility" CHECK ("applications"."visibility" in ('public', 'unlisted')),
	CONSTRAINT "applications_status" CHECK ("applications"."status" in ('published', 'unpublished', 'removed')),
	CONSTRAINT "applications_remix_policy" CHECK ("applications"."remix_policy" in ('open', 'closed'))
);
--> statement-breakpoint
CREATE TABLE "collection_items" (
	"collection_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"added_at" timestamp with time zone NOT NULL,
	CONSTRAINT "collection_items_collection_id_application_id_pk" PRIMARY KEY("collection_id","application_id")
);
--> statement-breakpoint
CREATE TABLE "collections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"kind" text NOT NULL,
	"visibility" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "collections_kind" CHECK ("collections"."kind" in ('creator', 'staff')),
	CONSTRAINT "collections_visibility" CHECK ("collections"."visibility" in ('public', 'private'))
);
--> statement-breakpoint
CREATE TABLE "comments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"application_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"parent_id" uuid,
	"body" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "comments_body_length" CHECK (char_length("comments"."body") between 1 and 2000),
	CONSTRAINT "comments_status" CHECK ("comments"."status" in ('visible', 'removed'))
);
--> statement-breakpoint
CREATE TABLE "creator_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"handle" text NOT NULL,
	"headline" text NOT NULL,
	"website" text NOT NULL,
	"accepts_tips" boolean NOT NULL,
	"default_license" text NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "creator_profiles_handle_unique" UNIQUE("handle"),
	CONSTRAINT "creator_profiles_handle_format" CHECK ("creator_profiles"."handle" ~ '^[a-z0-9][a-z0-9-]{2,29}$'),
	CONSTRAINT "creator_profiles_headline_length" CHECK (char_length("creator_profiles"."headline") <= 120)
);
--> statement-breakpoint
CREATE TABLE "favourites" (
	"user_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "favourites_user_id_application_id_pk" PRIMARY KEY("user_id","application_id")
);
--> statement-breakpoint
CREATE TABLE "marketplace_listings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"seller_id" uuid NOT NULL,
	"item_type" text NOT NULL,
	"item_id" uuid NOT NULL,
	"title" text NOT NULL,
	"price_minor" integer NOT NULL,
	"currency" text NOT NULL,
	"network" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "marketplace_listings_item_type" CHECK ("marketplace_listings"."item_type" in ('template', 'component', 'market_object', 'module')),
	CONSTRAINT "marketplace_listings_price" CHECK ("marketplace_listings"."price_minor" > 0),
	CONSTRAINT "marketplace_listings_network" CHECK ("marketplace_listings"."network" = 'devnet'),
	CONSTRAINT "marketplace_listings_status" CHECK ("marketplace_listings"."status" in ('active', 'paused'))
);
--> statement-breakpoint
CREATE TABLE "moderation_reports" (
	"id" uuid PRIMARY KEY NOT NULL,
	"target_type" text NOT NULL,
	"target_id" uuid NOT NULL,
	"reporter_id" uuid,
	"reason" text NOT NULL,
	"details" text NOT NULL,
	"status" text NOT NULL,
	"resolved_by" uuid,
	"resolution" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "moderation_reports_target" CHECK ("moderation_reports"."target_type" in ('application', 'comment', 'review', 'user')),
	CONSTRAINT "moderation_reports_reason" CHECK ("moderation_reports"."reason" in ('spam', 'abuse', 'misleading', 'copyright', 'malicious', 'other')),
	CONSTRAINT "moderation_reports_status" CHECK ("moderation_reports"."status" in ('open', 'actioned', 'dismissed'))
);
--> statement-breakpoint
CREATE TABLE "payment_records" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"listing_id" uuid,
	"application_id" uuid,
	"payer_id" uuid,
	"payee_id" uuid,
	"amount_minor" integer NOT NULL,
	"creator_share_minor" integer NOT NULL,
	"platform_share_minor" integer NOT NULL,
	"currency" text NOT NULL,
	"network" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payment_records_kind" CHECK ("payment_records"."kind" in ('purchase', 'tip')),
	CONSTRAINT "payment_records_split" CHECK ("payment_records"."creator_share_minor" + "payment_records"."platform_share_minor" = "payment_records"."amount_minor"),
	CONSTRAINT "payment_records_network" CHECK ("payment_records"."network" = 'devnet'),
	CONSTRAINT "payment_records_status" CHECK ("payment_records"."status" = 'simulated')
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"title" text NOT NULL,
	"application_id" uuid,
	"archived" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "remixes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"source_application_id" uuid NOT NULL,
	"source_version" integer NOT NULL,
	"source_publication_id" uuid NOT NULL,
	"source_creator_id" uuid,
	"license" text NOT NULL,
	"project_id" uuid,
	"application_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reusable_components" (
	"id" uuid PRIMARY KEY NOT NULL,
	"creator_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"definition" jsonb NOT NULL,
	"visibility" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "reusable_components_title_length" CHECK (char_length("reusable_components"."title") between 1 and 60),
	CONSTRAINT "reusable_components_visibility" CHECK ("reusable_components"."visibility" in ('private', 'public'))
);
--> statement-breakpoint
CREATE TABLE "reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"application_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"rating" smallint NOT NULL,
	"body" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "reviews_rating_range" CHECK ("reviews"."rating" between 1 and 5),
	CONSTRAINT "reviews_body_length" CHECK (char_length("reviews"."body") <= 2000),
	CONSTRAINT "reviews_status" CHECK ("reviews"."status" in ('visible', 'removed'))
);
--> statement-breakpoint
CREATE TABLE "usage_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"application_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"kind" text NOT NULL,
	"user_id" uuid,
	"visitor" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "usage_events_kind" CHECK ("usage_events"."kind" in ('view', 'run', 'remix', 'favourite'))
);
--> statement-breakpoint
CREATE TABLE "workspace_members" (
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "workspace_members_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id"),
	CONSTRAINT "workspace_members_role" CHECK ("workspace_members"."role" in ('owner', 'editor', 'viewer'))
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"personal" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "workspaces_name_length" CHECK (char_length("workspaces"."name") between 1 and 60)
);
--> statement-breakpoint
ALTER TABLE "creators" ADD COLUMN "status" text DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "drafts" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "drafts" ADD COLUMN "revision" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "market_objects" ADD COLUMN "visibility" text DEFAULT 'private' NOT NULL;--> statement-breakpoint
ALTER TABLE "application_versions" ADD CONSTRAINT "application_versions_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_versions" ADD CONSTRAINT "application_versions_publication_id_publications_id_fk" FOREIGN KEY ("publication_id") REFERENCES "public"."publications"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "application_versions" ADD CONSTRAINT "application_versions_created_by_creators_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."creators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_owner_id_creators_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."creators"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collections" ADD CONSTRAINT "collections_owner_id_creators_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_user_id_creators_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_parent_id_comments_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."comments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_profiles" ADD CONSTRAINT "creator_profiles_user_id_creators_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "favourites" ADD CONSTRAINT "favourites_user_id_creators_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "favourites" ADD CONSTRAINT "favourites_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketplace_listings" ADD CONSTRAINT "marketplace_listings_seller_id_creators_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_reports" ADD CONSTRAINT "moderation_reports_reporter_id_creators_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."creators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_reports" ADD CONSTRAINT "moderation_reports_resolved_by_creators_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."creators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_records" ADD CONSTRAINT "payment_records_listing_id_marketplace_listings_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."marketplace_listings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_records" ADD CONSTRAINT "payment_records_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_records" ADD CONSTRAINT "payment_records_payer_id_creators_id_fk" FOREIGN KEY ("payer_id") REFERENCES "public"."creators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_records" ADD CONSTRAINT "payment_records_payee_id_creators_id_fk" FOREIGN KEY ("payee_id") REFERENCES "public"."creators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_owner_id_creators_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remixes" ADD CONSTRAINT "remixes_source_application_id_applications_id_fk" FOREIGN KEY ("source_application_id") REFERENCES "public"."applications"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remixes" ADD CONSTRAINT "remixes_source_publication_id_publications_id_fk" FOREIGN KEY ("source_publication_id") REFERENCES "public"."publications"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remixes" ADD CONSTRAINT "remixes_source_creator_id_creators_id_fk" FOREIGN KEY ("source_creator_id") REFERENCES "public"."creators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remixes" ADD CONSTRAINT "remixes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remixes" ADD CONSTRAINT "remixes_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remixes" ADD CONSTRAINT "remixes_created_by_creators_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."creators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reusable_components" ADD CONSTRAINT "reusable_components_creator_id_creators_id_fk" FOREIGN KEY ("creator_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_user_id_creators_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_events" ADD CONSTRAINT "usage_events_user_id_creators_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."creators"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_user_id_creators_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_owner_id_creators_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."creators"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "application_versions_number_idx" ON "application_versions" USING btree ("application_id","number");--> statement-breakpoint
CREATE INDEX "applications_owner_idx" ON "applications" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "applications_listing_idx" ON "applications" USING btree ("status","visibility","published_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "applications_category_idx" ON "applications" USING btree ("category");--> statement-breakpoint
CREATE INDEX "collections_owner_idx" ON "collections" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "comments_application_idx" ON "comments" USING btree ("application_id","created_at");--> statement-breakpoint
CREATE INDEX "favourites_application_idx" ON "favourites" USING btree ("application_id");--> statement-breakpoint
CREATE UNIQUE INDEX "marketplace_listings_item_idx" ON "marketplace_listings" USING btree ("item_type","item_id");--> statement-breakpoint
CREATE INDEX "moderation_reports_status_idx" ON "moderation_reports" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "payment_records_payee_idx" ON "payment_records" USING btree ("payee_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "payment_records_payer_idx" ON "payment_records" USING btree ("payer_id");--> statement-breakpoint
CREATE INDEX "projects_workspace_idx" ON "projects" USING btree ("workspace_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "projects_owner_idx" ON "projects" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "remixes_source_idx" ON "remixes" USING btree ("source_application_id");--> statement-breakpoint
CREATE INDEX "remixes_application_idx" ON "remixes" USING btree ("application_id");--> statement-breakpoint
CREATE INDEX "remixes_project_idx" ON "remixes" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "reusable_components_creator_idx" ON "reusable_components" USING btree ("creator_id");--> statement-breakpoint
CREATE UNIQUE INDEX "reviews_one_per_user_idx" ON "reviews" USING btree ("application_id","user_id");--> statement-breakpoint
CREATE INDEX "usage_events_application_idx" ON "usage_events" USING btree ("application_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "usage_events_user_idx" ON "usage_events" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "workspace_members_user_idx" ON "workspace_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "workspaces_owner_idx" ON "workspaces" USING btree ("owner_id");--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drafts" ADD CONSTRAINT "drafts_project_id_unique" UNIQUE("project_id");--> statement-breakpoint
ALTER TABLE "creators" ADD CONSTRAINT "creators_status_check" CHECK ("creators"."status" in ('active', 'suspended', 'deleted'));--> statement-breakpoint
-- Application versions are immutable: a new version is a new row, and rollback publishes a new
-- version. Only the author link may be cleared when that account is deleted.
CREATE OR REPLACE FUNCTION foundry_application_versions_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'application versions are immutable: delete is not allowed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.application_id IS DISTINCT FROM OLD.application_id OR NEW.number IS DISTINCT FROM OLD.number
    OR NEW.publication_id IS DISTINCT FROM OLD.publication_id OR NEW.notes IS DISTINCT FROM OLD.notes OR NEW.summary IS DISTINCT FROM OLD.summary
    OR NEW.rolled_back_from IS DISTINCT FROM OLD.rolled_back_from OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR (NEW.created_by IS DISTINCT FROM OLD.created_by AND NEW.created_by IS NOT NULL) THEN
    RAISE EXCEPTION 'application versions are immutable' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER application_versions_immutable BEFORE UPDATE OR DELETE ON "application_versions"
  FOR EACH ROW EXECUTE FUNCTION foundry_application_versions_guard();
--> statement-breakpoint
-- Payment records are an append-only ledger. Only party links may be cleared on account deletion.
CREATE OR REPLACE FUNCTION foundry_payment_records_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'payment records are immutable: delete is not allowed' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.amount_minor IS DISTINCT FROM OLD.amount_minor
    OR NEW.creator_share_minor IS DISTINCT FROM OLD.creator_share_minor OR NEW.platform_share_minor IS DISTINCT FROM OLD.platform_share_minor
    OR NEW.currency IS DISTINCT FROM OLD.currency OR NEW.network IS DISTINCT FROM OLD.network OR NEW.status IS DISTINCT FROM OLD.status
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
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
CREATE TRIGGER payment_records_immutable BEFORE UPDATE OR DELETE ON "payment_records"
  FOR EACH ROW EXECUTE FUNCTION foundry_payment_records_guard();
