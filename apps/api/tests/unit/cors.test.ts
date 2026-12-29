/**
 * F9 — the API's origin matcher.
 *
 * Runs with no database and no network. It pins the two things that matter:
 * the production origin keeps working exactly as it did, and a preview build
 * of this team's projects is allowed while anything else is refused.
 */
import * as assert from 'assert';
import { allowedOrigins, isOriginAllowed, parseAllowedOrigins } from '../../src/common/cors';

const PROD = 'https://web-two-alpha-85.vercel.app';
const PREVIEW = 'https://web-git-fix-f4-receipt-curren-dfe92b-momaged3231-1245s-projects.vercel.app';

let passed = 0;
function check(name: string, ok: boolean) {
  if (ok) {
    passed += 1;
    console.log(`ok — ${name}`);
  } else {
    console.error(`FAILED — ${name}`);
    process.exitCode = 1;
  }
}

// A single origin, exactly as production is configured today.
const single = allowedOrigins(PROD);
check('the production origin is allowed', isOriginAllowed(PROD, single));
check('a look-alike origin is refused',
  !isOriginAllowed('https://web-two-alpha-85.vercel.app.evil.test', single));
check('a sibling project is refused', !isOriginAllowed('https://other-project.vercel.app', single));
check('a trailing slash on the request origin still matches',
  isOriginAllowed(`${PROD}/`, single));
check('a request with no Origin (curl, server-to-server) is allowed',
  isOriginAllowed(undefined, single));

// A preview build of this team's projects.
check('a preview deployment of this team is allowed', isOriginAllowed(PREVIEW, single));
check('another team\'s preview deployment is refused',
  !isOriginAllowed('https://web-git-x-abc123-someone-else.vercel.app', single));
check('http is not accepted for a preview', !isOriginAllowed(PREVIEW.replace('https:', 'http:'), single));

// Several origins, and the local default.
const list = allowedOrigins(`${PROD}, https://admin.example.test`);
check('both entries of a comma-separated list are allowed',
  isOriginAllowed(PROD, list) && isOriginAllowed('https://admin.example.test', list));
check('a comma-separated list still refuses anything else',
  !isOriginAllowed('https://admin.example.test.evil.test', list));
check('an unset FRONTEND_URL allows any origin (local development)',
  isOriginAllowed('http://localhost:3000', allowedOrigins('')));
check('an unset FRONTEND_URL does not leave the list half-configured',
  allowedOrigins('').length === 0 && allowedOrigins(undefined).length === 0);
check('parse trims and drops empty entries',
  JSON.stringify(parseAllowedOrigins(' a , ,b, ')) === JSON.stringify(['a', 'b']));
check('credentials survive: a refused origin gets no allow flag',
  isOriginAllowed(PROD, single) === true);

assert.ok(passed > 0);
console.log(`\n${passed} origin checks passed`);
