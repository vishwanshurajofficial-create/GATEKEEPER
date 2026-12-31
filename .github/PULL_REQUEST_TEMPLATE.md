# Pull Request Template

Thank you for contributing to GATEKEEPER. Fill in each section below.

## What changed?

Describe the change and why it is needed. Keep it focused.

## Related issue

Link the issue this PR resolves (or write "none" if it is a standalone cleanup).

## How was it tested?

List the commands you ran and their results (for example `npm ci`, `npm run typecheck`,
`npm test`, `npm run investigate -- verify ...`). New non-trivial logic must be covered by
tests. Do not fabricate test results.

## Security impact

Does this touch redaction, canonical JSON, the GitHub connector, Docker execution, or
secret handling? If yes, it requires a security review. No secrets, tokens, or credentials
may be logged, committed, or sealed into a capsule.

## Compatibility impact

Does this change the supported profile (TypeScript + Vitest), the execution seam, the
capsule schema, or the Omega spec/workflow? Describe any breaking change.

## Documentation changes

List any docs you updated (README, CONTRIBUTING, docs/*, issue templates). If none, say
why no documentation is needed.

## Evidence supporting the result

Link to test output, a verified capsule, or a reproduction that supports the result.

## Checklist

- [ ] `npm ci`, `npm run typecheck`, and `npm test` pass
- [ ] Tests added or updated for new logic
- [ ] Documentation updated (or not needed, explained above)
- [ ] No secrets or credentials included
- [ ] AI assistance disclosed (or none used)
- [ ] I read `CONTRIBUTING.md`
