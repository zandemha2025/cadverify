"""Strict, bounded inputs for planning. No release, review or savings claims in this API."""

from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


Name = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=160, pattern=r"^[^\x00-\x1f]+$")
]
Count = Annotated[int, Field(ge=0, le=100_000_000)]
Positive = Annotated[int, Field(ge=1, le=100_000_000)]
Cents = Annotated[int, Field(ge=0, le=1_000_000_000_000)]
Currency = Annotated[str, StringConstraints(pattern="^[A-Z]{3}$")]
Span = Annotated[list[Count], Field(min_length=2, max_length=2)]
Windows = Annotated[list[Span], Field(max_length=128)]
Calendars = Annotated[dict[Name, Windows], Field(max_length=100)]
Resources = Annotated[list[Name], Field(min_length=1, max_length=16)]


class Commitment(Input):
    resource: Name
    start: Count
    end: Positive


class Alternate(Input):
    id: Name
    original: Name
    replacement: Name
    site: Name
    status: Literal["active", "suspended", "unknown"]
    qualification: Name | None = None
    valid_from: Count
    valid_until: Count


class ScheduleTrial(Input):
    job_id: Name
    ready: Count | None = None
    route: Name | None = None
    outage: Commitment | None = None


class Job(Input):
    alternates: list[Alternate] = Field(default_factory=list, max_length=4)
    id: Name
    resources: Resources
    minutes: Positive
    ready: Count
    due: Positive
    priority: Count = 1
    after: list[Name] = Field(default_factory=list, max_length=64)
    units: Positive = 1
    batch_size: Positive = 1
    minutes_per_unit: Positive = 1
    setup_min: Count = 0
    changeover_min: Count = 0
    transfer_min: Count = 0
    station: Name | None = None
    family: Name | None = None
    material_ready: Count | None = None
    skills: dict[Name, Name] = Field(default_factory=dict)
    qualified: bool = False
    qualified_at: Count = 0
    external: bool = False
    lead_min: Count | None = None


class Calendar(Input):
    zone: Name = "UTC"
    calendars: Calendars
    commitments: list[Commitment] = Field(default_factory=list, max_length=1000)

    @field_validator("zone")
    @classmethod
    def check_zone(cls, value):
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise ValueError("Choose an IANA time zone.") from exc
        return value


class Candidate(Input):
    id: Name
    orders: list[Name]
    priority: Count = 0
    requires: dict[Name, Name] = Field(default_factory=dict)
    ready_day: Count = 0
    qualified: bool = False
    kind: Literal["overtime", "outsource", "alternate", "acquisition"] | None = None
    annual_extras: dict[Name, Cents | None] = Field(default_factory=dict)
    initial_extras: dict[Name, Cents | None] = Field(default_factory=dict)


class CashFlow(Input):
    day: Count
    cents: int = Field(ge=-1_000_000_000_000, le=1_000_000_000_000)


class Cash(Input):
    selected: Name | None = None
    horizon_years: int | None = Field(default=None, ge=1, le=50)
    candidates: list[Candidate]
    annual_benefit_cents: dict[Name, Cents | None]
    annual_costs_cents: Cents | None
    capital_cents: Cents | None
    annual_extras: dict[Name, Cents | None] = Field(default_factory=dict)
    initial_extras: dict[Name, Cents | None] = Field(default_factory=dict)
    start_day: Count = 0
    discount_bps: Count | None = None
    flows: list[CashFlow] = Field(default_factory=list)
    flow_orders: list[Name] | None = Field(default=None, min_length=1, max_length=1000)
    flow_candidate: Name | None = None

    @model_validator(mode="after")
    def check_flow_scope(self):
        if not self.flows and (self.flow_orders is not None or self.flow_candidate is not None):
            raise ValueError("Specify covered orders or an investment only for dated cash flows.")
        if self.flow_candidate is not None and not any(c.id == self.flow_candidate for c in self.candidates):
            raise ValueError("Choose a listed investment for this dated estimate.")
        if self.flow_orders is not None:
            scope = set(self.flow_orders)
            if len(scope) != len(self.flow_orders) or scope - self.annual_benefit_cents.keys():
                raise ValueError("List each covered order once using its annual benefit ID.")
        return self


class Supplier(Input):
    currency: Currency | None = None
    reference: Name | None = None
    id: Name
    site: Name
    operation: Name
    parent: Name | None = None
    region: Name | None = None
    subcontractor: Name | None = None
    resource: Name | None = None
    spend: Cents | None = None
    demand: Count | None = None
    capacity: Count | None = None
    recovery_days: Count | None = None
    status: Name = "unknown"
    expires: Count = 0


class Part(Input):
    id: Name
    geometry: Name
    material: Name
    hand: Name
    revision: Name
    dimensions: Name | None = None
    interface: Name | None = None
    fit: Name | None = None
    function: Name | None = None
    finish: Name | None = None
    tolerance: Name | None = None
    duty: Name | None = None
    certification: Name | None = None
    maintenance: Name | None = None
    interchangeability: Name | None = None


class Occurrence(Input):
    id: Name
    parent: Name
    child: Name


class Charge(Input):
    currency: Currency | None = None
    id: Name
    amount: Cents
    included: bool = False


class OrderPosting(Input):
    order: Name
    reference: Name
    period: Name
    currency: Currency
    terms: Name
    units: Count
    returned: Count
    invoice_cents: Cents
    credit_cents: Cents
    posted_cents: Cents | None


class Ledger(Input):
    terms: Name | None = None
    lines: list[OrderPosting] = Field(default_factory=list, max_length=1000)
    baseline_day: Count | None = None
    action_day: Count | None = None
    expected_actual_cents: Cents | None = None
    baseline_ref: Name | None = None
    units: Count | None
    returned: Count | None
    baseline_each: Cents | None
    invoice_cents: Cents | None
    setup_cents: Cents | None
    credit_cents: Cents | None
    currency: Currency
    period: Name
    identified_cents: Cents | None = None
    committed_cents: Cents | None = None
    charges: list[Charge] = Field(default_factory=list)
    allocation: dict[Name, Count] = Field(default_factory=dict)
    disputed: bool = False
    comparable: bool = False
    cancelled: bool = False


class PlanningException(Input):
    category: Literal[
        "pending_evidence",
        "supplier_withdrawal",
        "duplicate_jobs",
        "reapproval",
        "delegated_absence",
        "failed_sync",
        "patch_rollback",
        "change_freeze",
        "disputed_outcome",
    ] = "pending_evidence"
    id: Name
    owner: Name
    version: Positive
    state: Literal["open", "resolved", "rejected", "withdrawn", "superseded"]
    apply_to: Positive
    due_day: Count
    reason: Name
    action: Name
    escalation: Name
    evidence: Name | None = None


class Portfolio(Calendar):
    trial: ScheduleTrial | None = None
    finance_currency: Currency | None = None
    jobs: list[Job] = Field(max_length=1000)
    skills: dict[Name, list[Name]] = Field(default_factory=dict)
    cash: Cash | None = None
    suppliers: list[Supplier] = Field(default_factory=list)
    outage_site: Name | None = None
    review_day: Count = 0
    parts: list[Part] = Field(default_factory=list)
    occurrences: list[Occurrence] = Field(default_factory=list)
    family_anchor: Name | None = None
    family_cost: dict[Name, Cents | None] = Field(default_factory=dict)
    ledger: Ledger | None = None
    exception: PlanningException | None = None


class Scope(Input):
    duty: Name | None
    criticality: Name | None
    allowed: list[Name]
    hazards: list[Name] = Field(default_factory=list)


class Use(Input):
    variant: Name | None = None
    program: Name | None = None
    equipment: Name | None = None
    occurrence: Name | None = None
    org: Literal["demo"]
    part: Name
    site: Name
    duty: Name
    revision: Name
    geometry: Name
    criticality: Name | None
    match: Literal["id", "filename", "missing"] = "missing"


class InspectionRequirement(Input):
    id: Name
    specification: Name
    method: Name
    unit: Name
    low: int = Field(ge=-100_000_000, le=100_000_000)
    high: int = Field(ge=-100_000_000, le=100_000_000)


class InspectionFinding(Input):
    id: Name
    specification: Name
    method: Name
    unit: Name
    value: int = Field(ge=-100_000_000, le=100_000_000)
    disposition: Literal["accepted", "rejected", "deviation"]
    reference: Name
    reviewer: Name
    review_day: Count


class Baseline(Input):
    checks: list[InspectionRequirement] = Field(default_factory=list, max_length=128)
    drawing: Name
    tolerance_um: Positive | None
    inspection: Name | None
    lot: Name | None
    prepared_by: Name | None
    grade: Name | None
    form: Name | None
    instructions: Name | None
    specification: Name | None
    bom: Name | None
    heat_treatment: Name | None = None
    tests: list[Name] = Field(default_factory=list)


class Movement(Input):
    location: Name | None = None
    kind: Literal["issue", "receipt", "reservation", "return", "backorder", "obsolete", "reversal"] | None = (
        None
    )
    promised_day: Count | None = None
    id: Name
    day: Count
    quantity: int = Field(ge=-100_000_000, le=100_000_000)
    confirmed: bool = False
    ordered_day: Count = 0
    reverses: Name | None = None
    consumes: Name | None = None


class Inventory(Input):
    location: Name | None = None
    missing_periods: list[Name] = Field(default_factory=list)
    service_test: Literal["pass", "fail"] | None = None
    owner_review: Name | None = None
    on_hand: Count
    reserved: Count
    events: list[list[int]] = Field(max_length=0)
    quarantined: Count = 0
    minimum: Count = 0
    expiry_day: Count | None = None
    expired_units: Count = 0
    horizon_day: Count = 0
    carrying_bps: Count | None = None
    unit_value_cents: Cents | None = None
    stops_work: bool = False
    redundant: bool | None = None
    loss_per_hour_cents: Cents | None = None
    lost_hours: Count | None = None
    expedite_cents: Cents | None = None
    reorder_point: Count | None = None
    minimum_lot: Positive = 1
    lead_days: list[Count] = Field(default_factory=list)


class Plant(Input):
    suspensions: Windows = Field(default_factory=list)
    qualification: Name | None = None
    name: Name
    site: Name
    approved_for: Name | None
    valid_through: Count | None
    status: Name
    valid_from: Count = 0
    qualified_site: Name | None = None
    min_mm: Count = 0
    max_mm: Positive = 1
    operation: Name | None = None
    material: Name | None = None
    item: Name | None = None


class SpareCost(Input):
    quantity: Positive
    currency: Currency
    baseline_cents: Cents | None
    freight_cents: Cents | None
    qualification_cents: Cents | None
    price_cents: Cents | None
    comparable: bool = False
    other_cents: dict[Name, Cents | None] = Field(default_factory=dict)


class Origin(Input):
    valid_through: Count | None = None
    reference: Name | None = None
    amount: Cents | None
    origin: Literal["local", "imported", "unknown"] = "unknown"
    reseller: Name | None = None


class Content(Input):
    total_cents: Cents | None
    rows: list[Origin]


Fingerprint = Annotated[str, StringConstraints(pattern="^[a-f0-9]{64}$")]


class Source(Input):
    use_sha256: Fingerprint | None = None
    movement_count: Count | None = None
    opening_units: int | None = Field(default=None, ge=-100_000_000, le=100_000_000)
    currency: Currency | None = None
    id: Name
    kind: Literal["synthetic"]
    revision: Name
    unit: Name
    quantity: Count
    closing_units: int = Field(default=0, ge=-100_000_000, le=100_000_000)
    total_cents: Cents | None = None


class Lot(Input):
    baseline_sha256: Fingerprint | None = None
    checks: list[InspectionFinding] = Field(default_factory=list, max_length=128)
    issuer: Name | None = None
    site: Name | None = None
    lot: Name
    inspection: Name
    accepted: bool
    expires: Count
    grade: Name
    form: Name
    specification: Name
    heat_treatment: Name | None = None
    tests: list[Name] = Field(default_factory=list)
    certificate: Name
    reviewer: Name


class SpareSchedule(Calendar):
    site: Name | None = None
    ready: Count
    due: Positive
    material_ready: Count | None
    setup_min: Count
    transport_min: Count
    skills: dict[Name, list[Name]] = Field(default_factory=dict)
    required_skills: dict[Name, Name] = Field(default_factory=dict)
    external: bool = False
    lead_min: Count | None = None


class Alternative(Input):
    horizon_day: Count | None = None
    route: Literal["stock", "original", "local", "on_demand"]
    plant: Name | None = None
    quantity: Positive
    currency: Currency
    valid_through: Count
    unit_cents: Cents | None
    carrying_cents: Cents | None
    qualification_cents: Cents | None
    freight_cents: Cents | None
    disposal_cents: Cents | None
    interruption_cents: Cents | None


class Spares(Input):
    release_day: Count | None = None
    outage_site: Name | None = None
    calendar: SpareSchedule | None = None
    alternatives: list[Alternative] = Field(default_factory=list, max_length=32)
    scope: Scope
    usages: list[Use] = Field(min_length=1, max_length=1000)
    baseline: Baseline
    evidence: Lot | None = None
    source: Source | None
    stock: Inventory
    movements: list[Movement] = Field(max_length=2000)
    review_day: Count
    commodity: Name
    plants: list[Plant]
    jobs: list[Annotated[dict[Name, Count | None], Field(min_length=1, max_length=16)]] = Field(
        min_length=1, max_length=200
    )
    free_minutes: dict[Name, Count | None] = Field(min_length=1, max_length=16)
    cost: SpareCost
    content: Content
    operation: Name | None = None
    item: Name | None = None
    material: Name | None = None
    size_mm: Positive = 1


class FamilyUse(Input):
    drawing: Name | None = None
    tolerance_um: Positive | None = None
    cavity: Name | None = None
    approved_fixtures: list[Name] = Field(default_factory=list)
    match: Literal["id", "filename", "missing"] = "missing"
    id: Name
    size: Name
    side: Literal["L", "R"]
    market: Name
    mesh: Name
    revision: Name
    unit: Literal["pair", "piece"]
    fixture: Name
    style: Name
    season: Name
    intent: Literal["trial", "prototype", "production"]
    size_system: Name | None = None
    width: Name | None = None
    colorway: Name | None = None
    component: Name | None = None
    fixture_revision: Name | None = None
    pieces_per_pair: Positive = 2


class Facility(Input):
    role: Literal["fixture", "finished_goods", "prototype"] | None = None
    permissions: list[Literal["trial", "prototype", "production"]] = Field(default_factory=list)
    external_id: Name | None = None
    entity: Name | None = None
    reviewer: Name | None = None
    evidence_digest: Name | None = None
    site: Name
    qualified_site: Name | None
    scope: Name
    status: Name
    expires: Count | None
    run_day: Count
    order_day: Count = 0
    transfer_day: Count = 0
    effective_day: Count = 0
    suspensions: Windows = Field(default_factory=list)
    market: Name | None = None
    qualified_market: Name | None = None
    process: Name | None = None
    qualified_process: Name | None = None
    line: Name | None = None
    qualified_line: Name | None = None


class ToolEvent(Input):
    id: Name
    day: Count
    kind: Literal["run", "scrap", "test", "service", "send", "receive", "return", "retire"]
    cycles: Count
    record: Name | None = None


class Reservation(Input):
    id: Name
    start: Count
    end: Positive
    cycles: Count


class Tool(Input):
    life_record: Name | None = None
    fixture: Name | None = None
    owner: Name | None = None
    custodian: Name | None = None
    machines: list[Name] = Field(default_factory=list)
    remaining_book_cents: Cents | None = None
    sunk_cents: Cents | None = None
    serial: Name
    enabled_sides: list[Literal["L", "R"]] = Field(max_length=2)
    rated: Positive
    counter: Count
    reserved: Count
    site: Name
    revision: Name
    events: list[ToolEvent] = Field(default_factory=list)
    reservations: list[Reservation] = Field(default_factory=list, max_length=1000)


class Chemistry(Input):
    issuer: Name | None = None
    method: Name | None = None
    reviewer: Name | None = None
    applies_to: list[Name] = Field(default_factory=list)
    list: Literal["RSL", "MRSL"]
    edition: Name
    site: Name
    lot: Name
    expires: Count
    reviewed: bool
    result: Literal["pass", "fail"] | None
    reference: Name
    review_day: Count = 0
    formulation: Name | None = None
    market: Name | None = None
    colorant: Name | None = None
    operation: Name | None = None


class Exemption(Input):
    reason: Name
    reviewer: Name


class Applicability(Input):
    required: list[Literal["RSL", "MRSL"]]
    lot: Name | None
    edition: Name | None
    exemptions: dict[Literal["RSL", "MRSL"], Exemption] = Field(default_factory=dict)
    formulation: Name | None = None
    market: Name | None = None
    colorant: Name | None = None
    operation: Name | None = None


class TransferReceipt(Input):
    id: Name
    day: Count
    site: Name


class Transfer(Input):
    fixture: Name | None = None
    receipts: list[TransferReceipt] = Field(default_factory=list)
    packing_day: Count | None = None
    inspection_plan: Name | None = None
    corrective_actions: list[Name] = Field(default_factory=list)
    from_site: Name | None = None
    inspection: Literal["pass", "fail"] | None = None
    authorized_by: Name | None = None
    departed_day: Count = 0
    received_day: Count = 0
    installed_day: Count = 0
    insert: Name
    reviewed_insert: Name | None
    first_article: Literal["pass", "fail"] | None
    to: Name
    received: bool
    state: Literal["received", "in_transit", "cancelled", "returned", "pending"] = "pending"
    unresolved: list[Name] = Field(default_factory=list)
    sample: dict[Name, Name] = Field(default_factory=dict)
    production: dict[Name, Name] = Field(default_factory=dict)
    change_reason: Name | None = None
    change_reviewed: bool = False


class ExchangeRate(Input):
    numerator: Positive
    denominator: Positive
    day: Count
    valid_until: Count


class Bid(Input):
    uses: list[Name] = Field(default_factory=list, max_length=1000)
    route: Name | None = None
    min_quantity: Positive | None = None
    max_quantity: Positive | None = None
    currency: Currency
    reporting_currency: Literal["USD"]
    amount_cents: Cents | None
    fx: ExchangeRate | None
    valid_until: Count
    quantity: Positive
    unit: Name
    site: Name
    revision: Name
    costs: dict[Name, Cents | None] = Field(default_factory=dict)
    included: list[Name] = Field(default_factory=list)


class Invoice(Input):
    fixture: Name | None = None
    use_id: Name | None = None
    event_day: Count | None = None
    scheduled_start: Count | None = None
    actual_start: Count | None = None
    rejected_left: Count | None = None
    rejected_right: Count | None = None
    rework_min: Count | None = None
    downtime_min: Count | None = None
    received: Count | None = None
    id: Name
    revision: Name
    cents: Cents | None
    currency: Currency
    site: Name
    order: Name
    accepted: Count
    cancelled: bool = False
    disputed: bool = False
    shipped: Count | None = None
    due: Count | None = None
    scrap: Count | None = None


class PairCount(Input):
    left: Count
    right: Count


class Option(Input):
    fee_included: bool = False
    action: Literal["reuse", "refurbish", "replace", "second tool", "outsource"]
    fee_cents: Cents | None
    stop_min: Count
    available_cycles: Count
    restored_cycles: Count = 0
    charges: dict[Name, Cents | None] = Field(default_factory=dict)
    included: list[Name] = Field(default_factory=list)


class ProductionCalendar(Calendar):
    material_ready: Count | None = None
    skills: dict[Name, list[Name]] = Field(default_factory=dict)
    required_skills: dict[Name, Name] = Field(default_factory=dict)
    packing_min: Count = 0
    freight_min: Count = 0
    receiving_min: Count = 0

    @model_validator(mode="after")
    def reserve_physical_tool(self):
        if self.tool not in self.resources:
            raise ValueError("Include the physical tool in every booking.")
        return self

    resources: Resources
    tool: Name
    ready: Count
    due: Positive
    batch_size: Positive = 1
    transfer_min: Count = 0


class Demand(Input):
    id: Name
    use_id: Name
    site: Name
    week: Positive
    quantity: Positive
    unit: Literal["piece", "pair"]


class RampWeek(Input):
    week: Positive
    available_minutes: Positive
    starts_per_hour: Positive
    starts: Positive
    first_pass_bps: int = Field(ge=0, le=10000)
    rework: Count
    recovered: Count
    scrap: Count
    left: Count
    right: Count


class ProcessTrial(Input):
    site: Name
    compound: Name
    density_kg_m3: Positive
    hardness: Name
    change_bps: int = Field(ge=-10000, le=100000)
    mold: Name
    cavities: Positive
    stages_min: dict[Name, Positive]
    finishing: Name
    scrap: Count
    rework: Count
    conditioning: Name | None = None
    bonding: Name | None = None
    inspection: Literal["pass", "fail"] | None = None
    before_um: list[Positive] = Field(min_length=3, max_length=3)
    after_um: list[Positive] = Field(min_length=3, max_length=3)
    density_range: Span
    supporting_runs: Count


class Tooling(Input):
    demand: list[Demand] = Field(default_factory=list, max_length=2000)
    ramp: list[RampWeek] = Field(default_factory=list, max_length=52)
    process_trial: ProcessTrial | None = None
    process: Name
    uses: list[FamilyUse] = Field(min_length=1, max_length=1000)
    facility: Facility
    tool: Tool
    evidence: list[Chemistry] = Field(max_length=1000)
    applicability: Applicability
    transfer: Transfer | None
    accepted_pairs: dict[Name, Positive] = Field(min_length=1, max_length=100)
    paired_yield_percent: Annotated[int, Field(ge=1, le=100)] | None
    shift_min: Count
    committed_min: Count
    minutes_per_start: Positive
    setup_min_per_size: Count
    cost_cents_per_start: Cents | None
    setup_cents_per_size: Cents | None
    target_cents_per_pair: Cents | None
    options: list[Option] = Field(min_length=1, max_length=5)
    bid: Bid | None = None
    order: Name | None = None
    invoices: list[Invoice] = Field(default_factory=list, max_length=1000)
    estimate_route: Name | None = None
    invoice_route: Name | None = None
    calendar: ProductionCalendar | None = None
    pieces: dict[Name, PairCount] = Field(default_factory=dict)

    @model_validator(mode="after")
    def distinct_options(self):
        if len({option.action for option in self.options}) != len(self.options):
            raise ValueError("Repeated tooling option.")
        if self.invoice_route and self.invoice_route not in {option.action for option in self.options}:
            raise ValueError("The illustrative invoice route is missing.")
        if self.estimate_route is not None and (
            not self.order
            or self.estimate_route not in {option.action for option in self.options}
            or self.invoices
        ):
            raise ValueError("Choose an order line and one route before adding any returned records.")
        return self


IndustrialTable = Literal["plants", "movements", "usages", "inspections", "offers"]
WorksheetTable = Literal["uses", "demand", "sites", "evidence", IndustrialTable]


class LotMeasurement(InspectionFinding):
    baseline_sha256: Fingerprint
    lot: Name
    certificate: Name
    issuer: Name
    site: Name


class WorksheetSource(Input):
    file_sha256: Annotated[str, StringConstraints(pattern="^[a-f0-9]{64}$")]
    csv: Annotated[str, StringConstraints(min_length=1, max_length=500_000)]


class SparePlan(Input):
    sheets: dict[IndustrialTable, WorksheetSource] = Field(default_factory=dict)
    spares: Spares
    portfolio: Portfolio


class ReturnedFile(Input):
    scenario_id: Name
    version: Positive
    input_sha256: Annotated[str, StringConstraints(pattern="^[a-f0-9]{64}$")]
    result_sha256: Annotated[str, StringConstraints(pattern="^[a-f0-9]{64}$")]
    file_sha256: Annotated[str, StringConstraints(pattern="^[a-f0-9]{64}$")]
    csv: Annotated[str, StringConstraints(min_length=1, max_length=500_000)]


class ToolPlan(Input):
    sheets: dict[Literal["uses", "demand", "sites", "evidence"], WorksheetSource] = Field(
        default_factory=dict
    )
    tooling: Tooling
    portfolio: Portfolio
    returns: ReturnedFile | None = None


class UsageReference(Input):
    usage_id: Name | None = None
    usage_version: Positive | None = None

    @model_validator(mode="after")
    def validate_reference(self):
        if (self.usage_id is None) != (self.usage_version is None):
            raise ValueError("Provide both usage ID and version.")
        return self


class StockCounts(Input):
    kind: Literal["stock"]
    on_hand: Count
    reserved: Count
    demand: Count


class PairCounts(Input):
    kind: Literal["pairs"]
    demand: Count
    yield_percent: Annotated[int, Field(ge=1, le=100)]
    capacity: Count | None = None


class StockCheck(StockCounts, UsageReference):
    pass


class PairCheck(PairCounts, UsageReference):
    pass


QuantityCheck = Annotated[StockCheck | PairCheck, Field(discriminator="kind")]


class StockDay(Input):
    day: int = Field(ge=1, le=3650)
    confirmed_receipts: Count
    additional_demand: Count
    unconfirmed_receipts: Count | None = None


class StockProjection(StockCounts):
    schedule: list[StockDay] | None = Field(default=None, min_length=1, max_length=365)

    @model_validator(mode="after")
    def chronological(self):
        rows = self.schedule or []
        if any(a.day >= b.day for a, b in zip(rows, rows[1:])):
            raise ValueError("Enter one total per day in increasing day order.")
        return self


class ProductionShift(Input):
    minutes: int = Field(ge=0, le=1440)
    setup_minutes: int = Field(ge=0, le=1440)
    minutes_per_start: int = Field(ge=1, le=1440)

    @model_validator(mode="after")
    def setup_fits(self):
        if self.setup_minutes > self.minutes:
            raise ValueError("Setup cannot take longer than the shift.")
        return self


class PairProjection(PairCounts):
    shift: ProductionShift | None = None

    @model_validator(mode="after")
    def one_source(self):
        if self.shift is not None and self.capacity is not None:
            raise ValueError("Choose either a start capacity or a shift calculation.")
        return self


class QuantityPlan(Input):
    quantity: Annotated[StockProjection | PairProjection, Field(discriminator="kind")]

    @property
    def sector(self) -> str:
        return "spares" if self.quantity.kind == "stock" else "tooling"


Plan = ToolPlan | SparePlan | QuantityPlan


class Preview(UsageReference):
    sector: Literal["spares", "tooling"]
    inputs: Plan

    @model_validator(mode="after")
    def validate_sector(self):
        if isinstance(self.inputs, QuantityPlan):
            if self.sector != self.inputs.sector:
                raise ValueError("Quantity inputs do not match the sector.")
        elif (self.sector == "spares") != isinstance(self.inputs, SparePlan):
            raise ValueError("Inputs do not match the sector.")
        return self


class Worksheet(Preview):
    table: WorksheetTable
    source: WorksheetSource | None = None

    @model_validator(mode="after")
    def full_plan(self):
        if isinstance(self.inputs, QuantityPlan):
            raise ValueError("Worksheets require a full scenario.")
        return self


class Create(Preview):
    preview_sha256: Annotated[str, StringConstraints(pattern="^[a-f0-9]{64}$")] | None = None
    title: Name
    command_id: Name | None = None


class Revision(Input):
    preview_sha256: Annotated[str, StringConstraints(pattern="^[a-f0-9]{64}$")] | None = None
    expected_version: Positive
    inputs: Plan
    title: Name | None = None
    usage_version: Positive | None = None


class Review(Input):
    expected_version: Positive
    input_sha256: Annotated[str, StringConstraints(pattern="^[a-f0-9]{64}$")]
    role: Literal["engineering", "quality", "sourcing"]
    decision: Literal["reviewed", "rejected"]
    reason: Name
    valid_days: Annotated[int, Field(ge=1, le=365)]
