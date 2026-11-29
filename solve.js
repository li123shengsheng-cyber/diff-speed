// solve.js — a fast drop-in for makefun-diff 1.0.0.
//
// run({ old, new }) returns make.fun's patch of the two texts, byte for byte
// what makefun-diff 1.0.0 returns. The rule it follows, in short:
//
//   * A text is cut into lines after every "\n" (a "\r" stays part of its
//     line, and a last line with no "\n" is a line too). Two lines match only
//     when they are the same code units, the "\n" or its absence included.
//   * The edit script keeps the longest common prefix of lines, then the
//     longest common suffix of what is left. Between them runs Myers's
//     greedy search: for each edit distance d and each diagonal k it keeps
//     the path that reaches furthest into the old text, and when a deletion
//     and an insertion reach the same point the deletion's path wins. A move
//     past the end of either text is never a candidate, no edge diagonal is
//     pruned, and every run of lines equal in both is followed as far as it
//     goes. The first path to reach both ends is the script.
//   * The patch starts with "makefun-diff/1 old=N new=M hunks=H deleted=D
//     inserted=I", then one hunk per group of change runs: "@ os ol ns nl"
//     followed by one line per covered line, "=" kept, "-" deleted, "+"
//     inserted, deletions before insertions in each run, up to 3 kept lines
//     before and after each run, and two runs at most 6 kept lines apart
//     sharing a hunk. A line that ends its text without a newline is written
//     with one and followed by a "%" line. Identical texts are the header
//     line alone.
//
// How this one is fast: the search runs over integer line ids — every
// distinct line is interned once, so the hot loop compares small integers
// instead of strings — and keeps one Int32Array row per edit distance, so a
// step costs a few array reads and no allocation. The search result is
// walked back from the stored rows to rebuild the script, and the patch is
// assembled with a single array join. Nothing here reads a clock, randomness
// or the environment, so two runs write byte-identical output.

/** Run kinds in the edit script, as small integers. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** Kept lines a hunk shows before and after each change run. */
const CONTEXT = 3;

/**
 * Marker for a diagonal no path reached: a huge positive value, so the
 * end-of-text guards reject it on their own — a deletion from it would need
 * an old line past the text's end, an insertion a new line past its end —
 * and no separate "is it reached" test is needed in the hot loop.
 */
const UNREACHED = 1000000000;

/**
 * Per-case interning state: one id counter shared by both texts, with a
 * table for lines that end with "\n" and one for the rare last line that
 * does not, because "abc" and "abc\n" are different lines.
 */
function newInternState() {
  return { withNewline: new Map(), bare: new Map(), next: 0 };
}

/**
 * A text's lines: the raw pieces split on "\n", their count, whether the
 * text ends in a newline, and the interned id of each line (which carries
 * the newline-or-not with it, so id equality is line equality). The lookup
 * is inline here, one Map read per line, so the hot loop never sees a
 * string comparison.
 */
function splitText(text, state) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const endsNewline = parts[last] === '';
  const count = endsNewline ? last : parts.length;
  const ids = new Int32Array(count);
  const table = state.withNewline;
  // Every line but a bare last one ends with "\n": intern those together.
  const lined = endsNewline ? count : count - 1;
  for (let i = 0; i < lined; i++) {
    const s = parts[i];
    let id = table.get(s);
    if (id === undefined) {
      id = state.next++;
      table.set(s, id);
    }
    ids[i] = id;
  }
  if (!endsNewline) {
    const s = parts[count - 1];
    let id = state.bare.get(s);
    if (id === undefined) {
      id = state.next++;
      state.bare.set(s, id);
    }
    ids[count - 1] = id;
  }
  return { parts, count, endsNewline, ids };
}

/**
 * The edit script of the middle slices a (old lines) into b (new lines),
 * as parallel arrays of run kinds and counts, in order. The forward search
 * stores one packed Int32Array row per edit distance d: row d holds, for
 * each diagonal k = -d, -d+2, ..., d, the furthest old position reached, at
 * index (k + d) / 2 + 1, with an UNREACHED slot on each side so a parent
 * read past either edge just finds "no path". The script is then rebuilt by
 * walking those rows back from the diagonal that reached both ends.
 */
function middleRuns(a, b) {
  const n = a.length;
  const m = b.length;
  const rows = [];
  const target = n - m; // the only diagonal that can reach both ends

  // d = 0: the snake from before the first line of each text.
  let row = new Int32Array(3);
  row[0] = UNREACHED;
  row[2] = UNREACHED;
  let x = -1;
  let y = -1;
  while (x + 1 < n && y + 1 < m && a[x + 1] === b[y + 1]) {
    x++;
    y++;
  }
  row[1] = x;
  rows.push(row);

  let foundD = -1;
  let foundK = 0;
  if (x === n - 1 && y === m - 1) {
    foundD = 0;
  } else {
    outer: for (let d = 1; d <= n + m; d++) {
      const prev = rows[d - 1];
      const cur = new Int32Array(d + 3);
      cur[0] = UNREACHED;
      cur[d + 2] = UNREACHED;
      rows.push(cur);
      // j counts the diagonals: k = 2j - d. The parents sit in prev at
      // index j (diagonal k - 1) and j + 1 (diagonal k + 1).
      for (let j = 0; j <= d; j++) {
        const k = 2 * j - d;
        const delParent = prev[j];
        const insParent = prev[j + 1];
        // A deletion is a candidate only while an old line is left to
        // delete (delParent + 1 < n); an insertion only while a new line
        // is left to insert (insParent - k < m). The deletion wins ties:
        // it is taken when it reaches at least as far into the old text
        // as the insertion.
        const delX = delParent + 1;
        if (delX < n && (insParent - k >= m || delX >= insParent)) {
          x = delX;
        } else if (insParent - k < m) {
          x = insParent;
        } else {
          cur[j + 1] = UNREACHED;
          continue;
        }
        // Follow the run of lines equal in both as far as it goes.
        y = x - k;
        while (x + 1 < n && y + 1 < m && a[x + 1] === b[y + 1]) {
          x++;
          y++;
        }
        cur[j + 1] = x;
        if (x === n - 1 && k === target) {
          foundD = d;
          foundK = k;
          break outer;
        }
      }
    }
  }
  if (foundD < 0) throw new Error('diff: the search ended without reaching both ends');

  // Walk back from (foundD, foundK): each step replays the choice the
  // forward search made at that diagonal, then the snake that followed it.
  const revKinds = [];
  const revCounts = [];
  x = n - 1;
  let k = foundK;
  let j = (foundK + foundD) / 2;
  for (let d = foundD; d >= 1; d--) {
    const prev = rows[d - 1];
    const delParent = prev[j];
    const insParent = prev[j + 1];
    const delX = delParent + 1;
    let isDelete;
    if (delX < n && (insParent - k >= m || delX >= insParent)) {
      isDelete = true;
    } else if (insParent - k < m) {
      isDelete = false;
    } else {
      throw new Error('diff: the walk-back lost the path');
    }
    const before = isDelete ? delX : insParent;
    const kept = x - before;
    if (kept > 0) {
      revKinds.push(KEEP);
      revCounts.push(kept);
    }
    if (isDelete) {
      revKinds.push(DELETE);
      revCounts.push(1);
      x = delParent;
      k--;
      j--;
    } else {
      revKinds.push(INSERT);
      revCounts.push(1);
      x = insParent;
      k++;
    }
  }
  // The d = 0 snake: whatever it kept, from before the first lines.
  const firstKept = x + 1;
  if (firstKept > 0) {
    revKinds.push(KEEP);
    revCounts.push(firstKept);
  }

  // Reverse into forward order, merging runs of the same kind that the
  // walk-back split (two deletions in a row with no kept line between).
  const kinds = [];
  const counts = [];
  for (let i = revKinds.length - 1; i >= 0; i--) {
    const kind = revKinds[i];
    const count = revCounts[i];
    if (kinds.length > 0 && kinds[kinds.length - 1] === kind) {
      counts[counts.length - 1] += count;
    } else {
      kinds.push(kind);
      counts.push(count);
    }
  }
  return { kinds, counts };
}

/** One patch line: its op, the line, a newline, and "%" when it had none. */
function patchLine(op, parts, index, count, endsNewline) {
  const line = parts[index];
  return index < count - 1 || endsNewline ? op + line + '\n' : op + line + '\n%\n';
}

/** make.fun's patch of input.old into input.new, as one string. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('diff: the input is { old, new }, two strings');
  }
  const state = newInternState();
  const oldText = splitText(input.old, state);
  const newText = splitText(input.new, state);
  const aIds = oldText.ids;
  const bIds = newText.ids;
  const n = oldText.count;
  const m = newText.count;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && aIds[prefix] === bIds[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && aIds[n - 1 - suffix] === bIds[m - 1 - suffix]) suffix++;

  // The full script: the kept prefix, the middle's runs, the kept suffix.
  const mid = middleRuns(aIds.subarray(prefix, n - suffix), bIds.subarray(prefix, m - suffix));
  const kinds = mid.kinds;
  const counts = mid.counts;
  if (suffix > 0) {
    if (kinds.length > 0 && kinds[kinds.length - 1] === KEEP) counts[counts.length - 1] += suffix;
    else {
      kinds.push(KEEP);
      counts.push(suffix);
    }
  }
  if (prefix > 0) {
    if (kinds.length > 0 && kinds[0] === KEEP) counts[0] += prefix;
    else {
      kinds.unshift(KEEP);
      counts.unshift(prefix);
    }
  }

  // The change runs: each a stretch of deletions and insertions between two
  // kept lines, at old line o and new line p.
  const changeOld = [];
  const changeNew = [];
  const changeDels = [];
  const changeIns = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (let r = 0; r < kinds.length; r++) {
    const kind = kinds[r];
    const count = counts[r];
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    const last = changeOld.length - 1;
    if (last < 0 || changeOld[last] + changeDels[last] !== o || changeNew[last] + changeIns[last] !== p) {
      changeOld.push(o);
      changeNew.push(p);
      changeDels.push(0);
      changeIns.push(0);
    }
    const at = changeOld.length - 1;
    if (kind === DELETE) {
      changeDels[at] += count;
      o += count;
      deleted += count;
    } else {
      changeIns[at] += count;
      p += count;
      inserted += count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunkFirst = [];
  const hunkLast = [];
  for (let c = 0; c < changeOld.length; c++) {
    const lastHunk = hunkLast.length - 1;
    if (lastHunk >= 0) {
      const prev = hunkLast[lastHunk];
      if (changeOld[c] - (changeOld[prev] + changeDels[prev]) <= 2 * CONTEXT) {
        hunkLast[lastHunk] = c;
        continue;
      }
    }
    hunkFirst.push(c);
    hunkLast.push(c);
  }

  const oldParts = oldText.parts;
  const newParts = newText.parts;
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunkFirst.length} deleted=${deleted} inserted=${inserted}\n`];
  for (let h = 0; h < hunkFirst.length; h++) {
    const first = hunkFirst[h];
    const last = hunkLast[h];
    const oldStart = Math.max(0, changeOld[first] - CONTEXT);
    const newStart = changeNew[first] - (changeOld[first] - oldStart);
    const after = Math.min(CONTEXT, n - (changeOld[last] + changeDels[last]));
    const oldEnd = changeOld[last] + changeDels[last] + after;
    const newEnd = changeNew[last] + changeIns[last] + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (let c = first; c <= last; c++) {
      for (; at < changeOld[c]; at++) out.push(patchLine('=', oldParts, at, n, oldText.endsNewline));
      for (let i = 0; i < changeDels[c]; i++) out.push(patchLine('-', oldParts, changeOld[c] + i, n, oldText.endsNewline));
      for (let i = 0; i < changeIns[c]; i++) out.push(patchLine('+', newParts, changeNew[c] + i, m, newText.endsNewline));
      at = changeOld[c] + changeDels[c];
    }
    for (; at < oldEnd; at++) out.push(patchLine('=', oldParts, at, n, oldText.endsNewline));
  }
  return out.join('');
}
