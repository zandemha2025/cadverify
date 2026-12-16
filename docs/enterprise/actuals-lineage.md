# Trace a saved price to the shop adjustment

For [E05 and E07](evidence.md), a saved estimate answers what the buyer saw. A current job record answers what the shop later observed. A matching adjustment ID explains which calculation the estimate recorded. The price impact can still be unknown.

## Review a decision

1. As a workspace administrator, open **Prior cost decisions** at `/app/decisions/evidence?tab=impact`. Reading this report leaves prices, links and approvals unchanged.
2. Open **Inspect adjustment links**. Match the decision ID, process and quantity to the route under review. The adjustment ID comes from that route. A matching method, price or file name cannot establish the link. The inventory includes retired applications older than the recent history in **Actual costs**.
3. Check the adjustment status. **Active** applies to future estimates. **Held** means the latest application failed a source check. **Superseded** means a newer application took precedence. **Undone** means a buyer retired it. A source check covers the original jobs, matched estimates and stored factors. The report withholds unverified factors.
4. Check the link itself. Conflicting metadata, a missing workspace record, a measured range alone or a summary without route details all require review. The report never resolves a reference through another workspace. A recorded ID alone cannot remove the block on an unresolved decision.
5. Use **Actual costs** to undo the specific application reviewed. Reopen the impact report after undo. Historical references remain visible. The server rejects a quarantine request based on the superseded report. Quarantine requires a fresh review, a reason and explicit confirmation. It closes public links and leaves original results available for inspection. Downloaded copies remain outside the system.

## Compare observations

Open the original run to compare quantities against its saved estimates. The report uses the pre-adjustment values when present. Missing, conflicting or quarantined prices require review. A later check of the same file cannot fill those gaps.

Keep actual shop jobs, invoices, quotes and examples separate. Review explicit source labels and currencies in the import preview. If the file or matched decision changes, refresh the preview. After a lost reply, retry the same rows and check the counts for new and existing records. Private observations and synthetic exercises cannot establish supplier accuracy or prove payment.

## Reproduce with synthetic records

Use the [disposable test setup](commercial-verification.md#reproduce-the-checks) on a test runner with PostgreSQL migrated to head. Run from the repository root with `PYTHON` set to the backend interpreter.

```sh
(cd backend && PYTHONPATH=. "$PYTHON" -m pytest -q \
  tests/test_adjustment_trace.py tests/test_actuals_history_pg.py \
  tests/test_actuals_legacy_import.py tests/test_commercial_lineage_pg.py \
  tests/test_commercial_legacy_pg.py tests/test_commercial_report_pg.py)
out=$(mktemp -d)
"$PYTHON" scripts/enterprise/workspace_lab.py "$out/run" --only commercial job evidence fabrication
"$PYTHON" scripts/enterprise/workspace_lab.py "$out/run" --verify --expect HEAD --only commercial job evidence fabrication
```

Compare `commercial/adjustment-link-320.png` and `commercial/adjustment-link-retired.png` with the signed browser checks. The same decision and application should appear before and after undo. The old review should return HTTP 409 and the decision should still require review. Check the import replay, held report and private comparisons in their own journeys.
