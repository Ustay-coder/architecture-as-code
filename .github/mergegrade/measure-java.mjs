// MergeGrade measurement for Java, version 1. measure.mjs loads it when the setup pull request
// committed it, which it does for Maven and Gradle projects only.
//
// Compiles the code and its tests (javac through the project's own Maven or Gradle, the wrapper
// when there is one) and counts the errors, then runs the tests with the JaCoCo agent and adds up
// every module's line and branch counters. JaCoCo is added from the command line (Maven) or an init
// script (Gradle, jacoco.gradle next to this file), so the project's build files are not changed;
// a report the project already writes at the same path is read the same way. Test failures do not
// stop the report: they are reported as testsPassed false, as for the other languages.
//
// It takes measure.mjs's `system` object, plus `findFiles` for the reports, so it can be tested
// without running anything.
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

const JACOCO = "0.8.16";
const COMPILE_TIMEOUT_MS = 10 * 60 * 1000;
const TEST_TIMEOUT_MS = 20 * 60 * 1000;
const GRADLE_INIT = fileURLToPath(new URL("./jacoco.gradle", import.meta.url));

/**
 * @typedef {import("./measure.mjs").System & { findFiles?: (pattern: RegExp) => string[] }} JavaSystem
 * @typedef {import("./measure.mjs").Coverage} Coverage
 * @typedef {import("./measure.mjs").Typecheck} Typecheck
 * @typedef {import("./measure.mjs").CommandResult} CommandResult
 * @typedef {"maven" | "gradle"} Build
 * @typedef {{ runner: Build, testFiles: number | null, coverage: Coverage, typecheck: Typecheck }} JavaResult
 * @typedef {{ line: { covered: number, total: number } | null, branch: { covered: number, total: number } | null }} Counters
 */

// ── Repository facts: the build tool and the test files ──
const GRADLE_FILES = ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"];
/** The analyzer's Java test files (mergegrade-analyzer src/tests.mjs): Maven's test folder and
 *  JUnit's naming conventions, outside build output. */
const JAVA_TEST = /(^|\/)src\/test\/.+\.java$|(Test|Tests|IT)\.java$/;
const BUILD_OUTPUT = /(^|\/)(target|build|\.[^/]+)\//;
/** Coverage reports this script asks for: Maven's per-module report, Gradle's per-project one. */
const REPORT = /(^|\/)(target\/site\/jacoco\/jacoco\.xml|build\/reports\/jacoco\/test\/jacocoTestReport\.xml)$/;
/** JUnit's XML results, which Maven's surefire and Gradle both write. */
const TEST_RESULT = /(^|\/)(target\/surefire-reports|build\/test-results\/test)\/TEST-[^/]+\.xml$/;
/** Checks that often fail outside the project's own CI and say nothing about coverage. */
const MAVEN_SKIPS = ["enforcer", "checkstyle", "spotbugs", "pmd", "rat", "license", "gpg"].map((p) => `-D${p}.skip=true`);

/** Maven when there is a pom.xml, else Gradle when there is a Gradle build, else null.
 *  @param {JavaSystem} sys @returns {Build | null} */
export function detectBuild(sys) {
  if (sys.exists("pom.xml")) return "maven";
  return GRADLE_FILES.some((f) => sys.exists(f)) ? "gradle" : null;
}

/** Java test files among the tracked files, or null without git. @param {string[] | null} files */
export function javaTestCount(files) {
  if (files === null) return null;
  return files.filter((f) => JAVA_TEST.test(f) && !BUILD_OUTPUT.test(f)).length;
}

/** The project's wrapper when it has one, else the installed tool, as a shell command.
 *  @param {JavaSystem} sys @param {Build} build */
function buildCommand(sys, build) {
  if (build === "maven") return sys.exists("mvnw") ? "sh ./mvnw" : "mvn";
  return sys.exists("gradlew") ? "sh ./gradlew" : "gradle";
}

/** Runs a build through the shell so that Gradle's errors, which go to stderr, are counted too.
 *  The command and its arguments are fixed strings from this file, never repository content.
 *  @param {JavaSystem} sys @param {string} command @param {string[]} args @param {number} timeout */
function runBuild(sys, command, args, timeout) {
  return sys.run("sh", ["-c", `${command} ${args.join(" ")} 2>&1`], timeout);
}

// ── Compile check: javac's errors, from Maven's or Gradle's output ──
// Counting the errors (not just pass or fail) lets the repo grade tell one stray error from a
// project that does not build.
/** A javac error as Maven prints it (`[ERROR] /a/B.java:[3,8] …`) or as Gradle does
 *  (`/a/B.java:3: error: …`). Maven repeats each error in its summary, so errors are counted
 *  once per file and position. */
const JAVAC_ERROR = /^(?:\[ERROR\]\s+)?(\S+\.java):(?:\[(\d+),(\d+)\]|(\d+): error:)/gm;

/** The number of distinct javac errors in a build's output. @param {string} output */
export function javacErrors(output) {
  const seen = new Set();
  for (const m of String(output).matchAll(JAVAC_ERROR)) seen.add(`${m[1]}:${m[2] || m[4]}:${m[3] || ""}`);
  return seen.size;
}

/** The compile result: passed, failed with javac errors, or error when the build broke before
 *  compiling (a missing dependency, a wrong Java version). @param {CommandResult} result @returns {Typecheck} */
export function typecheckFromBuild(result) {
  if (result.error || result.status === null) return { tool: "javac", status: "error", errors: null };
  if (result.status === 0) return { tool: "javac", status: "passed", errors: 0 };
  const errors = javacErrors(result.stdout);
  return errors ? { tool: "javac", status: "failed", errors } : { tool: "javac", status: "error", errors: null };
}

/** Compiles the main code and the tests. @param {JavaSystem} sys @param {Build} build @returns {Typecheck} */
export function compileCheck(sys, build) {
  const args = build === "maven" ? ["-B", "-ntp", ...MAVEN_SKIPS, "test-compile"] : ["--continue", "compileJava", "compileTestJava"];
  return typecheckFromBuild(runBuild(sys, buildCommand(sys, build), args, COMPILE_TIMEOUT_MS));
}

// ── Coverage: the tests under JaCoCo, every module's report added up ──
/** A JaCoCo counter's covered and total, or null when the element has none. @param {string} xml @param {string} type */
function counter(xml, type) {
  const m = xml.match(new RegExp(`<counter type="${type}" missed="(\\d+)" covered="(\\d+)"\\s*/>`));
  if (!m) return null;
  const covered = Number(m[2]);
  return { covered, total: covered + Number(m[1]) };
}

/** The report's own totals: the counters after its last package (or group), not a package's.
 *  @param {string | null} xml @returns {Counters | null} */
export function reportCounters(xml) {
  if (!xml || !xml.includes("<report")) return null;
  const tail = xml.slice(Math.max(xml.lastIndexOf("</package>"), xml.lastIndexOf("</group>"), 0));
  return { line: counter(tail, "LINE"), branch: counter(tail, "BRANCH") };
}

/** Adds counts across modules, ignoring the missing ones; null when none was there. @param {({ covered: number, total: number } | null)[]} counts */
function addCounts(counts) {
  const present = counts.filter((c) => c !== null);
  if (!present.length) return null;
  return present.reduce((a, c) => ({ covered: a.covered + c.covered, total: a.total + c.total }), { covered: 0, total: 0 });
}

/** Coverage from every module's report. Branches are null when no module has a branch.
 *  @param {(string | null)[]} reports @param {CommandResult} result the test run @returns {Coverage} */
export function coverageFromReports(reports, result) {
  const counters = reports.map(reportCounters).filter((c) => c !== null);
  const lines = addCounts(counters.map((c) => c.line));
  // Failing tests do not fail the build (see testArgs), so a non-zero exit is a broken build.
  if (!lines || !lines.total) return { status: result.error || result.status !== 0 ? "failed" : "no_report" };
  const branches = addCounts(counters.map((c) => c.branch));
  return { status: "ok", lines, branches: branches && branches.total ? branches : null };
}

/** Whether every JUnit result passed; null when there is none (the tests did not run).
 *  @param {(string | null)[]} results */
export function testsPassed(results) {
  const texts = results.filter((t) => typeof t === "string");
  if (!texts.length) return null;
  const failing = /<testsuite\b[^>]*\b(failures|errors)="([1-9]\d*)"/;
  return !texts.some((t) => failing.test(t));
}

/** The test run's command line: Maven adds the agent and the report goal by coordinates; Gradle
 *  applies the init script. Failing tests do not stop the build, so every report is written.
 *  @param {Build} build */
export function testArgs(build) {
  // The init script's path is quoted for the shell: a checkout path may contain spaces.
  if (build === "gradle") return ["--continue", "--init-script", JSON.stringify(GRADLE_INIT), "test", "jacocoTestReport"];
  const jacoco = `org.jacoco:jacoco-maven-plugin:${JACOCO}`;
  return ["-B", "-ntp", ...MAVEN_SKIPS, "-Dmaven.test.failure.ignore=true", `${jacoco}:prepare-agent`, "test", `${jacoco}:report`];
}

/** Runs the tests under JaCoCo and reads the reports and results they leave.
 *  @param {JavaSystem} sys @param {Build} build @param {number | null} tests @returns {Coverage} */
export function javaCoverage(sys, build, tests) {
  if (tests === 0) return { status: "no_tests" };
  const result = runBuild(sys, buildCommand(sys, build), testArgs(build), TEST_TIMEOUT_MS);
  const findReports = sys.findFiles || findFiles;
  const readAll = (/** @type {string[]} */ files) => files.map((f) => sys.readText(f));
  return { ...coverageFromReports(readAll(findReports(REPORT)), result), passed: testsPassed(readAll(findReports(TEST_RESULT))) };
}

/** The Java part of the result, or null when the repository has no Maven or Gradle build.
 *  @param {JavaSystem} sys @returns {JavaResult | null} */
export function measureJava(sys) {
  const build = detectBuild(sys);
  if (!build) return null;
  const tests = javaTestCount(sys.trackedFiles());
  const typecheck = compileCheck(sys, build);
  return { runner: build, testFiles: tests, coverage: javaCoverage(sys, build, tests), typecheck };
}

// ── The real file search ──
/** Folders that vanish or cannot be read during the walk are skipped (a build may still be
 *  cleaning up); any other error is unexpected and reaches measure.mjs, which reports it. */
const SKIPPED_READ_ERRORS = new Set(["ENOENT", "ENOTDIR", "EACCES", "EPERM"]);

/** @param {unknown} err */
const isSkippedReadError = (err) => err instanceof Error && "code" in err && SKIPPED_READ_ERRORS.has(String(err.code));

/** Files under `dir` whose relative path matches, skipping dependencies and dot-directories.
 *  @param {RegExp} pattern @param {string} [dir] @returns {string[]} */
export function findFiles(pattern, dir = ".") {
  /** @type {string[]} */
  const found = [];
  /** @param {string} at */
  const walk = (at) => {
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch (err) {
      if (isSkippedReadError(err)) return;
      throw err;
    }
    for (const e of entries) {
      const path = at === "." ? e.name : `${at}/${e.name}`;
      if (e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules") walk(path);
      else if (e.isFile() && pattern.test(path)) found.push(path);
    }
  };
  walk(dir);
  return found.sort();
}
