// Test helper: a stand-in for Il Conto's pinned shape functions
// (`@ilconto/recipe-adapter`'s outlinePage, shapeJson, requestPattern,
// checkShape, checkFixture, Il Conto's ADR-1136), for the tests of the
// extension's own code around them: digits as 9, letters as a, and a check
// refusing other digits and anything seen. The real ones run through the
// pin in tests/runner-shape.test.mjs (synthetic only).
// SPDX-License-Identifier: AGPL-3.0-or-later

const maskText = (text) => text.replace(/[0-9]/g, '9').replace(/[A-Z]/g, 'A').replace(/[a-z]/g, 'a');

/** Each word or number of `text` that the mask replaced. */
const replaced = (text) => [...new Set((text.match(/[A-Za-z0-9][A-Za-z0-9._@-]*/g) || []).filter((w) => maskText(w) !== w))];

export const fakeShape = {
  calls: [],
  async outlinePage(html) {
    fakeShape.calls.push(['outlinePage', html.length]);
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/>([^<]+)</g, (all, inner) => `>${maskText(inner)}<`);
    return { text, seen: replaced(html.replace(/<[^>]*>/g, ' ')) };
  },
  async shapeJson(body) {
    fakeShape.calls.push(['shapeJson', body.length]);
    try {
      JSON.parse(body);
    } catch {
      return { text: `<not json, ${String(body.length).replace(/[0-9]/g, '9')} bytes>`, seen: [] };
    }
    const values = [];
    const walk = (v) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v !== null && typeof v === 'object') Object.values(v).forEach(walk);
      else if (typeof v === 'string' || typeof v === 'number') values.push(String(v));
    };
    walk(JSON.parse(body));
    return { text: body.replace(/"([^"]*)"\s*(?=[,}\]])/g, (all, v) => `"${maskText(v)}"`).replace(/\b\d+(\.\d+)?\b/g, (n) => n.replace(/[0-9]/g, '9')), seen: values };
  },
  async requestPattern(r) {
    const url = new URL(r.url);
    const path = url.pathname.split('/').map((s) => (/\d/.test(s) ? '{}' : s)).join('/');
    return { text: `${r.method} ${url.hostname}${path}${url.search ? `?${[...url.searchParams.keys()].join('&')}` : ''} [${(r.headerNames || []).join(', ')}]`, seen: url.pathname.split('/').filter((s) => /\d/.test(s)) };
  },
  async checkShape(shape, seen) {
    const leaks = [];
    const fields = [['outline', shape.outline], ...shape.answers.map((a, i) => [`answers[${i}]`, a]), ...shape.requests.map((r, i) => [`requests[${i}]`, r]), ...shape.notes.map((n, i) => [`notes[${i}]`, n])];
    for (const [field, text] of fields) {
      if (/[0-8]{2,}|[0-9]*[0-8][0-9]+/.test(text.replace(/9+/g, ''))) leaks.push({ field, rule: 'digits' });
      else if (seen.some((v) => v.length >= 4 && text.includes(v))) leaks.push({ field, rule: 'seen' });
    }
    return leaks;
  },
  async checkFixture(files, seen) {
    return files.filter((f) => seen.some((v) => v.length >= 4 && f.text.includes(v))).map((f) => ({ field: f.path, rule: 'seen' }));
  },
};

export { maskText };
