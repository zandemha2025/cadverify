"""Local Fusion API client. The add-in uses site_policy, send_export and confirm_link.
The earlier direct and multipart transport tests still exercise check_part separately.
"""
from __future__ import annotations

import hashlib
import http.client
import json
import math
import re
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime
from urllib.parse import urlsplit

# Above this size the direct web path is skipped for the resumable
# uploads+checks flow: the server's web memory gate sits around ~9 MB STEP
# on a 4 GB deployment (docs/BIG_FILES.md), so 5 MB of STEP is the honest
# switchover with margin.
DIRECT_STEP_LIMIT_BYTES = 5 * 1024 * 1024

_USER_AGENT = "scalecad-fusion-local/0.2"


class ScaleCadError(Exception):
    """An error with plain-words guidance attached (``advice``)."""

    def __init__(self, message: str, advice: str = "", status: int | None = None,
                 retry_after_s: float | None = None, *, retryable: bool = False):
        super().__init__(message)
        self.advice = advice
        self.status = status
        self.retry_after_s = retry_after_s if retry_after_s and math.isfinite(retry_after_s) and retry_after_s > 0 else None
        self.retryable = retryable or status in (408, 429, 500, 502, 503, 504)


def _advice_for(status: int, code: str | None) -> str:
    if status == 401:
        return "ScaleCAD rejected the API key — re-paste it from Settings → Developer in the web app."
    if status == 403 and code == "api_key_read_only":
        return "This key is read-only. Make a read+write key in Settings → Developer."
    if status == 403 and code == "user_validation_cap_exceeded":
        return "This month's checks are used up on the plan. The limit resets on the shown date, or upgrade."
    if status == 403 and code == "api_key_org_mismatch":
        return "The key belongs to a different organization than your current one."
    if status == 429:
        return "Please wait and retry this export."
    if status == 504:
        return "The part was too heavy to analyze in one pass. Try again, or run it in the web app with a narrowed process set."
    if status == 413:
        return "Choose a smaller synthetic sample."
    return ""


def local_origin(origin):
    try:
        port = urlsplit(origin).port
        if port and origin == f"http://127.0.0.1:{port}":
            return origin
    except (ValueError, TypeError):
        pass
    raise ScaleCadError("Only a configured loopback origin is available in this experiment.")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ScaleCadError("A redirect was refused. Confirm the local site configuration.")


def _request(origin: str, method: str, path: str, api_key: str,
             body: bytes | None = None, headers: dict | None = None,
             timeout_s: float = 120.0) -> tuple[int, dict, bytes]:
    if not path.startswith("/api/v1/") or "\r" in api_key or "\n" in api_key:
        raise ScaleCadError("Invalid local request.")
    url = local_origin(origin) + path
    req = urllib.request.Request(url, data=body, method=method)
    req.add_header("Authorization", f"Bearer {api_key}")
    req.add_header("User-Agent", _USER_AGENT)
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())
        with opener.open(req, timeout=timeout_s) as resp:
            return resp.status, dict(resp.headers), resp.read()
    except urllib.error.HTTPError as e:
        code = None
        try:
            doc = json.loads(e.read())
            code = doc.get("code") or (doc.get("detail") or {}).get("code")
        except (AttributeError, ValueError, OSError, http.client.HTTPException):
            code = None
        retry_after = None
        ra = e.headers.get("Retry-After") if e.headers else None
        if ra:
            try:
                retry_after = float(ra)
            except ValueError:
                pass
        raise ScaleCdErrorFromStatus(e.code, code, "Local request refused", retry_after) from None
    except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.IncompleteRead):
        raise ScaleCadError("No complete reply from the local test site.", retryable=True) from None


def ScaleCdErrorFromStatus(status: int, code, detail, retry_after_s):
    return ScaleCadError(
        f"{detail} (HTTP {status}).",
        advice=_advice_for(status, code), status=status, retry_after_s=retry_after_s,
    )


# ---------------------------------------------------------------------------
# multipart (stdlib)
# ---------------------------------------------------------------------------

def multipart_body(field_name: str, filename: str, content: bytes,
                   content_type: str, form_fields: dict | None = None) -> tuple[bytes, str]:
    boundary = "scalecad" + uuid.uuid4().hex
    parts: list[bytes] = []
    for name, value in (form_fields or {}).items():
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode())
    parts.append(
        (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{field_name}\"; "
         f"filename=\"{filename}\"\r\nContent-Type: {content_type}\r\n\r\n").encode())
    parts.append(content)
    parts.append(f"\r\n--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


# ---------------------------------------------------------------------------
# the two check calls
# ---------------------------------------------------------------------------

def check_part(origin: str, api_key: str, step_bytes: bytes, filename: str,
               quantities: str = "50,5000", region: str = "US",
               material_class: str | None = None,
               friction_log=None) -> dict:
    """Validate + cost one part. Returns {validation, cost} dicts.

    Chooses the direct path for small files and the resumable uploads+checks
    flow above DIRECT_STEP_LIMIT_BYTES (or on 413), mirroring the web app.
    """
    check_id = str(uuid.uuid4())
    started = time.monotonic()
    if len(step_bytes) <= DIRECT_STEP_LIMIT_BYTES:
        try:
            validation = _direct_validate(origin, api_key, step_bytes, filename, check_id)
            cost = _direct_cost(origin, api_key, step_bytes, filename, check_id,
                                quantities, region, material_class)
            _friction(friction_log, "check_ok", bytes=len(step_bytes),
                      ms=int((time.monotonic() - started) * 1000), path="direct")
            return {"validation": validation, "cost": cost}
        except ScaleCadError as e:
            if e.status != 413:
                raise
    result = _resumable_check(origin, api_key, step_bytes, filename, check_id,
                              quantities, region, material_class, friction_log)
    _friction(friction_log, "check_ok", bytes=len(step_bytes),
              ms=int((time.monotonic() - started) * 1000), path="resumable")
    return result


def _direct_validate(origin, api_key, step_bytes, filename, check_id) -> dict:
    body, ctype = multipart_body("file", filename, step_bytes, "application/step")
    _status, _hdrs, payload = _request(
        origin, "POST", "/api/v1/validate", api_key, body,
        headers={"Content-Type": ctype, "X-Part-Check-ID": check_id, "Accept": "application/json"})
    return json.loads(payload)


def _direct_cost(origin, api_key, step_bytes, filename, check_id,
                 quantities, region, material_class) -> dict:
    form = {"qty": quantities, "region": region}
    if material_class:
        form["material_class"] = material_class
    body, ctype = multipart_body("file", filename, step_bytes, "application/step", form)
    _status, _hdrs, payload = _request(
        origin, "POST", "/api/v1/validate/cost", api_key, body,
        headers={"Content-Type": ctype, "X-Part-Check-ID": check_id, "Accept": "application/json"})
    return json.loads(payload)


def _sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _resumable_check(origin, api_key, step_bytes, filename, check_id,
                     quantities, region, material_class, friction_log) -> dict:

    # 1. open the upload
    meta = json.dumps({
        "purpose": "part", "filename": filename,
        "content_type": "application/step", "size_bytes": len(step_bytes),
        "checksum_sha256": _sha256_hex(step_bytes),
    }).encode()
    _status, _hdrs, payload = _request(
        origin, "POST", "/api/v1/uploads/multipart", api_key, meta,
        headers={"Content-Type": "application/json", "Accept": "application/json",
                 "Idempotency-Key": str(uuid.uuid4())})
    upload = json.loads(payload)
    upload_id = upload.get("upload_id") or upload.get("id")

    # 2. PUT the parts (relay form; presigned URLs would carry their own host)
    part_size = int(upload.get("part_size_bytes") or 8 * 1024 * 1024)
    part_size = max(part_size, 1)
    for n, offset in enumerate(range(0, len(step_bytes), part_size), start=1):
        chunk = step_bytes[offset:offset + part_size]
        path = upload.get("parts", {}).get(str(n)) if isinstance(upload.get("parts"), dict) else None
        if path:
            raise ScaleCadError("The experiment cannot send STEP bytes to an external upload host.")
        else:
            _request(origin, "PUT", f"/api/v1/uploads/{upload_id}/parts/{n}",
                     api_key, chunk, headers={"Content-Type": "application/octet-stream"})

    # 3. complete, then start the check
    complete_url = upload.get("complete_url") or f"/api/v1/uploads/{upload_id}/complete"
    _status, _hdrs, payload = _request(origin, "POST", complete_url, api_key, b"{}",
                                       headers={"Content-Type": "application/json", "Accept": "application/json"})
    _friction(friction_log, "upload_complete", bytes=len(step_bytes), parts=(
        (len(step_bytes) + part_size - 1) // part_size))
    body = {"direct_upload_id": upload_id, "qty": quantities, "region": region}
    if material_class:
        body["material_class"] = material_class
    _status, _hdrs, payload = _request(
        origin, "POST", "/api/v1/checks", api_key, json.dumps(body).encode(),
        headers={"Content-Type": "application/json", "Accept": "application/json"})
    check = json.loads(payload)
    check_path = (check.get("poll_url") or f"/api/v1/checks/{check.get('id') or check.get('check_id')}").strip()

    # 4. poll, with the honest ETA endpoint alongside
    deadline = time.monotonic() + 900.0
    while time.monotonic() < deadline:
        _status, _hdrs, payload = _request(origin, "GET", check_path, api_key,
                                           headers={"Accept": "application/json"})
        doc = json.loads(payload)
        status = doc.get("status")
        if status in ("done", "complete", "succeeded", "finished"):
            _friction(friction_log, "check_done", path="resumable")
            return {"validation": _unwrap(doc), "cost": _unwrap(doc), "raw": doc}
        if status in ("failed", "error"):
            raise ScaleCadError("The check failed on the server.", advice=doc.get("error") or "")
        time.sleep(2.0)
    raise ScaleCadError("The check did not finish in 15 minutes.",
                        advice="The file may be very heavy; try the web app with a narrowed process set.")


def _unwrap(doc: dict) -> dict:
    for key in ("result", "response", "check"):
        inner = doc.get(key)
        if isinstance(inner, dict):
            return inner
    return doc


def _friction(log, event: str, **fields):
    """Instrumentation for the activation gate: a local JSONL file the user
    can share; nothing leaves the machine automatically."""
    if log is None:
        return
    try:
        import datetime
        import os

        os.makedirs(os.path.dirname(log), exist_ok=True)
        with open(log, "a", encoding="utf-8") as fh:
            fh.write(json.dumps({"t": datetime.datetime.now().isoformat(timespec="seconds"),
                                 "event": event, **fields}) + "\n")
    except (OSError, ValueError, TypeError):
        return


def _local_reply(data):
    try:
        result = json.loads(data)
    except (UnicodeError, json.JSONDecodeError):
        raise ScaleCadError("Incomplete reply from the local test site.", retryable=True) from None
    if not isinstance(result, dict):
        raise ScaleCadError("Invalid reply from the local test site.")
    return result


def site_policy(api, web, key, host):
    _, _, raw = _request(api, "GET", "/api/v1/fusion/policy", key)
    site = _local_reply(raw)
    versions = site.get("host_versions")
    try:
        stamp = site["expires_at"]
        if stamp.endswith("Z"):  # Fusion test hosts can embed Python 3.10.
            stamp = stamp[:-1] + "+00:00"
        expiry = datetime.fromisoformat(stamp)
        active = expiry.tzinfo is not None and expiry > datetime.now(expiry.tzinfo)
    except (AttributeError, KeyError, TypeError, ValueError):
        active = False
    if (
        site.get("api_origin") != local_origin(api)
        or site.get("web_origin") != local_origin(web)
        or site.get("mode") != "local_experiment"
        or not active
        or not isinstance(versions, list)
        or host not in versions
        or any(
            not isinstance(item, str) or not re.fullmatch(r"[^\s\x00-\x1f]{1,384}", item)
            for item in [site.get("site_id"), *versions]
        )
        or not isinstance(site.get("policy_sha256"), str)
        or not re.fullmatch("[a-f0-9]{64}", site["policy_sha256"])
    ):
        raise ScaleCadError("Check the local site, browser, Fusion build and policy expiry.")
    return site


def send_export(site, key, manifest, raw):
    api = site["api_origin"]
    current = site_policy(api, site["web_origin"], key, manifest["host_version"])
    if (current != site or manifest["policy_sha256"] != current["policy_sha256"]
            or manifest["artifact_sha256"] != hashlib.sha256(raw).hexdigest()):
        raise ScaleCadError("Source or policy changed. Preview again.")
    body, mime = multipart_body("file", "export.step", raw, "application/step",
                                {"manifest": json.dumps(manifest)})
    _, _, payload = _request(api, "POST", "/api/v1/fusion/exports", key, body,
                             headers={"Content-Type": mime, "X-Part-Check-ID": str(uuid.uuid4())})
    result = _local_reply(payload)
    receipt = result.get("receipt") or {}
    saved = (result.get("cost", {}).get("saved") or {}).get("id")
    if (any(receipt.get(k) != v for k, v in manifest.items()) or receipt.get("site_id") != site["site_id"]
            or receipt.get("demand_created") is not False or not re.fullmatch(r"[0-9A-HJKMNP-TV-Z]{26}", saved or "")
            or receipt.get("browser_url") != site["web_origin"] + "/app/parts/records/" + saved):
        raise ScaleCadError("The receipt does not match this export.")
    return result


def confirm_link(site, key, receipt):
    if not re.fullmatch(r"[0-9A-HJKMNP-TV-Z]{26}", receipt["id"]):
        raise ScaleCadError("Check the local receipt.")
    _, _, data = _request(site["api_origin"], "GET", "/api/v1/fusion/exports/" + receipt["id"], key)
    if (_local_reply(data) != receipt or not re.fullmatch(
            re.escape(local_origin(site["web_origin"])) + r"/app/parts/records/[0-9A-HJKMNP-TV-Z]{26}",
            receipt["browser_url"])):
        raise ScaleCadError("This export is no longer current.")
    return receipt["browser_url"]
