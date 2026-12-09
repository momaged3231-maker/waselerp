/* Syncs the local `apps/api/.env` DATABASE_URL with the deployed API project. */
const fs = require('fs');
const path = require('path');

const token = fs.readFileSync(path.join(process.env.TEMP, 'opencode', 'vercel-token.txt'), 'utf8').trim();
const projectId = 'prj_xA2MESu8xsQbWJ4Ls6DAXsjquR6s';

(async () => {
  const response = await fetch(`https://api.vercel.com/v9/projects/${projectId}/env?decrypt=true`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) {
    console.error(`❌ Vercel replied ${response.status}`);
    process.exitCode = 1;
    return;
  }
  const data = await response.json();
  const entry = data.envs.find((e) => e.key === 'DATABASE_URL');
  if (!entry?.value) {
    console.error('❌ DATABASE_URL is not set on the API project');
    process.exitCode = 1;
    return;
  }

  const envFile = path.join(__dirname, '..', 'apps', 'api', '.env');
  const current = fs.readFileSync(envFile, 'utf8');
  const line = current.split(/\r?\n/).find((l) => /^\s*DATABASE_URL\s*=/.test(l));
  const currentValue = (line ?? '').replace(/^\s*DATABASE_URL\s*=\s*/, '');

  if (currentValue === entry.value) {
    console.log('✅ the local .env already matches the deployed API project');
    return;
  }
  const updated = current.replace(/^\s*DATABASE_URL\s*=.*$/m, `DATABASE_URL=${entry.value}`);
  fs.writeFileSync(envFile, updated, 'utf8');
  console.log('✅ the local .env DATABASE_URL now matches the deployed API project');
})();
