// Supabase runs pg_safeupdate for API calls: any DELETE or UPDATE without a WHERE clause fails
// ("DELETE requires a WHERE clause"). The local test database doesn't have that guard, so check the SQL here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '../../supabase/migrations');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();

// keep only the newest definition of each function (later migrations replace earlier ones)
function functionBodies() {
  const latest = new Map();
  for (const f of files) {
    const sql = fs.readFileSync(path.join(dir, f), 'utf8').replace(/--.*$/gm, '');
    const re = /create\s+or\s+replace\s+function\s+([\w.]+)\s*\([^]*?\$(\w*)\$([^]*?)\$\2\$/gi;
    let m; while ((m = re.exec(sql))) latest.set(m[1].toLowerCase(), { file: f, body: m[3] });
  }
  return latest;
}

test('every DELETE/UPDATE inside database functions has a WHERE (Supabase safeupdate)', () => {
  const bad = [];
  for (const [name, { file, body }] of functionBodies()) {
    for (const stmt of body.split(';')) {
      const s = stmt.replace(/\s+/g, ' ').trim();
      const dm = s.match(/\b(delete\s+from|update)\s+[\w.]+/i);
      if (!dm) continue;
      if (/^\s*(on\s+conflict|returning)/i.test(s.slice(dm.index + dm[0].length))) continue;
      if (/\bdo\s+update\b/i.test(s) && !/^(delete|update)\b/i.test(s.slice(s.search(/\b(delete|update)\b/i)))) continue;
      if (/\bon conflict\b[^]*\bdo update\b/i.test(s)) continue;          // upsert, not a bare UPDATE
      if (!/\bwhere\b/i.test(s.slice(dm.index))) bad.push(`${name} (${file}): ${s.slice(dm.index, dm.index + 70)}`);
    }
  }
  assert.deepEqual(bad, []);
});
