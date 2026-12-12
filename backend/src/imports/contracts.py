"""The file exchange accepts strings for identifiers, quantities and exact decimal amounts."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

Source = Literal["sap", "windchill", "teamcenter", "mes", "sourcing", "quality"]
Name = Annotated[str, StringConstraints(min_length=1, max_length=160, pattern=r"^[^\x00-\x1F]+$")]
Sha256 = Annotated[str, StringConstraints(pattern="^[a-f0-9]{64}$")]
Count = Annotated[int, Field(ge=1, le=10000)]


def timestamp(value):
    if not isinstance(value, str) or "T" not in value:
        raise ValueError("Expected an ISO timestamp with UTC offset")
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        raise ValueError("Include a UTC offset")
    return parsed


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class Preview(Input):
    source: Source
    schema_version: Literal[1]
    as_of: Name
    cursor: Name
    complete: bool
    expected_rows: Count
    format: Literal["csv", "json"]
    content: Annotated[str, Field(min_length=1, max_length=8_000_000)]
    allowed_sites: list[Name] = Field(default_factory=list, max_length=250)
    mapping: dict[Name, Name] = Field(default_factory=dict, max_length=100)
    mapping_version: Name = "v1"
    quantity_totals: dict[Name, Name] = Field(default_factory=dict, max_length=100)
    currency_totals: dict[Name, Name] = Field(default_factory=dict, max_length=100)
    freshness_hours: Annotated[int, Field(ge=1, le=8760)] = 168
    catalog_revision: Name | None = None

    @field_validator("as_of")
    @classmethod
    def offset(cls, value):
        timestamp(value)
        return value

    @field_validator("schema_version", mode="before")
    @classmethod
    def version(cls, value):
        if type(value) is not int:
            raise ValueError("Schema version must be an integer")
        return value


class Publish(Input):
    digest: Sha256


class Restore(Publish):
    reason: Name


class Proposal(Input):
    digest: Sha256
    key: Name
    new_description: Name
    ticket: Name
    command_id: Name


class Decision(Input):
    signature: Sha256
    decision: Literal["review", "reject"]
    reason: Name


class Execute(Input):
    signature: Sha256
    authorize_local_simulation: bool
    simulate_timeout: bool = False
