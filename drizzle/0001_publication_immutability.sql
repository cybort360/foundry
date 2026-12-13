-- Published versions are immutable. Only moderation status may change, and an attestation may be
-- recorded once. Rows are never deleted (moderation hides them instead). Enforced in the database
-- so no application bug or manual query can rewrite a published version.
CREATE OR REPLACE FUNCTION foundry_publications_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'publications are immutable: delete is not allowed (set status = ''removed'')' USING ERRCODE = 'restrict_violation';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.parent_id IS DISTINCT FROM OLD.parent_id
    OR NEW.creator_id IS DISTINCT FROM OLD.creator_id
    OR NEW.spec IS DISTINCT FROM OLD.spec
    OR NEW.spec_version IS DISTINCT FROM OLD.spec_version
    OR NEW.content_hash IS DISTINCT FROM OLD.content_hash
    OR NEW.title IS DISTINCT FROM OLD.title
    OR NEW.author IS DISTINCT FROM OLD.author
    OR NEW.description IS DISTINCT FROM OLD.description
    OR NEW.sources IS DISTINCT FROM OLD.sources
    OR NEW.imported_from IS DISTINCT FROM OLD.imported_from THEN
    RAISE EXCEPTION 'publications are immutable: only status and a first attestation may change' USING ERRCODE = 'restrict_violation';
  END IF;
  IF OLD.attestation IS NOT NULL AND NEW.attestation IS DISTINCT FROM OLD.attestation THEN
    RAISE EXCEPTION 'publication attestation is already recorded' USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER publications_immutable
  BEFORE UPDATE OR DELETE ON publications
  FOR EACH ROW EXECUTE FUNCTION foundry_publications_guard();
