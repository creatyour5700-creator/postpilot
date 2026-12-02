import { DatabaseSync } from 'node:sqlite';
const d = new DatabaseSync('data/app.db');
const type = process.argv[2];
const rows = type
  ? d.prepare('SELECT id,type,status,error,log,result FROM jobs WHERE type = ? ORDER BY id DESC LIMIT 1').all(type)
  : d.prepare('SELECT id,type,status,error,log,result FROM jobs ORDER BY id DESC LIMIT 1').all();
for (const r of rows) {
  console.log(`#${r.id} ${r.type} ${r.status} ${r.error || ''}`);
  console.log(r.log || '');
  if (r.result) console.log('RESULT', String(r.result).slice(0, 400));
}
