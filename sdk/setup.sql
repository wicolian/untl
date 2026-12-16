-- Run once as the database owner in the database with your approved view.
BEGIN;
CREATE SCHEMA untl;
REVOKE ALL ON SCHEMA untl FROM PUBLIC;
CREATE TABLE untl.feedback (
  delivery_id text PRIMARY KEY,
  payload jsonb NOT NULL CHECK (payload ? 'id' AND payload->>'id' = delivery_id),
  received_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
REVOKE ALL ON TABLE untl.feedback FROM PUBLIC;
COMMIT;

-- Grant only the approved columns and inbox access to an existing dedicated login.
-- Replace the example identifiers to match your view and login.
-- GRANT USAGE ON SCHEMA sales, untl TO untl_sync;
-- GRANT SELECT (id, company, stage) ON sales.opportunities TO untl_sync;
-- GRANT INSERT (delivery_id, payload), SELECT (delivery_id) ON untl.feedback TO untl_sync;
