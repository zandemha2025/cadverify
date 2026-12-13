"""Keep built-in examples separate from operational source snapshots."""

import os
import re

from src.config.production import is_production

from . import worksheet

MARKER = worksheet.PRACTICE_MARKER


def local_signing_key() -> bytes | None:
    key = os.getenv("LOCAL_IMPORT_SIGNING_KEY", "")
    if (
        is_production()
        or os.getenv("ENABLE_LOCAL_IMPORT_SANDBOX") != "1"
        or os.getenv("APP_ENV") not in ("local", "test")
        or len(key) < 32
    ):
        return None
    return key.encode()


def is_example(cursor: str, training: bool | None) -> bool:
    # Older examples used this reserved cursor before they carried a practice field.
    return bool(training or re.fullmatch(r"local-\d{4}-\d{2}-\d{2}", cursor))


def fictional(batch) -> bool:
    if batch.source == "worksheet":
        return worksheet.is_practice(batch.report["worksheet"])
    return is_example(batch.cursor, batch.settings.get("training"))


def restriction(training: bool, active_origins: frozenset[bool]) -> str | None:
    if training and not local_signing_key():
        return "Fictional examples are preview only. Publication requires a separate local training sandbox."
    if active_origins - {training}:
        return "Keep fictional and ordinary sources separate. Use another organization for practice."
    return None
