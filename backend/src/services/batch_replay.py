"""Match a lost ZIP submission to its original batch, without reading the ZIP."""
from __future__ import annotations

import hmac
from typing import TYPE_CHECKING, Any, Callable

if TYPE_CHECKING:
    from src.db.models import Batch


MANIFEST_DIGEST = "direct_upload_manifest_sha256"


def matches(
    batch: Batch,
    *,
    user_id: int,
    job_type: str,
    concurrency_limit: int,
    metadata: dict[str, Any],
    catalog_key: str,
    webhook_url: str | None,
    webhook_secret: str | None,
    open_secret: Callable[[str], tuple[str | None, bool]],
) -> bool:
    """The locked org-scoped upload identifies the bytes. Match the command too."""
    if (
        batch.user_id != user_id
        or batch.input_mode != "direct_upload"
        or batch.job_type != job_type
        or batch.concurrency_limit != concurrency_limit
        or batch.webhook_url != webhook_url
    ):
        return False

    saved = batch.manifest_json if batch.manifest_json is not None else {}
    if not isinstance(saved, dict):
        return False
    # A worker adds progress, failures and a board to this JSON. Compare only
    # submission data. Older rows retain parsed settings but no file digest.
    for key in ("direct_upload_manifest", "release_test_fault"):
        if (key in saved) != (key in metadata) or saved.get(key) != metadata.get(key):
            return False
    if MANIFEST_DIGEST in saved and (
        MANIFEST_DIGEST not in metadata or saved[MANIFEST_DIGEST] != metadata[MANIFEST_DIGEST]
    ):
        return False
    if job_type == "catalog":
        original, requested = saved.get(catalog_key), metadata.get(catalog_key)
        if not isinstance(original, dict) or not isinstance(requested, dict):
            return False
        # The worker re-evaluates the account's allowance when it prepares a run.
        if type(original.get("quantity")) is not int or any(
            key not in original or original[key] != value
            for key, value in requested.items() if key != "free"
        ):
            return False
    elif catalog_key in saved or catalog_key in metadata:
        return False

    if not batch.webhook_secret:
        return not webhook_url and not (webhook_secret or "").strip()
    if not webhook_secret:
        return False
    try:
        original_secret, _ = open_secret(batch.webhook_secret)
    except ValueError:
        return False
    return original_secret is not None and hmac.compare_digest(original_secret.encode(), webhook_secret.encode())
