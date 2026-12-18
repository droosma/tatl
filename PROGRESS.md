# Progress: owner requests of 2026-12-07 (evening)

Resume: read this file, then `.factory/cos-handoff.md`. Each phase lists its artifact.

- [x] 1. Adversarial security review (Fable agent, read-only). Artifact: `docs/reviews/2026-12-07-security-adversarial.md` (local only: the repo is public).
- [x] 2. Answer: Vault access, the two older design calls. Record "no upload quota" as Decided. Done: answered; quota in docs/decisions.md.
- [x] 3. "A new version is ready" shows late: find the cause, plan a task, dispatch. Done: #380, pane wG:p7D, cron b72c8098.
- [x] 4. Factory suggestions: close the ones fixed upstream (#81, #191, #372). File the rest in xebia/xms-factory with neutral wording (#76, #140, #285, #365). Done: closed #81 #191 #372; filed xms-factory #1116-#1119 and closed the Tatl copies.
- [x] 5. Plans and mockups: capture decisions in `docs/decisions.md`, delete plans and mockups of built work. Done: 91 decisions, 31 files deleted (backup plans-mockups-backup.tgz in job tmp). Left: tracked slice-1-raw-transcript.toml goes out in the docs PR.
- [x] 6. apm.lock.yaml: commit with the factory config branch, PR to main. Done: PR #382 (merge blocked for me, owner merges).
- [x] 7. Worktrees: remove the ones no one uses. Done: removed slot-4..10, tatl.review, temp worktree; warmed idle slots.
- [x] 8. Report. Open: owner merges PR #382 and #383, deletes tatl.env.bak-proxy, picks which findings to queue.
