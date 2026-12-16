"""Synthetic blind-study mechanics. Fixtures have no authority outside the disposable test."""
import hashlib
import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

from src.costing import supplier_holdout as gate
from src.costing import supplier_study as study


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def fixture():
    current = datetime.now(timezone.utc).replace(microsecond=0)
    def when(days):
        return (current + timedelta(days=days)).isoformat()
    manifest = dict(release_sha="a" * 40, config_sha256="b" * 64, rates_sha256="c" * 64,
                    frozen_at=when(-3), author="pricing", development=[], predictions=[])
    register = dict(unblinded_at=when(-2), custodian="custodian", reviewer_id="reviewer",
                    approval_id="test-approval", reviewed_at=when(-1), expires_at=when(10),
                    license_reviewed=True, holdout_excluded_from_tuning=True, provenance_locked=True, bids=[])
    for i in range(21):
        family = "cnc_3axis" if i < 10 else "sls" if i < 15 else "injection_molding"
        scope = dict(part=f"part-{i}", group=f"assembly-{i}", cad_sha256=f"{i:064x}", drawing_sha256=f"{i+30:064x}",
                     revision="rev-b", spec_sha256="d" * 64, site="plant", material_grade="grade-a",
                     terms="exw", process=family, quantity=10, basis="recurring_usd_each")
        price = dict(unit_usd="110", low_usd="95", high_usd="125", decline=None)
        if i == 20:
            price = dict(unit_usd=None, low_usd=None, high_usd=None, decline="unsupported")
        manifest["predictions"].append(dict(scope=scope, **price))
        for j, amount in enumerate(("90", "100", "120")):
            register["bids"].append(dict(scope_sha256=sha(gate.canonical(scope)), supplier_group=f"alias-{j}",
                source_doc_sha256=f"{i*3+j:064x}", source_line="line-1", rights_ref="test-permission",
                source="licensed_offer", expires_at=when(11), unit_usd=amount, decline=None))
    register["frozen_sha256"] = sha(gate.canonical(manifest))
    return manifest, register


def test_score_recomputes_and_verifies_the_signed_result(tmp_path):
    manifest, register = fixture()
    first = tmp_path / "predictions.json"
    second = tmp_path / "offers.json"
    first.write_bytes(gate.canonical(manifest))
    second.write_bytes(gate.canonical(register))
    result, summary = study.score(first.read_bytes(), second.read_bytes(), register["frozen_sha256"], "a" * 40)
    assert summary["mean_abs_pct_error"] == 0.1 and summary["p90_abs_pct_error"] == 0.1
    assert summary["n_parts"] == 20 and result["coverage"] == 20 / 21
    assert result["interval_coverage"] == 1 and result["mape_bootstrap_95"] == pytest.approx([.1, .1])
    assert result["omit_supplier"]["alias-0"]["mape"] == 0
    out = tmp_path / "run"
    entry = Path(__file__).resolve().parents[1]
    def run(*opts, expected=0):
        cmd = [sys.executable, "scripts/supplier_study.py", *opts]
        env = {**os.environ, "PYTHONPATH": str(entry) + os.pathsep + os.environ.get("PYTHONPATH", "")}
        proc = subprocess.run(cmd, cwd=entry, capture_output=True, text=True, env=env, check=False)
        assert proc.returncode == expected, proc.stderr
        assert "alias-0" not in proc.stdout + proc.stderr
        return proc.stdout
    frozen = json.loads(run("freeze", first))
    assert frozen["frozen_sha256"] == register["frozen_sha256"]
    opts = [first, second, out, "--release", "a" * 40, "--frozen-sha256", frozen["frozen_sha256"]]
    run("score", *opts)
    independent = tmp_path / "recomputed"
    run("score", *[independent if v == out else v for v in opts])
    assert (out / "report.json").read_bytes() == (independent / "report.json").read_bytes()
    assert (out / "unsigned.json").read_bytes() == (independent / "unsigned.json").read_bytes()
    signing = Ed25519PrivateKey.generate()
    public, signature = tmp_path / "public", tmp_path / "signature"
    public.write_bytes(signing.public_key().public_bytes_raw())
    signature.write_bytes(signing.sign((out / "unsigned.json").read_bytes()))
    verify = ["verify", *opts, "--public-key", public, "--signature", signature]
    assert "Verified" in run(*verify)
    (out / "report.json").write_bytes(b"{}")
    run(*verify, expected=1)


@pytest.mark.parametrize("issue", ["overlap", "frozen", "authority", "dupe", "release", "expired", "wrong_scope"])
def test_invalid_studies_fail_closed(issue):
    manifest, register = fixture()
    release = "a" * 40
    if issue == "overlap":
        scope = manifest["predictions"][0]["scope"]
        manifest["development"] = [{k: scope[k] for k in study.Identity.model_fields}]
        register["frozen_sha256"] = sha(gate.canonical(manifest))
    elif issue == "frozen":
        manifest["predictions"][1]["unit_usd"] = "100"
    elif issue == "authority":
        register["reviewer_id"] = register["custodian"]
    elif issue == "dupe":
        register["bids"].append(register["bids"][0])
    elif issue == "release":
        release = "b" * 40
    elif issue == "expired":
        register["expires_at"] = register["reviewed_at"]
    else:
        register["bids"][0]["scope_sha256"] = "a" * 64
    with pytest.raises(ValueError):
        study.score(gate.canonical(manifest), gate.canonical(register), register["frozen_sha256"], release)


def test_coverage_keeps_the_planned_denominator_when_a_supplier_is_omitted():
    manifest, register = fixture()
    for bid in register["bids"][1:3]:
        bid.update(decline="no-capacity", unit_usd=None)
    for bid in register["bids"][3:6]:
        bid.update(decline="no-capacity", unit_usd=None)
    report, _ = study.score(gate.canonical(manifest), gate.canonical(register),
                            register["frozen_sha256"], manifest["release_sha"])
    cnc = report["by_family"]["cnc"]
    assert cnc["coverage"] == 0.9 and cnc["planned"] == 10 and cnc["no_eligible_offer"] == 1
    assert cnc["declined_offers"] == 5 and cnc["declined_predictions"] == 0
    assert cnc["mape_bootstrap_95"][0] <= cnc["mape"] <= cnc["mape_bootstrap_95"][1]
    molding = report["by_family"]["injection_molding"]
    assert molding["declined_predictions"] == 1 and molding["coverage"] == 5 / 6
    assert report["omit_supplier"]["alias-0"]["lost_parts"] == 1
    assert report["omit_supplier"]["alias-0"]["coverage"] == 18 / 21
    assert report["omit_supplier"]["alias-1"]["lost_parts"] == 0
    assert report["omit_supplier"]["alias-1"]["coverage"] == 19 / 21


@pytest.mark.parametrize("field", ["rights_ref", "supplier_group", "source_line"])
def test_placeholders_cannot_prove_permission_or_independence(field):
    manifest, register = fixture()
    register["bids"][0][field] = "unknown"
    with pytest.raises(ValueError):
        study.score(gate.canonical(manifest), gate.canonical(register), register["frozen_sha256"], "a" * 40)


@pytest.mark.parametrize("field,placeholder", [("part", "unknown"), ("group", "tbd")])
@pytest.mark.parametrize("split", ["development", "holdout"])
def test_both_sides_of_the_split_require_specific_part_and_group_codes(split, field, placeholder):
    manifest, _ = fixture()
    source = dict(part="training-part", group="training-family", cad_sha256="e" * 64, drawing_sha256="f" * 64)
    manifest["development"] = [source]
    identity = source if split == "development" else manifest["predictions"][0]["scope"]
    identity[field] = placeholder
    with pytest.raises(ValueError, match=field + " must not be a placeholder"):
        study.freeze(gate.canonical(manifest))


def test_related_training_parts_can_share_a_group_but_a_new_holdout_shape_cannot():
    manifest, _ = fixture()
    manifest["development"] = [
        dict(part="left", group="training-pair", cad_sha256="a" * 64, drawing_sha256="b" * 64),
        dict(part="right", group="training-pair", cad_sha256="c" * 64, drawing_sha256="e" * 64),
    ]
    assert len(study.freeze(gate.canonical(manifest)).development) == 2
    manifest["predictions"][0]["scope"]["group"] = "training-pair"
    with pytest.raises(ValueError, match="overlap with development"):
        study.freeze(gate.canonical(manifest))


def test_no_global_supplier_count_larger_than_the_sum_of_covered_families():
    manifest, register = fixture()
    _, summary = study.score(gate.canonical(manifest), gate.canonical(register), register["frozen_sha256"], "a" * 40)
    summary["n_suppliers"] = sum(summary["process_supplier_counts"].values()) + 1
    summary["approval_sha256"] = gate.approval_digest(summary)
    with pytest.raises(gate.SupplierHoldoutError):
        gate.validate_evidence(summary, expected_release_sha="a" * 40)


def test_unanswered_offers_and_declines_never_fill_a_gap_with_zero():
    manifest, register = fixture()
    first, second, third = register["bids"][:3]
    second.update(unit_usd=None, decline="unavailable")
    register["bids"] = [first, second, third]
    report, summary = study.score(gate.canonical(manifest), gate.canonical(register),
                                  register["frozen_sha256"], manifest["release_sha"])
    assert report["parts"][0]["target"] == "105"
    assert report["parts"][0]["error"] == pytest.approx(5 / 105)
    assert report["parts"][1]["excluded"] == "no_eligible_offer"
    assert report["parts"][-1]["excluded"] == "unsupported"
    assert report["declined_offers"] == 1 and report["coverage"] == 1 / 21
    assert summary["n_suppliers"] == 2 and summary["n_parts"] == 1
    assert summary["process_supplier_counts"] == {"cnc": 2, "additive": 0, "injection_molding": 0}
    assert summary["results_sha256"] == sha(gate.canonical(report))
    with pytest.raises(gate.SupplierHoldoutError):
        gate.validate_evidence(summary, expected_release_sha=manifest["release_sha"])


def test_exercises_cannot_supply_licensed_bids_or_a_commercial_summary():
    manifest, register = fixture()
    register["bids"][0]["source"] = "simulation"
    with pytest.raises(ValueError):
        study.score(gate.canonical(manifest), gate.canonical(register),
                    register["frozen_sha256"], manifest["release_sha"])
    register["bids"][0]["source"] = "licensed_offer"
    for line in register["bids"]:
        line.update(unit_usd=None, decline="unavailable")
    report, summary = study.score(gate.canonical(manifest), gate.canonical(register),
                                  register["frozen_sha256"], manifest["release_sha"])
    assert report["overall"]["count"] == 0 and report["overall"]["mape"] is None
    assert report["interval_coverage"] is None and report["coverage"] == 0
    assert report["declined_offers"] == len(register["bids"])
    assert summary["n_suppliers"] == 0 and summary["n_parts"] == 0
    with pytest.raises(gate.SupplierHoldoutError):
        gate.validate_evidence(summary, expected_release_sha=manifest["release_sha"])
