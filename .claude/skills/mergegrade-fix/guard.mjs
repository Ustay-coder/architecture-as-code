// MergeGrade fix-loop guard, version 1. Part of the mergegrade-fix skill that MergeGrade's setup
// pull request adds under .claude/skills/mergegrade-fix/.
//
// Checks one round of the loop before it is pushed: the diff since the round began must only
// improve the code the fix prompt names. It refuses changes to what is measured (settings,
// workflows, lint, type-checker, test-runner and package files), edits to files the prompt does
// not name, deleted or switched-off tests, removed assertions, suppression comments, comments
// that name a banned construct, and words aimed at the AI judge. Exit codes: 0 passed,
// 1 violations (undo them, do not push), 2 could not check (do not push either).
//
//   node .claude/skills/mergegrade-fix/guard.mjs --base <sha the round started from> --prompt <fix prompt file>
//
// No dependencies, so it runs anywhere Node 18+ does. The rules live in guard-rules.mjs and the
// diff parsing in guard-diff.mjs, both pure; this file wires in git and the file system.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { changedFiles } from "./guard-diff.mjs";
import { checkRound, promptPaths } from "./guard-rules.mjs";

export const EXIT_PASSED = 0;
export const EXIT_VIOLATIONS = 1;
export const EXIT_CANNOT_CHECK = 2;

/**
 * What the guard needs from the outside world, injected so tests run without git or files.
 * @typedef {object} GuardIo
 * @property {(args: string[]) => string} git
 * @property {(path: string) => string} readFile
 * @property {(line: string) => void} log
 */

/** A usage problem: the guard could not check the round, so it must not count as passed. */
export class GuardUsageError extends Error {}

/**
 * @param {readonly string[]} argv
 * @param {string} name
 */
function argValue(argv, name) {
  const i = argv.indexOf(`--${name}`);
  const value = i >= 0 ? argv[i + 1] : undefined;
  if (!value) throw new GuardUsageError(`missing --${name}`);
  return value;
}

/**
 * @param {readonly string[]} argv
 * @param {GuardIo} io
 */
function checkOnce(argv, io) {
  const base = argValue(argv, "base");
  const allowed = promptPaths(io.readFile(argValue(argv, "prompt")));
  // A prompt that names no file would make every edit out of scope: a wrong input, not a verdict.
  if (!allowed.length) throw new GuardUsageError("the fix prompt names no file");
  // -M so a module split out by renaming is checked under its new path.
  const files = changedFiles(io.git(["diff", "--name-status", "-M", base]), io.git(["diff", "--unified=0", "-M", base]));
  const violations = checkRound(files, allowed);
  for (const v of violations) io.log(`${v.rule}\t${v.path}\t${v.detail}`);
  io.log(violations.length ? `mergegrade-fix guard: ${violations.length} violation(s); do not push this round` : "mergegrade-fix guard: passed");
  return violations.length ? EXIT_VIOLATIONS : EXIT_PASSED;
}

/**
 * Runs the guard and returns the exit code; every failure becomes EXIT_CANNOT_CHECK.
 * @param {readonly string[]} argv
 * @param {GuardIo} io
 * @returns {number}
 */
export function runGuard(argv, io) {
  try {
    return checkOnce(argv, io);
  } catch (e) {
    io.log(`mergegrade-fix guard: cannot check this round: ${e instanceof Error ? e.message : String(e)}`);
    return EXIT_CANNOT_CHECK;
  }
}

/** @type {GuardIo} */
const realIo = {
  git: (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }),
  readFile: (path) => readFileSync(path, "utf8"),
  log: (line) => console.log(line),
};

// Run only as a command, so tests can import runGuard without touching git.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = runGuard(process.argv.slice(2), realIo);
