# Code quality rules (MergeGrade)

MergeGrade grades every pull request in this repository against these rules. Follow them when you write or change TypeScript or JavaScript or Java here, and when a MergeGrade PR comment includes a fix prompt, apply it.

## Every file

- **Cohesion:** One clear responsibility; its boundaries with other modules are visible through imports and exports.
- **Readability:** Short functions, early returns and flat control flow; behaviour is predictable from the signatures.
- **Naming:** Names reveal intent at every level and conventions are consistent.
- **Error handling:** Every failure this file can produce is explicit, typed and recoverable. A file with no failure modes also belongs here.
- **Types:** Casts appear only at validated boundaries, and the public API describes itself. For Java: Generics and interfaces describe the public API, and casts or `@SuppressWarnings` appear only at validated boundaries.
- **Testability:** Dependencies are injected and pure logic is separate from I/O. React components and hooks that receive collaborators through props, context or hooks also belong here. For Java: Dependencies are passed in through constructors and pure logic is separate from I/O. Classes whose collaborators a framework injects, such as Spring beans, also belong here.
- **Comments:** Every non-obvious decision and invariant is explained. A file with no such decisions also belongs here.
- **Dead code:** Nothing unused, and repetition is extracted where that helps.
- **File length:** at most 400 lines.
- **Unchecked casts:** no `any`, `as any`, `as unknown as` or `as never`; validate data where it enters instead.
- **Unchecked casts (Java):** no `@SuppressWarnings("unchecked")`, `"rawtypes"` or `"all"`; validate data where it enters instead.

## Functions

- Cognitive complexity of 15 or less per function.
- At most 60 lines per function and 4 levels of nesting.
- No unused variables or imports.

## Repository

- Tests run with vitest or jest; Java tests with JUnit under Maven or Gradle (coverage measured with JaCoCo). New logic comes with tests; aim for 90% line and 85% branch coverage.
- `tsc --noEmit` passes with `strict` on (for JavaScript, `checkJs` and `strict` in jsconfig.json).
- The code and its tests compile without errors (`mvn test-compile`, or `gradle compileJava compileTestJava`).
- Duplicate code stays near 0%: extract a shared function instead of copying a block.
- Production dependencies have no high or critical advisories.

## Before you finish

- Run the tests and `tsc --noEmit` and the Java compile, and fix what fails.
