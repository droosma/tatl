# Tatl: agent rules

Read `HANDOFF.md`, then `DESIGN.md`, before you change code.

## Rules

- `DESIGN.md` marks each topic as Decided, Proposed or Open. Do not build on an Open topic. Ask the owner.
- Port pipeline behavior from the CLI in `/mnt/d/vibecode/transcription` (`droosma/vibe-transcription`). Keep its tested rules: sparse correction patches, multi-stage summary, material-only questions, no hardcoded glossary.
- Each pipeline step stores its artifact before the state changes. Never repeat a step whose artifact is still valid.
- Identity enters shared code only as `(provider, userId)`. Authorize on immutable ids (`github:<numeric id>`), never on user name or email.
- No secrets in files. Config comes from environment variables or git-ignored local settings.
- LF line endings.
