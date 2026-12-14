# Copilot security-audit prompt (archive fork)

Run the portable security-audit contract in `full` or `pr` mode.

Rules:

- Keep severity floor at Medium.
- Deliver full findings privately through draft GHSA.
- Put no finding bodies in public comments (at most the finding count).
- Never print finding bodies to public logs.
- No auto-fix loop from audit output.
