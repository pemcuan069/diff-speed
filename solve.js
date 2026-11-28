// diff-speed v2: faster drop-in for makefun-diff 1.0.0.
//
// Same output as makefun-diff 1.0.0, byte for byte. Speed changes vs v1:
//   1. The Myers trace starts tiny (256 entries) and grows by doubling,
//      filling only the new part with -1. v1 allocated and filled 1M
//      entries on every call, even when the edit distance was small.
//   2. The diagonal lookups in the hot loops are inlined with the edge
//      cases folded in (k == -d means no deletion, k == d means no
//      insertion), so there is no helper call and no bounds check per step.

/** The patch's first word. */
const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/** The op of a kept, a deleted and an inserted line, as the patch writes them. */
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/**
 * A text's lines, each with its "\n" (the last one without, when the text
 * does not end in one), and the same lines as integer ids from one shared
 * intern table, so equal lines in both texts share one id.
 */
function tokenize(text, intern) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const count = parts.length - (parts[last] === '' ? 1 : 0);
  const lines = new Array(count);
  const ids = new Int32Array(count);
  let n = 0;
  for (let i = 0; i < last; i++) {
    const line = `${parts[i]}\n`;
    lines[n] = line;
    let id = intern.get(line);
    if (id === undefined) {
      id = intern.size;
      intern.set(line, id);
    }
    ids[n] = id;
    n++;
  }
  if (parts[last] !== '') {
    const line = parts[last];
    lines[n] = line;
    let id = intern.get(line);
    if (id === undefined) {
      id = intern.size;
      intern.set(line, id);
    }
    ids[n] = id;
  }
  return { lines, ids };
}

/**
 * The runs of the edit script of the middle slices a[alo..ahi) into
 * b[blo..bhi): [{ kind, count }], in order. Greedy Myers search, same
 * rule as makefun-diff: the deletion wins every tie, a move past either
 * text's end is no candidate.
 */
function editRuns(a, b, alo, ahi, blo, bhi) {
  const n = ahi - alo;
  const m = bhi - blo;
  // Furthest x per diagonal, one slice per d: slice d lives at
  // [d*d, (d+1)*(d+1)) with diagonal k at d*d + (k + d); -1 is no path.
  // Starts small; grows by doubling, filling only the new part.
  let trace = new Int32Array(256);
  trace.fill(-1);
  const ensureTrace = (need) => {
    if (need <= trace.length) return;
    let size = trace.length;
    while (size < need) size *= 2;
    const grown = new Int32Array(size);
    grown.fill(-1, trace.length);
    grown.set(trace);
    trace = grown;
  };

  // d = 0: the path on diagonal 0, following equal lines as far as they go.
  let x = 0;
  while (x < n && x < m && a[alo + x] === b[blo + x]) x++;
  trace[0] = x;
  if (x >= n && x >= m) return x > 0 ? [{ kind: KEEP, count: x }] : [];

  const maxEdit = n + m;
  let D = -1;
  for (let d = 1; d <= maxEdit; d++) {
    ensureTrace((d + 1) * (d + 1));
    const prevBase = (d - 1) * (d - 1);
    const prevD = d - 1;
    const curBase = d * d;
    for (let k = -d; k <= d; k += 2) {
      // down = furthest x on diagonal k-1 at d-1 (a deletion);
      // right = furthest x on diagonal k+1 at d-1 (an insertion).
      // k == -d has no k-1, k == d has no k+1.
      const down = k === -d ? -1 : trace[prevBase + (k - 1 + prevD)];
      const right = k === d ? -1 : trace[prevBase + (k + 1 + prevD)];
      const canRemove = down >= 0 && down < n;
      const canAdd = right >= 0 && right - k <= m;
      if (!canRemove && !canAdd) {
        trace[curBase + (k + d)] = -1;
        continue;
      }
      let nx;
      if (!canRemove) nx = right;
      else if (!canAdd) nx = down + 1;
      else nx = down + 1 >= right ? down + 1 : right;
      let y = nx - k;
      while (nx < n && y < m && a[alo + nx] === b[blo + y]) {
        nx++;
        y++;
      }
      trace[curBase + (k + d)] = nx;
      if (nx >= n && y >= m) {
        D = d;
        break;
      }
    }
    if (D >= 0) break;
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the winning path backwards from (n, m), diagonal n - m.
  const rev = [];
  let cx = n;
  let ck = n - m;
  for (let d = D; d >= 1; d--) {
    const prevBase = (d - 1) * (d - 1);
    const prevD = d - 1;
    const down = ck - 1 < -prevD ? -1 : trace[prevBase + (ck - 1 + prevD)];
    const right = ck + 1 > prevD ? -1 : trace[prevBase + (ck + 1 + prevD)];
    const canRemove = down >= 0 && down < n;
    const canAdd = right >= 0 && right - ck <= m;
    let isDel;
    if (!canRemove) isDel = false;
    else if (!canAdd) isDel = true;
    else isDel = down + 1 >= right;
    const xEdit = isDel ? down + 1 : right;
    const keep = cx - xEdit;
    if (keep > 0) rev.push({ kind: KEEP, count: keep });
    rev.push({ kind: isDel ? DELETE : INSERT, count: 1 });
    if (isDel) {
      ck = ck - 1;
      cx = down;
    } else {
      ck = ck + 1;
      cx = right;
    }
  }
  if (cx > 0) rev.push({ kind: KEEP, count: cx });
  const runs = [];
  for (let i = rev.length - 1; i >= 0; i--) {
    const r = rev[i];
    const last = runs.length > 0 ? runs[runs.length - 1] : undefined;
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a line of its own when it had none. */
function written(op, line) {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** make.fun's own patch of input.old into input.new (the header). */
export function diffPatch(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const intern = new Map();
  const { lines: a, ids: ai } = tokenize(input.old, intern);
  const { lines: b, ids: bi } = tokenize(input.new, intern);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && ai[prefix] === bi[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && ai[n - 1 - suffix] === bi[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  runs.push(...editRuns(ai, bi, prefix, n - suffix, prefix, m - suffix));
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes.at(-1);
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks.at(-1);
    const prev = h?.at(-1);
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h.at(-1);
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written(KEEP, a[at]));
      for (let i = 0; i < c.dels; i++) out.push(written(DELETE, a[c.o + i]));
      for (let i = 0; i < c.ins; i++) out.push(written(INSERT, b[c.p + i]));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written(KEEP, a[at]));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  return diffPatch(input);
}
