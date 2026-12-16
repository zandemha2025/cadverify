"""A single source line cannot document two amounts of local spend."""

from copy import deepcopy

import pytest
from src.planning.assumptions import require_confirmations
from src.planning.contracts import Preview
from src.planning.evaluate import evaluate
from src.planning.examples import preview_body
from src.planning.finance import needs_origin_review


def run(body):
    inputs = Preview.model_validate(body).inputs.model_dump(exclude_unset=True)
    require_confirmations(inputs)
    return evaluate("spares", inputs)["sector"]


def test_repeated_origin_line_withholds_both_claims_without_changing_declared_spend():
    body = preview_body("spares-replay")
    rows = body["inputs"]["spares"]["content"]["rows"]
    assert run(body)["finance"]["documented_local_cents"] == 3000
    rows[2] = dict(rows[0])
    sector = run(body)
    result = sector["finance"]
    assert sector["local_cents"] == 6000 and sector["imported_cents"] == 3500
    assert result["documented_local_cents"] == 0, "A repeated origin line earned local credit"
    assert result["excluded_origin_cents"] == result["total_cents"] == 10000
    assert all("unique record and line" in result["origins"][i]["reason"] for i in (0, 2))
    rows[2]["reference"] = "DEMO-ORIGIN-B"
    corrected = run(body)["finance"]
    assert corrected["documented_local_cents"] == 6000 and corrected["excluded_origin_cents"] == 4000
    assert all(corrected["origins"][i]["reason"] is None for i in (0, 2))


@pytest.mark.parametrize(
    "change", [{"valid_through": 11}, {"origin": "imported"}, {"origin": "unknown"}, {"amount": 2000}]
)
def test_one_reference_cannot_replace_expired_or_conflicting_evidence_in_either_order(change):
    body = preview_body("spares-replay")
    rows = body["inputs"]["spares"]["content"]["rows"]
    rows[2] = {**rows[0], **change}
    rows[1].update(origin="local", reference="DEMO-ORIGIN-B", valid_through=12)
    for _ in range(2):
        result = run(body)["finance"]
        assert result["documented_local_cents"] == 3500
        assert result["excluded_origin_cents"] == 6500
        assert [i for i, row in enumerate(result["origins"]) if not row["reason"]] == [1]
        rows.reverse()


def test_only_affected_historical_origin_credits_need_recalculation():
    body = preview_body("spares-replay")
    case = body["inputs"]["spares"]
    assert not needs_origin_review(case, run(body))
    rows = case["content"]["rows"]
    rows[2] = dict(rows[0])
    current = run(body)
    assert not needs_origin_review(case, current)
    old = deepcopy(current)
    old["finance"].update(documented_local_cents=6000, excluded_origin_cents=4000)
    for i in (0, 2):
        old["finance"]["origins"][i]["reason"] = None
    prior = deepcopy(old)
    assert needs_origin_review(case, old) and old == prior
