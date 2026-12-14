# ScaleCAD engineering

Use PStack poteto-mode for changes here. Start with the user's goal, the data a change owns and a failing example. Read the applicable local guidance too, including frontend/AGENTS.md. Commands run from the repository root. Follow the user's scope and the host's permissions.

Use GitHub-hosted CI for builds, CAD processing, databases, browser suites and container checks. Keep workstation checks small. Leave Docker Desktop and local product services off unless the user explicitly requests a local run. Use only synthetic data on runners. Confirm publication scope before sending code to a public repository.

1. Read the installed poteto-mode skill and its playbook for the task. For a worker, start with the installed poteto-mode/worker.md. Give each worker distinct files and a check. Record the base revision. Use the session's available models.
2. Reproduce the behavior before changing it. Trace writes and readers. Pick one owner of the data. Verify each small change against an observable result. Review the actual diff, including generated code and tests. Use technical-writing and unslop for docs and deslop for the diff.
3. Use [verify-scalecad](.cursor/skills/verify-scalecad/SKILL.md) for browser and service evidence. For UI edits run the changed journey and stress credible empty, long, multilingual and extreme inputs at narrow and wide sizes. Capture the action and outcome, inspect frames, retain failures. Use control-ui and break-ui. Use ketchup-video for a short visual handoff on broad UI work. Keep real customer and credential data out of fixtures, recordings, logs and hosted tools.
4. For supplier release changes run [verify-rfq-release](.cursor/skills/verify-rfq-release/SKILL.md) and statechart. Prove the tests reject a broken variant. Update the model and its source map together. For another high-impact rule choose a matching verifier. Never extend a bounded claim beyond the checked transitions.
5. Record commands, artifacts, missed paths and any skipped test with its reason. Keep a show-me-your-work trail for long runs. Maintain the feature map and proof with the corresponding maintain-verification-skill and maintain-formal-verification-skill playbooks. Report missing tools and any substitute explicitly.

These checks use disposable data on the runner. A green run gives no authority to publish, deploy, contact suppliers or override engineering review.
