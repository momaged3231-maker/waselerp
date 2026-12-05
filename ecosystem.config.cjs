/* WaselERP API — PM2 process file (VPS path)
 *   npm i -g pm2
 *   export DATABASE_URL="postgresql://..."   # WITHOUT ?sslmode=
 *   export FRONTEND_URL="https://web-xxx.vercel.app"
 *   pm2 start ecosystem.config.cjs && pm2 save && pm2 startup
 */
module.exports = {
  apps: [
    {
      name: 'wasel-api',
      script: 'apps/api/dist/main.js',
      instances: 1,
      autorestart: true,
      max_memory_restart: '600M',
      env: {
        NODE_ENV: 'production',
        PORT: 4000,
      },
    },
  ],
};
