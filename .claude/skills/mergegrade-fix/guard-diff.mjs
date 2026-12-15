// Reads a fix round's diff for the mergegrade-fix guard: `git diff --name-status` joined with
// `git diff --unified=0`. Pure parsing: git's output comes in as text and nothing here throws.
// What it cannot read is not skipped: a changed file whose lines were not found is marked
// `linesRead: false`, and the rules refuse it. Part of the mergegrade-fix skill.

/**
 * @typedef {object} ChangedFile
 * @property {"A" | "M" | "D" | "R"} status added, modified, deleted, renamed
 * @property {string} path the new path for a rename
 * @property {string[]} added lines the round added, without the leading +
 * @property {string[]} removed lines the round removed, without the leading -
 * @property {boolean} linesRead false when the diff had no section for this file
 */

/** A file's header in `git diff`, captured under its new path (the one name-status reports
 *  for a rename). git quotes paths with spaces; those do not match, and their file stays
 *  unread so the rules refuse it instead of passing it unchecked. */
const FILE_HEADER = /^diff --git a\/\S+ b\/(\S+)$/;

/**
 * Splits `git diff --unified=0` output into each file's added and removed lines. With no
 * context lines, every line after a file's header is a hunk header (@@), a +/- line or one of
 * git's notes ("\\ No newline", "Binary files"); only the +/- lines are kept.
 * @param {string} diff
 * @returns {Map<string, { added: string[], removed: string[] }>}
 */
export function parseUnifiedDiff(diff) {
  const byPath = new Map();
  /** @type {{ added: string[], removed: string[] } | undefined} */
  let current;
  for (const line of diff.split("\n")) {
    const header = FILE_HEADER.exec(line);
    if (header?.[1]) {
      current = { added: [], removed: [] };
      byPath.set(header[1], current);
      continue;
    }
    // "+++ b/x" and "--- a/x" name the file; they are not content lines.
    if (!current || line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) current.added.push(line.slice(1));
    else if (line.startsWith("-")) current.removed.push(line.slice(1));
  }
  return byPath;
}

/** @type {readonly ChangedFile["status"][]} */
const STATUSES = ["A", "M", "D", "R"];

/**
 * git's status letter; copies, type changes and anything unknown count as modifications,
 * the strictest reading.
 * @param {string} col
 * @returns {ChangedFile["status"]}
 */
const statusOf = (col) => STATUSES.find((s) => s === col.charAt(0)) ?? "M";

/**
 * One line of `git diff --name-status` as a file. A rename's line is "R100\told\tnew", so the
 * last column is the path in every case. A line with no tab is not name-status output at all
 * (a git error, say): it comes back unread under its own text, so the rules refuse it.
 * @param {string} line
 * @param {Map<string, { added: string[], removed: string[] }>} linesByPath
 * @returns {ChangedFile}
 */
function toChangedFile(line, linesByPath) {
  const columns = line.split("\t");
  if (columns.length < 2) return { status: "M", path: line.trim(), added: [], removed: [], linesRead: false };
  const path = columns.at(-1) ?? "";
  const status = statusOf(columns[0] ?? "M");
  const found = linesByPath.get(path);
  // A deleted file has no added lines to check, so a missing section is expected for it.
  return { status, path, added: found?.added ?? [], removed: found?.removed ?? [], linesRead: found !== undefined || status === "D" };
}

/**
 * Joins `git diff --name-status` with the parsed diff, one file per non-empty line.
 * @param {string} nameStatus
 * @param {string} diff
 * @returns {ChangedFile[]}
 */
export function changedFiles(nameStatus, diff) {
  const linesByPath = parseUnifiedDiff(diff);
  return nameStatus
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => toChangedFile(line, linesByPath));
}
