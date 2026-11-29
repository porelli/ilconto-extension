// SPDX-License-Identifier: AGPL-3.0-or-later
// The usability run's results as tables (tests/browser/usability/run.mjs):
// the tasks per browser (clicks, fields, keys, seconds) and per surface
// what the audit found (axe rules, small targets, unseen focus, sideways
// scrolling).
//
//   node tests/browser/usability/report.mjs [out-dir]

import fs from 'node:fs';
import path from 'node:path';

const OUT = path.resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) || 'usability-results');
const runs = ['chromium', 'firefox'].map((b) => path.join(OUT, `${b}.json`)).filter((f) => fs.existsSync(f)).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));

const lines = [];
lines.push('| Task | Surface | ' + runs.map((r) => `${r.browser} clicks / fields / keys | ${r.browser} s`).join(' | ') + ' |');
lines.push('|---|---|' + runs.map(() => '---|---').join('|') + '|');
const ids = [...new Set(runs.flatMap((r) => r.tasks.map((t) => t.id)))];
for (const id of ids) {
  const first = runs.map((r) => r.tasks.find((t) => t.id === id)).find(Boolean);
  const cells = runs.map((r) => {
    const t = r.tasks.find((x) => x.id === id);
    if (!t) return ' | ';
    return `${t.clicks} / ${t.fields} / ${t.keys}${t.error ? ' (failed)' : ''} | ${t.seconds}`;
  });
  lines.push(`| ${id} ${first.title} | ${first.surface} | ${cells.join(' | ')} |`);
}
lines.push('');
for (const r of runs) {
  lines.push(`### ${r.browser}`);
  lines.push('');
  lines.push('| Surface | axe | targets < 24 px | focus not seen / reached | sideways px |');
  lines.push('|---|---|---|---|---|');
  for (const s of r.surfaces) {
    const axe = s.axe.map((v) => `${v.id} (${v.count})`).join(', ') || 'none';
    lines.push(`| ${s.name} (${s.width}x${s.height}) | ${axe} | ${s.small.length} | ${s.focusUnseen.length} / ${s.focusReached} | ${s.sideways} |`);
  }
  lines.push('');
  for (const t of r.tasks.filter((x) => x.error)) lines.push(`- ${t.id} failed: ${t.error.split('\n')[0]}`);
  lines.push('');
}
console.log(lines.join('\n'));
if (process.argv.includes('--detail')) {
  for (const r of runs) {
    for (const s of r.surfaces) {
      if (s.axe.length || s.small.length || s.focusUnseen.length || s.sideways) {
        console.log(`\n## ${r.browser} ${s.name}`);
        for (const v of s.axe) console.log(`  axe ${v.id} [${v.impact}] ${v.help}\n    ${v.nodes.join('\n    ')}`);
        if (s.small.length) console.log(`  small: ${s.small.map((x) => `${x.what} ${x.w}x${x.h}`).join('; ')}`);
        if (s.focusUnseen.length) console.log(`  focus unseen: ${s.focusUnseen.join('; ')}`);
      }
    }
    for (const m of r.messages) console.log(`  message [${m.where}]: ${m.text}`);
  }
}
