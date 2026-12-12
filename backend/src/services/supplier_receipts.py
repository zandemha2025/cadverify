"""One commercial fact per source line. Preserve basis and distinguish absence from zero."""
from __future__ import annotations

import csv
import io
import json
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import HTTPException
from pydantic import (
    Field,
    StrictInt,
    field_validator,
    model_serializer,
    model_validator,
)

from src.costing.supplier_holdout import require_specific
from src.services.supplier_inbox import (
    Charges,
    Currency,
    Digest,
    Label,
    Money,
    StrictBody,
)
from src.supplier_math import lot_amount, per_unit_usd, with_charges

Count = Annotated[StrictInt, Field(ge=1, le=2_147_483_647)]
Purpose = Literal["comparison", "planning", "training"]


class Exchange(StrictBody):
    usd_rate: Money
    source: Label
    as_of: date
    valid_through: date | None = None

    @model_serializer(mode="wrap")
    def serialize(self, handler):
        # Preserve existing single-day receipt hashes and replay equality.
        fields = handler(self)
        if self.valid_through is None:
            fields.pop("valid_through", None)
        return fields


class Job(StrictBody):
    setup_minutes_batch: Money | None = None
    run_minutes_good_unit: Money | None = None
    unattended_minutes: Money | None = None
    labor_minutes: Money | None = None
    scrap_units: Money | None = None
    yield_fraction: Money | None = None
    secondary_minutes: Money | None = None
    inspection_minutes: Money | None = None
    delivered_days: Money | None = None

    @model_validator(mode="after")
    def limits(self):
        if self.yield_fraction and Decimal(self.yield_fraction) > 1:
            raise ValueError("Yield is a fraction.")
        return self


class Breakdown(StrictBody):
    material: Money
    cutting: Money
    fit_up: Money
    joining: Money
    consumables: Money
    finishing: Money
    inspection_cost: Money
    overhead: Money

    def total(self):
        costs = [Decimal(getattr(self, field)) for field in Breakdown.model_fields]
        if any(costs[i] <= 0 for i in (0, 1, 2, 3, 4, 6)):
            raise ValueError("Provide all material, cutting, fit-up, joining, consumables and inspection costs.")
        return sum(costs, Decimal(0))


class Fabrication(Breakdown):
    assembly_sha256: Digest
    lot: Count
    shop_process: Label
    inspection: Label
    breakdown_sha256: Digest


class Receipt(StrictBody):
    reference: Label
    kind: Literal["quote", "order", "receipt", "invoice", "actual", "test"]
    usage_id: Label
    usage_version: Count
    decision_id: Label
    snapshot_hash: Digest
    revision: Label
    cad_sha256: Digest
    drawing_sha256: Digest
    spec_revision: Label
    process: Label
    material: Label
    material_class: Label
    finish: Label
    inspection: Label
    site: Label
    supplier_group: Label
    quantity: Count
    unit: Literal["each", "per_100"]
    currency: Currency
    amount: Money
    terms: Label
    quoted_at: date
    source_doc_sha256: Digest
    permission_ref: Label
    valid_until: date
    purposes: list[Purpose] = Field(min_length=1, max_length=3)
    split: Literal["development", "evaluation"]
    quantity_quoted: Count | None = None
    quantity_ordered: Count | None = None
    quantity_received: Count | None = None
    quantity_invoiced: Count | None = None
    quantity_accepted: Count | None = None
    lead_days: StrictInt | None = Field(default=None, ge=0, le=3650)
    lead_basis: Label | None = None
    offer_id: Label | None = None
    charges: Charges | None = None
    fx: Exchange | None = None
    measurements: Job | None = None
    weldment: Fabrication | None = None
    corrects: Label | None = None

    @field_validator("quoted_at", "valid_until", mode="before")
    @classmethod
    def date_text(cls, value):
        if not isinstance(value, str) or len(value) != 10 or value[4] != "-" or value[7] != "-":
            raise ValueError("Use YYYY-MM-DD.")
        return value

    @model_validator(mode="after")
    def validate_scope(self):
        if self.quoted_at > self.valid_until or Decimal(self.amount) <= 0:
            raise ValueError("Invalid permission period or amount.")
        if len(self.purposes) != len(set(self.purposes)):
            raise ValueError("Duplicate permission.")
        if self.split == "evaluation" and set(self.purposes) != {"comparison"}:
            raise ValueError("Evaluation rows are for comparison only.")
        if self.kind in {"receipt", "invoice", "actual"} and self.quantity_accepted is None:
            raise ValueError("The accepted quantity is required.")
        if self.quantity_accepted and self.quantity_accepted > (self.quantity_received or self.quantity):
            raise ValueError("Accepted quantity exceeds available units.")
        if self.quantity_accepted and self.kind in {"quote", "order"}:
            raise ValueError("Use a separate source line for observed receipts.")
        if (self.currency == "USD") != (self.fx is None):
            raise ValueError("Provide one dated USD conversion for non-USD amounts only.")
        if self.fx and (Decimal(self.fx.usd_rate) <= 0 or self.fx.as_of > self.quoted_at):
            raise ValueError("Check exchange date and positive rate.")
        if (self.lead_days is None) != (self.lead_basis is None):
            raise ValueError("Specify the lead time and its basis together.")
        if self.offer_id and (self.kind != "quote" or self.unit != "each"):
            raise ValueError("Named offers supply per-unit quotes only.")
        if (self.process == "weldment_fab") != bool(self.weldment):
            raise ValueError("Fabrication requires the complete reviewed scope.")
        if self.weldment:
            fab = self.weldment
            if (fab.lot != self.quantity or fab.assembly_sha256 != self.cad_sha256
                    or fab.inspection != self.inspection or self.unit != "each"):
                raise ValueError("The assembly, lot, inspection and unit basis must match.")
            if fab.total() != Decimal(self.amount):
                raise ValueError("Reconcile fabrication costs, including fit-up, joining and inspection.")
        return self

    def check_observation(self) -> None:
        """Reject ambiguous bases when admitting or rechecking an observation. Keep old rows readable."""
        if self.kind != "test":
            for key in ("reference", "supplier_group", "material", "spec_revision", "terms", "permission_ref"):
                require_specific(getattr(self, key), key)
            if self.fx:
                require_specific(self.fx.source, "exchange source")
        if self.fx and (self.fx.valid_through or self.fx.as_of) < self.quoted_at:
            raise ValueError("Use the source day's exchange rate or document a period covering that date.")
        if self.quantity_accepted and self.quantity_accepted > self.quantity:
            raise ValueError("The accepted count exceeds the approved lot. Reconcile the extra units separately.")
        if self.measurements:
            if self.kind not in ("actual", "test"):
                raise ValueError("Record measured job results on a separate actual line.")
            if self.measurements.scrap_units and Decimal(self.measurements.scrap_units) % 1:
                raise ValueError("Scrapped pieces must be whole numbers.")
        origin = {"quote": self.quantity_quoted, "order": self.quantity_ordered, "receipt": self.quantity_received,
                  "invoice": self.quantity_invoiced, "actual": self.quantity_invoiced}
        if origin.get(self.kind) not in (None, self.quantity):
            raise ValueError("The source lot differs from the approved price basis. Review it separately.")

    def lot(self) -> Decimal:
        return lot_amount(self.amount, self.quantity, self.unit)

    def price(self) -> Decimal:
        return per_unit_usd(self.lot(), self.quantity_accepted or self.quantity, self.rate())

    def rate(self) -> Decimal:
        return Decimal(self.fx.usd_rate) if self.fx else Decimal(1)

    def all_in(self):
        total = with_charges(self.lot(), self.charges.model_dump() if self.charges else None)
        if total is None:
            return None
        return per_unit_usd(total, self.quantity_accepted or self.quantity, self.rate())


class Batch(StrictBody):
    rows: list[dict] = Field(min_length=1, max_length=250)


class Review(StrictBody):
    decision: Literal["accepted", "needs_evidence", "rejected", "disputed", "withdrawn"]
    reason: Label


def template():
    return ",".join(Receipt.model_fields) + "\r\n"


def _distinct_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError("Duplicate evidence field")
    return fields


def parse_csv(raw: bytes):
    if len(raw) > 2_000_000:
        raise HTTPException(413, "Split the file into smaller batches.")
    try:
        reader = csv.DictReader(io.StringIO(raw.decode("utf-8-sig"), newline=""), strict=True)
        headers = reader.fieldnames or []
        if not headers or len(set(headers)) != len(headers) or not set(headers) <= Receipt.model_fields.keys():
            raise ValueError
        rows = []
        for row in reader:
            data = {}
            if len(rows) >= 250 or None in row or None in row.values():
                raise ValueError
            for key, value in row.items():
                if value == "":
                    continue
                if key == "purposes":
                    value = value.split("|")
                elif key.startswith("quantity") or key in {"usage_version", "lead_days"}:
                    if value.isascii() and value.isdigit() and len(value) <= 10:
                        value = int(value)
                elif key in {"charges", "fx", "measurements", "weldment"}:
                    try:
                        value = json.loads(value, object_pairs_hook=_distinct_fields)
                    except json.JSONDecodeError:
                        pass
                data[key] = value
            rows.append(data)
        if not rows:
            raise ValueError
        return rows
    except (ValueError, csv.Error, RecursionError):
        raise HTTPException(422, "Use the UTF-8 template with distinct headers and 1–250 consistent rows.") from None
