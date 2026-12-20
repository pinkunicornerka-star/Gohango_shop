// Applies database changes (supabase/migrations/*.sql) that haven't been applied yet, in order.
// Each file runs inside a transaction: if anything fails, nothing from that file is kept.
// Applied files are remembered in gh_meta.migrations, so running this again is safe.
//
//   DATABASE_URL=... node scripts/migrate.mjs            apply new migrations
//   DATABASE_URL=... node scripts/migrate.mjs --seed     also add the starting shop data (only missing rows)
//   DATABASE_URL=... node scripts/migrate.mjs --status   list what is applied / pending
//
// Use the Supabase "Session pooler" or direct connection string here.
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';

const url = process.env.DATABASE_URL;
if (!url) { console.error('DATABASE_URL is not set'); process.exit(1); }
const local = /@(localhost|127\.0\.0\.1)[:/]|host=\/tmp|@\//.test(url);
const client = new pg.Client({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false } });
const dir = new URL('../supabase/migrations/', import.meta.url);
const files = readdirSync(dir).filter(f => /^\d+_.+\.sql$/.test(f)).sort();
const args = new Set(process.argv.slice(2));

await client.connect();
try {
  await client.query(`create schema if not exists gh_meta;
    create table if not exists gh_meta.migrations (name text primary key, applied_at timestamptz not null default now());
    revoke all on schema gh_meta from public;`);
  const done = new Set((await client.query('select name from gh_meta.migrations')).rows.map(r => r.name));

  // the first migration may have been pasted into the Supabase SQL editor by hand → just record it
  if (!done.size && files[0]) {
    const exists = (await client.query(`select to_regclass('public.orders') is not null as x`)).rows[0].x;
    if (exists) { await client.query('insert into gh_meta.migrations(name) values ($1)', [files[0]]); done.add(files[0]); console.log('recorded (already in database):', files[0]); }
  }

  if (args.has('--status')) {
    files.forEach(f => console.log(done.has(f) ? 'applied ' : 'PENDING ', f));
  } else {
    let n = 0;
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = readFileSync(new URL(f, dir), 'utf8');
      if (/\bdrop\s+(table|column|schema)\b|\btruncate\b/i.test(sql.replace(/--.*$/gm, '')) && !args.has('--allow-destructive')) {
        throw new Error(`${f} contains DROP/TRUNCATE. Shop data could be lost. Review it and re-run with --allow-destructive only if you are sure.`);
      }
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into gh_meta.migrations(name) values ($1)', [f]);
        await client.query('commit');
        console.log('applied', f); n++;
      } catch (e) { await client.query('rollback'); throw new Error(`${f} failed, nothing from it was kept: ${e.message}`); }
    }
    if (!n) console.log('database is up to date');
    if (args.has('--seed')) {
      await client.query(readFileSync(new URL('../supabase/seed/seed.sql', import.meta.url), 'utf8'));
      console.log('starting data added (existing rows untouched)');
    }
  }
} finally {
  await client.end();
}
