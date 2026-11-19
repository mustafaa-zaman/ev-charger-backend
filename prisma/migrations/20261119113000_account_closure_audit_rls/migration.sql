-- A customer may write only their own account-closure audit evidence.
-- Other audit actions remain restricted to organization/platform contexts.
CREATE POLICY audit_logs_self_closure_insert ON audit_logs FOR INSERT
WITH CHECK (
  organization_id IS NULL
  AND actor_user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  AND action = 'ACCOUNT_CLOSURE_REQUESTED'
  AND resource_type = 'USER'
  AND resource_id = actor_user_id
);

-- Prisma INSERT ... RETURNING also requires a matching SELECT policy.
CREATE POLICY audit_logs_self_closure_select ON audit_logs FOR SELECT
USING (
  organization_id IS NULL
  AND actor_user_id = NULLIF(current_setting('app.user_id', true), '')::uuid
  AND action = 'ACCOUNT_CLOSURE_REQUESTED'
  AND resource_type = 'USER'
  AND resource_id = actor_user_id
);
