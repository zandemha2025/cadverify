"""Provenance model — the tagging *is* the product.

Every number the decision layer emits carries one of five provenance tags so a
manufacturing engineer can trace where it came from:

    MEASURED  — extracted from the CAD (volume, area, bbox). Not assumable.
    USER      — team-declared inputs (quantities, material class, machine inventory
                and rate overrides). Authoritative, overrides the shop default.
    SHOP      — sourced from the ACTIVE calibrated shop profile (this shop's real
                labor/machine/material/margin). The shop's own measured reality.
    CAD       — read from the CAD file's own material annotation (a declared
                property in the file — not measured from geometry, not assumed).
                Weaker than USER (the buyer never confirmed it for this quote) but
                stronger than DEFAULT (it is the file's own stated claim, not our
                generic guess). A USER declaration always overrides it.
    DEFAULT   — our stated generic assumption (rate card). Always visible, always
                overridable; the clearly-labeled fallback when no shop is bound.

No naked numbers anywhere in the output: every Driver has a non-empty `source`
string explaining how it was produced (gate G6).
"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
from typing import Optional


# How a driver's source says its number is an assumption, in words a buyer
# reads (the DEFAULT tag says the same to software). Replaces the bracketed
# "[assumption, not shop-validated]" tag the cost breakdown showed verbatim.
TYPICAL = "typical value, not confirmed by a shop"


class Provenance(str, Enum):
    MEASURED = "MEASURED"   # extracted from the CAD — not assumable
    USER = "USER"           # team-declared input — authoritative, not calibrated
    SHOP = "SHOP"           # from the active calibrated shop profile — this shop's reality
    CAD = "CAD"             # read from the CAD file's own material annotation — a
                             # declared property in the file, not measured from
                             # geometry and not assumed. Weaker than USER (never
                             # confirmed by the buyer for this quote), stronger
                             # than DEFAULT (it is the file's own stated claim).
    DEFAULT = "DEFAULT"     # our stated assumption — always visible, always overridable


@dataclass
class Driver:
    """A single, fully-traceable quantity feeding a cost or lead-time figure."""

    name: str                       # "material_cost", "machine_cost", "cycle_time", ...
    value: float
    unit: str                       # "kg", "$/hr", "hr", "$", "units", ...
    provenance: Provenance
    source: str                     # how this number was produced — never empty
    error_band_pct: Optional[float] = None   # +/- % for estimated drivers (None = exact)

    def __post_init__(self) -> None:
        if not self.source or not self.source.strip():
            raise ValueError(
                f"Driver {self.name!r} has an empty source — naked numbers are "
                "forbidden (gate G6). Every figure must state its origin."
            )


@dataclass
class CostEstimate:
    """A should-cost for one (process, material, quantity), itemized and summable."""

    process: str
    material: str
    quantity: int
    unit_cost_usd: float            # == sum of line_items.values()
    fixed_cost_usd: float           # total one-time tooling + non-recurring work
    variable_cost_usd: float        # per-unit costs with asymptotic full-lot setup allocation
    drivers: list[Driver]           # every line item, each tagged
    line_items: dict                # {"amortized_fixed":.., "material":.., "machine":.., "labor":..}
    est_error_band_pct: float       # ± band: root-sum-square of the lines' own bands (band_basis says how)
    dfm_ready: bool = True          # engine DFM verdict != "fail"
    dfm_verdict: str = "pass"       # engine verdict: pass | issues | fail
    dfm_score: float = 1.0
    dfm_blockers: list = field(default_factory=list)   # ERROR-severity issue messages
    # Structured counterpart to dfm_blockers: the FULL serialized Issue for each
    # ERROR blocker (code, affected_faces, region_center, measured/required,
    # process, citation, scope) so the cost view can LOCATE a blocker on the
    # part — not just print its message. Same order as dfm_blockers.
    dfm_blocker_details: list = field(default_factory=list)
    # True when this process was costed as OWNED / in-house (marginal machine
    # rate — capital amortization removed because the org owns the gear; see
    # rates.machine_capital_frac). Default False => fully-loaded (rent-the-time).
    owned_in_house: bool = False
    # The material as fields (cost_model ``material_mass``): part_kg (CAD volume ×
    # density), used_kg (what the price is charged on), density_g_cm3, usd_per_kg.
    # None on estimates built without it.
    material_mass: Optional[dict] = None
    # ce-06: the cost lines sorted by how they move with the quantity, so the price
    # at any quantity is the model's own (src.costing.quantity_model). None on
    # estimates built without it.
    qty_model: Optional[dict] = None
    # ce-02: how est_error_band_pct was rolled up from the lines' own bands, in words.
    band_basis: Optional[str] = None
    # ce-07: a casting's or forging's finish machining, not in its price: {per_part_usd,
    # once_usd, source}. None for routes whose price is a finished part.
    finish_excluded: Optional[dict] = None
    operation_scope: dict = field(default_factory=dict)
    route_complete: bool = True
    missing_operations: list[str] = field(default_factory=list)

    def assert_sums(self, tol: float = 0.01) -> None:
        """Hard invariant (gate G3): unit cost == sum of line items, or it is a bug."""
        s = sum(self.line_items.values())
        if abs(self.unit_cost_usd - s) >= tol:
            raise AssertionError(
                f"{self.process}/{self.material} qty {self.quantity}: "
                f"unit_cost {self.unit_cost_usd:.4f} != Σ line_items {s:.4f}"
            )
