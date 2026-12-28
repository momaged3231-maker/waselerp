-- F8 — a password change (or a role change that takes a permission away) must
-- end the sessions that were opened with the old rights.
--
-- Tokens are stateless: an access token lives 15 minutes and a refresh token
-- seven days, and nothing recorded which sessions existed. So a password
-- change left every other device signed in, and a demoted user kept the
-- permission list their token was signed with.
--
-- Each account now carries a version. A token names the version it was signed
-- with; the guard compares it with the row it already loads on every request
-- and refuses a token that is behind. Bumping the column therefore ends every
-- session at once, on the next request, with no revocation table to sweep.
ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN users.token_version IS
  'F8 — bumped when the password changes or a role change removes a permission; tokens signed with an older version are refused.';

-- The platform administrator's own password has the same problem: one account,
-- one console, sessions on any device. Same column, same rule.
ALTER TABLE platform.platform_users ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN platform.platform_users.token_version IS
  'F8 — bumped when the platform administrator changes their password; tokens signed with an older version are refused.';
