"""What this deployment can say about where data lives, from its configuration.

GET /api/v1/deployment (public, no sign-in) feeds the public Security, Privacy
and Data processing pages and the in-app Files and data page, so they state
only what the running configuration makes true:

- ``file_storage`` and ``direct_upload_storage``: saved files and incoming
  uploads use separate settings. The S3 adapter requests SSE-KMS when a key
  is configured. A custom endpoint's signing region says nothing about location.
- ``declared``: facts the code can't see (hosting provider and region, encryption
  at rest of the database and disks, backup retention). They come only from
  operator-set variables (DEPLOYMENT_HOSTING, DEPLOYMENT_DATA_REGION,
  DEPLOYMENT_ENCRYPTION_AT_REST, DEPLOYMENT_BACKUP_RETENTION_DAYS); when unset
  the answer is null and the pages say it isn't stated, never a guess.

Never returned: bucket names, endpoint URLs or hostnames, account ids, ARNs,
keys or any other credential. The store's own settings are reduced to a kind,
a region code and an encryption flag; an operator's declared text is limited to
plain words and refused outright if it looks like a URL, a hostname or IP
address, an ARN, an account id, an email address or a key, or if it repeats
one of the store's own settings (bucket, prefix, endpoint host, key id).
"""
from __future__ import annotations

import os
import re

from fastapi import APIRouter, Response

from src.config.production import is_production
from src.storage import DirectUploadStoreConfigurationError, get_direct_upload_store, selected_backend

router = APIRouter(tags=["deployment"])

# Plain words only: letters, digits, spaces and light punctuation (no ":", "/",
# "@" or "=" so no URL, ARN, email or key=value can be formed).
_TEXT = re.compile(r"[^\w .,;()&'’-]")
# Shapes that must never be published even after the character filter.
_SECRET_LIKE = re.compile(
    r"https?|s3\b|\barn\b|amazonaws|\.com\b|\.net\b|\.io\b|bucket"  # locations
    r"|\d{10,}"  # account ids and other long numbers
    r"|[A-Za-z0-9_\-]{24,}"  # tokens and keys
    # Hostnames and domains (fly.dev, minio.internal): a dot between a name and a
    # label of two or more characters. "U.S." and "v1.2" stay plain words.
    r"|[A-Za-z0-9\-]\.[A-Za-z][A-Za-z0-9\-]"
    r"|\b\d{1,3}(?:\.\d{1,3}){3}\b"  # IPv4 addresses
    r"|\blocalhost\b",
    re.IGNORECASE,
)

# The store's own settings: none of them is ever published, even when an operator
# writes one into a declared fact by mistake and it reads as plain words.
_STORE_SETTINGS = (
    "OBJECT_STORE_S3_BUCKET",
    "OBJECT_STORE_S3_PREFIX",
    "OBJECT_STORE_S3_KMS_KEY_ID",
    "DIRECT_UPLOAD_S3_BUCKET",
    "DIRECT_UPLOAD_S3_PREFIX",
    "DIRECT_UPLOAD_S3_KMS_KEY_ID",
)
_SDK_ENDPOINTS = ("AWS_ENDPOINT_URL_S3", "AWS_ENDPOINT_URL")
_STORE_ENDPOINTS = ("OBJECT_STORE_S3_ENDPOINT", "DIRECT_UPLOAD_S3_ENDPOINT", *_SDK_ENDPOINTS)
_REGION = re.compile(
    r"(?:af|ap|ca|cn|eu|il|me|mx|sa|us)(?:-gov)?-(?:central|east|west|(?:north|south)(?:east|west)?)-[1-9]"
)


def _store_values() -> list[str]:
    """The configured bucket names, prefixes, key id and endpoint hosts (and each
    endpoint's first label, e.g. a bucket or account in a virtual-host name)."""
    from urllib.parse import urlsplit

    values = [os.getenv(name, "").strip().strip("/") for name in _STORE_SETTINGS]
    for name in _STORE_ENDPOINTS:
        raw = os.getenv(name, "").strip()
        try:
            host = urlsplit(raw if "://" in raw else f"//{raw}").hostname or ""
        except ValueError:
            host = ""
        values += [host, host.split(".", 1)[0]]
    return [v.lower() for v in values if len(v) >= 3]


def _repeats_store_setting(text: str) -> bool:
    low = text.lower()
    return any(value in low for value in _store_values())


def _declared_text(name: str) -> str | None:
    raw = os.getenv(name, "").strip()
    if not raw or _SECRET_LIKE.search(raw) or _repeats_store_setting(raw):
        return None
    clean = " ".join(_TEXT.sub("", raw).split())[:200].strip()
    if not clean or _SECRET_LIKE.search(clean) or _repeats_store_setting(clean):
        return None
    return clean


def _declared_days(name: str) -> int | None:
    raw = os.getenv(name, "").strip()
    if not raw.isdigit():
        return None
    days = int(raw)
    return days if 0 < days <= 3650 else None


def _s3_storage(prefix: str) -> dict:
    custom = any(os.getenv(name, "").strip() for name in (f"{prefix}_ENDPOINT", *_SDK_ENDPOINTS))
    bucket = os.getenv(f"{prefix}_BUCKET", "").strip()
    region = os.getenv(f"{prefix}_REGION", "").strip()
    kms = bool(os.getenv(f"{prefix}_KMS_KEY_ID", "").strip())
    if not bucket or custom or not _REGION.fullmatch(region) or _repeats_store_setting(region):
        region = None
    return {
        "kind": "s3",
        "region": region,
        "encryption": "sse-kms" if kms else None,
        "s3_compatible": custom,
    }


def file_storage() -> dict:
    if selected_backend() == "s3":
        return _s3_storage("OBJECT_STORE_S3")
    return {"kind": "local", "region": None, "encryption": None, "s3_compatible": False}


def _direct_upload_storage() -> dict | None:
    if selected_backend() == "local":
        return None if is_production() else file_storage()
    try:
        # Validate the same isolation and required settings as an upload. The
        # factory constructs the S3 adapter without opening a client.
        get_direct_upload_store()
    except DirectUploadStoreConfigurationError:
        return None
    return _s3_storage("DIRECT_UPLOAD_S3")


def deployment_facts() -> dict:
    return {
        "file_storage": file_storage(),
        "direct_upload_storage": _direct_upload_storage(),
        "declared": {
            "hosting": _declared_text("DEPLOYMENT_HOSTING"),
            "data_region": _declared_text("DEPLOYMENT_DATA_REGION"),
            "encryption_at_rest": _declared_text("DEPLOYMENT_ENCRYPTION_AT_REST"),
            "backup_retention_days": _declared_days("DEPLOYMENT_BACKUP_RETENTION_DAYS"),
        },
    }


@router.get("/deployment")
async def get_deployment_facts(response: Response) -> dict:
    response.headers["Cache-Control"] = "public, max-age=300"
    return deployment_facts()
