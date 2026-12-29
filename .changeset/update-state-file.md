---
default: minor
---

# `update` writes how far it is

While `update` runs, it writes `/var/lib/tatl/update-state.json`: the state (`running`, `done` or `failed`), the step,
the two release numbers and, after a failure, one line that says why. Everybody in the container can read the file, only
root writes it. When the file cannot be written, `update` shows a warning and goes on. `update --from` and
`tatl-rollback` write no state.
