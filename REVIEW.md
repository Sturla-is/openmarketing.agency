# Review instructions

Rules for the Claude review bot. It reads this file from the default branch only.
Edit it to change what gets flagged.

## Report

- Bugs that break behaviour, lose or leak data, or open a security hole.
- For each one: the input or state that triggers it, and what goes wrong.
- Check the claim against the code before reporting it. Name the file and line that prove it.

## Do not report

- Formatting, naming or style, or anything lint, type checks or CI already catch.
- Missing tests or docs, unless `CLAUDE.md` or `AGENTS.md` requires them.
- Lockfiles, generated files and vendored code.
- "Consider" suggestions that name no concrete failure.
