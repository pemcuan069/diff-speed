// diff-speed: a faster drop-in for makefun-diff 1.0.0.
//
// run(input) returns exactly what makefun-diff 1.0.0 returns for every
// input, byte for byte. The speed comes from three changes to the house
// baseline's search, none of which changes what it returns:
//   1. Lines are interned to integer ids once, so every line comparison
//      in the search is one integer compare, not a string compare.
//   2. The greedy Myers search runs on flat typed arrays, keeping only
//      the furthest point per diagonal — no object per path step, no
//      linked list of components.
//   3. The edit script is rebuilt by walking the recorded furthest
//      points backwards, applying the reference's own rule (the deletion
//      wins every tie, a move past either text's end is no candidate),
//      so the script it returns is the reference's script.
// The patch itself is built the way the reference builds it.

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
 * b[blo..bhi): [{ kind, count }], in order. The search is makefun-diff's
 * own greedy Myers search: for d = 0, 1, 2, ... and each diagonal
 * k = x - y, the furthest point a path of d edits reaches is one old line
 * past the furthest (d-1)-point on k - 1 (a deletion) or one new line past
 * the furthest (d-1)-point on k + 1 (an insertion), whichever lies further
 * into the old text, the deletion when both reach one point; a move past
 * the end of either text is no candidate; from that point the path follows
 * equal lines as far as they go. The first path to reach both ends is the
 * script, rebuilt here by walking the recorded furthest points backwards.
 */
function editRuns(a, b, alo, ahi, blo, bhi) {
  const n = ahi - alo;
  const m = bhi - blo;
  // The furthest x per diagonal, one slice per d: slice d lives at
  // [d*d, (d+1)*(d+1)) with diagonal k at d*d + (k + d); -1 is no path.
  let trace = new Int32Array(1 << 20);
  trace.fill(-1);
  const ensureTrace = (need) => {
    if (need <= trace.length) return;
    let size = trace.length;
    while (size < need) size *= 2;
    const grown = new Int32Array(size);
    grown.fill(-1);
    grown.set(trace);
    trace = grown;
  };
  const at = (d, k) => {
    if (k < -d || k > d) return -1;
    return trace[d * d + (k + d)];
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
    for (let k = -d; k <= d; k += 2) {
      const down = at(d - 1, k - 1);
      const right = at(d - 1, k + 1);
      const canRemove = down >= 0 && down < n;
      const canAdd = right >= 0 && right - k <= m;
      if (!canRemove && !canAdd) {
        trace[d * d + (k + d)] = -1;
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
      trace[d * d + (k + d)] = nx;
      if (nx >= n && y >= m) {
        D = d;
        break;
      }
    }
    if (D >= 0) break;
  }
  if (D < 0) throw new Error('makefun-diff: the search ended without reaching both ends');

  // Walk the winning path backwards from (n, m), diagonal n - m. The
  // snake of step d runs from the point right after its edit to the
  // recorded furthest point, so its length is read off the trace, never
  // re-scanned: the start of a snake is exactly where the edit put it.
  const rev = [];
  let cx = n;
  let ck = n - m;
  for (let d = D; d >= 1; d--) {
    const down = at(d - 1, ck - 1);
    const right = at(d - 1, ck + 1);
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
