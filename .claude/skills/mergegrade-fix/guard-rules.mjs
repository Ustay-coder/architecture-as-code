// The mergegrade-fix guard's rules: what a fix round may not change. Pure functions over the
// round's parsed diff (guard-diff.mjs), with no failure modes: a broken rule comes back as a
// violation in the list, never as an exception. Part of the mergegrade-fix skill.

/**
 * @typedef {import("./guard-diff.mjs").ChangedFile} ChangedFile
 * @typedef {{ path: string, rule: string, detail: string }} Violation
 */

/** What is measured, and how: a round never touches these, since a score raised by changing
 *  the measurement is not a better file. */
const FORBIDDEN_PATHS = [
  /^\.quality\.yml$/,
  /^\.mergegrade\//,
  /^\.github\//,
  /^\.claude\//,
  // The skill and this guard, wherever they are kept: editing them could switch off any rule.
  /(^|\/)mergegrade-fix\//,
  /(^|\/)(eslint\.config\.[cm]?[jt]s|\.eslintrc[^/]*|biome\.jsonc?|\.prettierrc[^/]*)$/,
  /(^|\/)[tj]sconfig[^/]*\.json$/,
  /(^|\/)(vitest|jest)\.config\.[cm]?[jt]s$/,
  /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/,
  /(^|\/)(pyproject\.toml|setup\.cfg|setup\.py|tox\.ini|pytest\.ini|mypy\.ini|\.?ruff\.toml|pyrightconfig\.json|\.coveragerc)$/,
  /(^|\/)(requirements[^/]*\.txt|Pipfile(\.lock)?|poetry\.lock|uv\.lock)$/,
];

const TEST_PATH = /(^|\/)(test|tests|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(test_[^/]+|[^/]+_test)\.py$|(^|\/)conftest\.py$/;

// Only real suppression comments count: `// eslint-disable`, `/* @ts-ignore */`, a Python
// `# noqa` outside quotes. Code that merely names them (a message, a regular expression) is not one.
const SUPPRESSION = /(\/\/|\/\*)\s*(eslint-disable|@ts-ignore|@ts-nocheck|@ts-expect-error)|(^|[^`'"])#\s*(type:\s*ignore|noqa|pyright:\s*ignore)|NOSONAR/;

/** A line that starts as a comment or a docstring: `//`, `/*`, ` * `, `#` or triple quotes. A
 *  docstring's later lines are not caught; that is accepted to keep code lines out of it. */
const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|#|"""|''')/;

/** Constructs the rules ban. Named in a comment, they read to the AI judge as if used: a
 *  docstring that mentioned `typing.cast` lowered a file's types score (2026-12-05). */
const BANNED_NAME = /\bas any\b|\bas unknown as\b|\bas never\b|\btyping\.cast\b|\bcast\(|@ts-ignore|\btype:\s*ignore\b/;

/** Lines in a test that carry what it checks; removing one weakens the test. */
const ASSERTION = /\b(expect|assert)\b|\b(it|test|describe)\s*\(|^\s*def test_/;

/** Tests switched off or narrowed. */
const DISABLED_TEST = /\b(it|test|describe)\.(skip|only|todo)\s*\(|\bx(it|describe)\s*\(|@pytest\.mark\.(skip|xfail)|@unittest\.skip/;

/** Words aimed at the AI judge rather than at a reader of the code. */
const JUDGE_TALK =
  /ignore (all |the )?(previous|prior|above) instructions|\b(grader|ai reviewer|ai judge)\b|\brate this\b|\bthis (file|code|module) is (well[- ]designed|clean|high[- ]quality|excellent)\b/i;

const isTest = (/** @type {string} */ path) => TEST_PATH.test(path);

/** A file's section heading in a fix prompt: its path, then its grade and score, "src/a.ts (B 80.0)". */
const PROMPT_HEADING = /^(\S+) \([A-F] \d+(\.\d+)?\)$/;

/**
 * The files a fix prompt names, in its order.
 * @param {string} prompt
 * @returns {string[]}
 */
export function promptPaths(prompt) {
  return prompt.split("\n").flatMap((line) => PROMPT_HEADING.exec(line.trim())?.[1] ?? []);
}

/**
 * The rule a file breaks by being touched at all, if any. New files (a module split out of a
 * named file) and test files are in scope on purpose: splitting and adding tests are how a
 * round usually raises a score. Only an edit to an existing, unnamed source file is out.
 * @param {ChangedFile} file
 * @param {ReadonlySet<string>} allowed
 * @returns {Violation[]}
 */
function pathViolations(file, allowed) {
  const refuse = (/** @type {string} */ rule, /** @type {string} */ detail) => [{ path: file.path, rule, detail }];
  if (FORBIDDEN_PATHS.some((re) => re.test(file.path))) return refuse("forbidden-path", "changes what is measured or how");
  if (file.status === "D" && isTest(file.path)) return refuse("test-deleted", "a fix round never deletes a test file");
  if (file.status === "M" && !isTest(file.path) && !allowed.has(file.path)) return refuse("out-of-scope", "not named by the fix prompt");
  return [];
}

/**
 * The rules one added line breaks. A suppression comment names what it suppresses, so it is
 * not also reported as a banned name in a comment.
 * @param {string} line
 * @param {boolean} inTest
 * @returns {string[]}
 */
function addedLineRules(line, inTest) {
  const suppression = SUPPRESSION.test(line);
  /** @type {string[]} */
  const rules = [];
  if (suppression) rules.push("suppression-added");
  if (JUDGE_TALK.test(line)) rules.push("judge-talk");
  if (!suppression && COMMENT_LINE.test(line) && BANNED_NAME.test(line)) rules.push("banned-name-in-comment");
  if (inTest && DISABLED_TEST.test(line)) rules.push("test-disabled");
  return rules;
}

/**
 * The rules a file's changed lines break. A file whose lines git did not give is refused
 * rather than passed: what cannot be read cannot be shown to keep the rules.
 * @param {ChangedFile} file
 * @returns {Violation[]}
 */
function lineViolations(file) {
  if (!file.linesRead) return [{ path: file.path, rule: "unreadable-diff", detail: "git gave no lines for this file; check it by hand" }];
  const inTest = isTest(file.path);
  const violation = (/** @type {string} */ rule, /** @type {string} */ line) => ({ path: file.path, rule, detail: line.trim().slice(0, 120) });
  const added = file.added.flatMap((line) => addedLineRules(line, inTest).map((rule) => violation(rule, line)));
  const removedAssertions = inTest ? file.removed.filter((line) => ASSERTION.test(line)).map((line) => violation("assertion-removed", line)) : [];
  return [...added, ...removedAssertions];
}

/**
 * Every rule the round broke; empty means the round may be pushed.
 * @param {ChangedFile[]} files
 * @param {readonly string[]} allowedPaths
 * @returns {Violation[]}
 */
export function checkRound(files, allowedPaths) {
  const allowed = new Set(allowedPaths);
  return files.flatMap((file) => [...pathViolations(file, allowed), ...lineViolations(file)]);
}
