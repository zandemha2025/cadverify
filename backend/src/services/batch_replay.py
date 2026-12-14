"""Match a lost ZIP submission to its original batch, without reading the ZIP."""
from __future__ import annotations

import hmac
from typing import TYPE_CHECKING, Any, Callable

if TYPE_CHECKING:
    from src.db.models import Batch, DirectUpload


MANIFEST_DIGEST = "direct_upload_manifest_sha256"


def _matches_attachment(batch: Batch, upload: DirectUpload) -> bool:
    if upload.batch_id is None or upload.batch_id != batch.id or upload.org_id != batch.org_id:
        return False
    if batch.input_mode == "direct_upload":
        return upload.status in {"attached", "preparing", "failed"}
    # Preparation commits the verified items and changes input_mode to zip so
    # the coordinator reads extracted files. A posted ZIP lacks this checkpoint.
    if batch.input_mode != "zip" or upload.prepared_at is None or upload.checksum_verified_at is None:
        return False
    if upload.status == "consumed":
        return upload.consumed_at is not None
    if upload.status == "failed":
        return upload.terminal_at is not None
    return upload.status == "prepared"


def matches(
    batch: Batch,
    *,
    upload: DirectUpload,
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
        or not _matches_attachment(batch, upload)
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
