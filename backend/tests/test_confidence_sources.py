"""A private job study needs usable, traceable observations on both sides of its split."""

from dataclasses import replace
from types import SimpleNamespace

import pytest

from src.costing import calibration_store
from src.costing.confidence import confidence_interval
from src.costing.groundtruth import GroundTruthRecord, Prediction
from src.services import groundtruth_service as service


@pytest.mark.parametrize("sample", [
    ([0.1, 0.1, -1.0], True, 3),
    ([0.1, 0.1, float("inf")], True, 3),
    ([0.1, 0.1, float("nan")], True, 3),
    ([0.1, True, 0.0], True, 3),
    ([0.1, 0.2, 0.0], "false", 3),
    ([0.1, 0.2, 0.0], True, 9),
])
def test_unusable_sample_preserves_stated_assumptions(sample):
    ci = confidence_interval(100, assumption_band_pct=35, band_basis="Declared uncertainty",
                             process="sls", residual_provider=lambda _: sample)
    assert ci.method == "assumption-band" and not ci.validated
    assert ci.n_samples == 0 and "Declared uncertainty" in ci.basis
    assert (ci.low_usd, ci.high_usd) == (65, 135)


def records():
    return [GroundTruthRecord(part_id=f"fixture-{i}", process="sls", quantity=12,
                              actual_unit_cost_usd=10.0, stand_in=False)
            for i in range(service.MIN_REAL_RECORDS)]


def test_excluded_jobs_do_not_influence_served_band_or_its_lineage(tmp_path):
    jobs = records()
    excluded = [replace(jobs[0], part_id=kind, source_type=kind, actual_unit_cost_usd=200.0)
                for kind in ("quote", "invoice", "demo")]
    excluded.append(replace(jobs[0], part_id="generated", stand_in=True))
    summary = service.recalibrate_from_records("local", jobs + excluded, store_dir=str(tmp_path),
        cache=SimpleNamespace(baseline=lambda r: Prediction(r, 10.0, True)))
    assert summary["n_records"] == len(jobs)
    bundle = calibration_store.load_bundle("local", str(tmp_path))
    assert bundle.traceable("local") and len(bundle.input_digests) == len(jobs)
    model, calibration = service.load_served_calibration("local", str(tmp_path))
    ci = model.interval(10, "sls")
    assert ci.validated and ci.n_samples == 3 and "quote" not in ci.basis.lower()
    assert calibration.factor_for("sls") == 1.0


def test_missing_parts_cannot_satisfy_the_costable_floor(tmp_path):
    jobs = records()

    def cost(r):
        return Prediction(r, None, False, "Missing file") if r == jobs[-1] else Prediction(r, 10.0, True)

    with pytest.raises(service.InsufficientGroundTruth) as error:
        service.recalibrate_from_records("local", jobs, store_dir=str(tmp_path), cache=SimpleNamespace(baseline=cost))
    assert error.value.n_real == len(jobs) - 1
    assert calibration_store.load_bundle("local", str(tmp_path)) is None


def test_manufacturing_families_include_all_additive_routes_and_exclude_placeholder_families():
    from src.costing.supplier_study import family

    for process in ("dlp", "ebm", "binder_jetting", "ded", "waam"):
        assert family(process) == "additive"
    for generic in ("additive", "cnc", "cnc_unknown"):
        with pytest.raises(ValueError):
            family(generic)


def test_visible_80_percent_band_actually_covers_at_least_80_percent_of_sample():
    from src.costing.groundtruth import Calibration, evaluate

    predictions = [Prediction(job, estimate, True)
                   for job, estimate in zip(records(), [10.0, 10.1, 13.002])]
    measured = evaluate(predictions, Calibration(), "held out")
    radius = measured.metrics_real["band_covers_80pct"]
    assert sum(100 * row.abs_err <= radius for row in measured.residuals) >= 0.8 * measured.n_real
    assert "80%" in measured.claim


@pytest.mark.parametrize("change", [
    {"missing_operations": ["tooling"]},
    {"finish_machining_excluded": True},
    {"environment_excluded": True},
    {"spec_excluded": True},
    {"unit_cost_usd": None},
    {"unit_cost_usd": -0.01},
])
def test_job_cost_cannot_be_measured_against_incomplete_prediction(tmp_path, monkeypatch, change):
    from src.costing.groundtruth import EngineCostCache

    job = records()[0]
    (tmp_path / job.part_id).touch()
    cache = EngineCostCache(str(tmp_path))
    row = {"process": job.process, "quantity": job.quantity, "unit_cost_usd": 11.0}
    report = SimpleNamespace(status="OK", estimates=[row])
    monkeypatch.setattr(cache, "_report", lambda *args: report)
    assert cache.baseline(job).baseline_usd == 11.0
    row.update(change)
    prediction = cache.baseline(job)
    assert not prediction.ok and prediction.baseline_usd is None and prediction.note
