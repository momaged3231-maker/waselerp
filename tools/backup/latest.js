/*
 * Prints the name (without .dump) of the newest backup in storage.
 * Used by the daily workflow so the restore drill always proves the backup that
 * was just taken, instead of a name typed by hand.
 *
 *   node tools/backup/latest.js [--require-age-hours N]
 */
const { openStorage } = require('./storage');

(async () => {
  const index = process.argv.indexOf('--require-age-hours');
  const maxAgeHours = index === -1 ? null : Number(process.argv[index + 1]);
  const storage = openStorage(process.env.BACKUP_STORAGE ?? 'local');
  const items = await storage.list('');
  const dump = items.find((item) => item.key.endsWith('.dump'));
  if (!dump) {
    console.error('لا توجد نسخة احتياطية في التخزين');
    process.exit(1);
  }
  if (maxAgeHours != null && dump.updatedAt) {
    const ageHours = (Date.now() - new Date(dump.updatedAt).getTime()) / 3600000;
    if (ageHours > maxAgeHours) {
      console.error(`أحدث نسخة عمرها ${ageHours.toFixed(1)} ساعة (الحد ${maxAgeHours})`);
      process.exit(1);
    }
  }
  process.stdout.write(dump.key.replace(/\.dump$/, ''));
})().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
