-- v0.5: publications may store specification v3 (declarative application runtime).
ALTER TABLE "publications" DROP CONSTRAINT "publications_spec_version_check";--> statement-breakpoint
ALTER TABLE "publications" ADD CONSTRAINT "publications_spec_version_check" CHECK ("publications"."spec_version" in (1, 2, 3));
