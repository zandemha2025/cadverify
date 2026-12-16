"""Single-line planning uses entered counts and never assumes capacity or authority."""

import pytest
from pydantic import TypeAdapter, ValidationError
from src.imports import worksheet
from src.planning import examples
from src.planning.contracts import QuantityCheck
from src.planning.quantities import calculate

check = TypeAdapter(QuantityCheck).validate_python
STOCK = {"kind": "stock", "on_hand": 10, "reserved": 2, "demand": 11}
PAIRS = {"kind": "pairs", "demand": 61, "yield_percent": 90}


@pytest.mark.parametrize(
    "data, content, original",
    [
        (
            STOCK,
            "SKU,Warehouse,Qty on hand,Reserved,Required,UOM\n0007,East,10,2,11,PCS\n",
            "f242f144870994531ee21b9ff3d31cae0c0da3516623d4b779dd00aef7561702",
        ),
        (
            {**PAIRS, "capacity": 65},
            "Style,Location,Size,Good pairs,Yield %,Unit\n0007,East,038,61,90%,PAIR\n",
            "9c90d49894e4c7d1fd0b22736f754232a0387cf0c128ab0370fbf3044c61684f",
        ),
    ],
)
def test_quick_check_matches_original_worksheet_without_changing_its_receipt(data, content, original):
    # These digests come from the worksheet calculator at aa7336f7, before extracting the arithmetic.
    kind = data["kind"]
    policy = {
        "kind": kind,
        "delimiter": "comma",
        "numbers": "plain",
        "header": 1,
        "sample": False,
        "mapping": worksheet.columns(content, kind, "comma", 1)["mapping"],
    }
    if kind == "pairs":
        policy["capacity"] = data["capacity"]
    receipt = worksheet.calculate(content, policy)
    assert worksheet.checksum(receipt) == original
    worksheet.verify(receipt, content)
    expected = dict(receipt["rows"][0]["result"])
    if kind == "pairs":
        expected["short_starts"] = receipt["summary"]["short_starts"]
    assert calculate(check(data))["result"] == expected


def test_stock_keeps_existing_shortages_and_never_counts_reserved_pieces_twice():
    assert calculate(check(STOCK)) == {"kind": "stock", "result": {"available": 8, "gap": 3}}
    assert calculate(check({**STOCK, "demand": 8}))["result"] == {"available": 8, "gap": 0}
    assert calculate(check({**STOCK, "reserved": 12}))["result"] == {"available": -2, "gap": 13}
    assert calculate(check({**STOCK, "on_hand": 0, "demand": 0}))["result"]["gap"] == 2


@pytest.mark.parametrize("capacity, short", [(None, None), (0, 68), (65, 3), (68, 0), (72, 0)])
def test_starts_round_up_and_keep_unknown_capacity_distinct_from_zero(capacity, short):
    body = {**PAIRS, "capacity": capacity}
    assert calculate(check(body)) == {"kind": "pairs", "result": {"starts": 68, "short_starts": short}}


def test_exact_yield_and_bounds():
    assert calculate(check({**PAIRS, "demand": 63}))["result"] == {"starts": 70, "short_starts": None}
    assert calculate(check({**PAIRS, "demand": 0}))["result"]["starts"] == 0
    assert calculate(check({**PAIRS, "demand": 100_000_000, "yield_percent": 1}))["result"]["starts"] == 10**10
    assert calculate(check({**PAIRS, "yield_percent": 100}))["result"]["starts"] == 61


@pytest.mark.parametrize(
    "body",
    [
        {"kind": "stock", "on_hand": 10, "demand": 11},
        {"kind": "pairs", "demand": 11},
        {**STOCK, "on_hand": "0"},
        {**STOCK, "reserved": -1},
        {**STOCK, "demand": True},
        {**STOCK, "demand": 100_000_001},
        {**STOCK, "demand": 1.5},
        {**STOCK, "usage_id": "part"},
        {**PAIRS, "usage_version": 1},
        {**PAIRS, "capacity": -1},
        {**PAIRS, "yield_percent": 0},
        {**PAIRS, "yield_percent": 101},
        {**PAIRS, "yield_percent": 90.5},
        {**PAIRS, "reserved": 0},
        {**STOCK, "supplier_price": 8},
        {**STOCK, "approved": True},
    ],
)
def test_unconfirmed_fields_do_not_become_an_estimate(body):
    with pytest.raises(ValidationError):
        check(body)


@pytest.mark.parametrize(
    "flag, env, release, enabled",
    [
        (None, "local", "", False),
        ("1", None, "", False),
        ("1", "local", None, True),
        ("1", "test", "ci", True),
        ("1", "test", "test", True),
        ("1", "production", "local", False),
        ("1", "staging", "test", False),
        ("1", "test", "staging", False),
        ("1", "local", "production", False),
        ("1", "local", "release-7", False),
    ],
)
def test_exercises_require_explicit_opt_in_on_a_local_or_test_server(monkeypatch, flag, env, release, enabled):
    monkeypatch.delenv("RENDER_GIT_COMMIT", raising=False)
    monkeypatch.delenv("RENDER_SERVICE_ID", raising=False)
    for name, value in (("ENABLE_LOCAL_PLANNING_EXERCISES", flag), ("APP_ENV", env), ("RELEASE", release)):
        if value is None:
            monkeypatch.delenv(name, raising=False)
        else:
            monkeypatch.setenv(name, value)
    assert examples.exercises_enabled() is enabled


@pytest.mark.parametrize("marker", ["RENDER_GIT_COMMIT", "RENDER_SERVICE_ID"])
def test_a_hosted_service_cannot_reuse_a_local_exercise_configuration(monkeypatch, marker):
    monkeypatch.setenv("ENABLE_LOCAL_PLANNING_EXERCISES", "1")
    monkeypatch.setenv("APP_ENV", "local")
    monkeypatch.delenv("RELEASE", raising=False)
    monkeypatch.delenv("RENDER_GIT_COMMIT", raising=False)
    monkeypatch.delenv("RENDER_SERVICE_ID", raising=False)
    monkeypatch.setenv(marker, "hosted")
    assert not examples.exercises_enabled()
