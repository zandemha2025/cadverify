"""Static offline handoff for an isolated exercise. All dynamic text is escaped."""

from html import escape

from operations_drill import ERRORS, release_checks
from release_policy import LOCAL_REVIEW_HEADER, utc

STYLE = """
*{box-sizing:border-box}
body{margin:0;background:#f1f4f3;color:#182e2c;font:16px/1.55 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:66rem;margin:0 auto;padding:clamp(1rem,4vw,3rem)}
header{border-block-start:.3rem solid #126151}
header,section{padding:clamp(1rem,3vw,2rem);background:white;margin-block-end:1rem}
h1,h2,h3{line-height:1.2;letter-spacing:-.02em;margin:.4rem 0}
h1{font-size:clamp(1.65rem,4vw,2.45rem)}
h2{font-size:1.38rem}
h3{font-size:1.05rem}
p{margin:.6rem 0}
small,dt{color:#45625d;font-size:.9rem}
small{display:block}
code{font-size:.885rem}
.hold{background:#ffedce;color:#6a3104;border-inline-start:.3rem solid #a75200;padding:.8rem 1rem;margin:.8rem 0}
dl{display:grid;gap:.8rem;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr))}
dl{margin:1rem 0 0}
dl>div{border-block-start:1px solid #cdded9;padding-block-start:.5rem}
dd{margin:0;font-size:1.25rem;font-weight:650}
details{border-block-start:1px solid #cedbd7;margin-block-start:1rem}
summary{font-weight:650;color:#115a53;cursor:pointer;padding:.8rem 0}
summary:focus-visible{outline:3px solid #0754b9;outline-offset:3px}
ol,ul{padding-inline-start:1.25rem}
li{margin:.35rem 0}
"""


def text(value):
    return escape(str(value))


def facts(items):
    return (
        "<dl>"
        + "".join(f"<div><dt>{text(label)}</dt><dd>{text(value)}</dd></div>" for label, value in items)
        + "</dl>"
    )


def moment(instant):
    return utc(instant).strftime("%Y-%m-%d %H:%M:%S UTC")


def rows(data):
    return "<ul>" + "".join(f"<li>{text(v)}</li>" for v in data) + "</ul>"


def rollback_summary(release, candidate):
    try:
        issues = release_checks(release, candidate)
    except ERRORS:
        issues = ["incomplete"]
    if issues:
        return "The receipt lacks a verified recovery and restore."
    return ("The prior migrator refused the expanded schema. The drill kept traffic closed and started "
            "the old API with uvicorn in isolation. Its authenticated proxy returned the same CSV, "
            "but an anonymous link exposed a record under an incident hold. After restart, the candidate "
            "blocked that link and still served the other organization's record. The compatible build read the saved "
            "result and the later write on the original cluster. On a second cluster, the restored backup "
            "excluded that later write, reproduced both saved results and processed a new file. The held "
            "link stayed closed and the other link still worked in both recovery tests.")


def _findings(recovery, incident, release, candidate):
    old = incident["comparison"]["earlier"]
    current = incident["comparison"]["consistent"]
    expected = sum(t["expected"] for t in current.values())
    missing = sum(t["missing"] for t in old.values())
    differences = sum(t["missing"] + t["changed"] for t in current.values())
    additions = sum(t["additional"] for t in current.values())
    first, replacement = incident["invitations"]
    audit = incident["audit_export"]
    timing = recovery["timeline"]
    window = release["illustrative_window"]
    phases = release["observations"]
    diagnostic = release["diagnostic"]
    records = rows(
        f"{k.replace('_', ' ')} · expected {v['expected']}, current differences {v['missing'] + v['changed']}, "
        f"new activity {v['additional']}, older copy missing {old[k]['missing']}, changed {old[k]['changed']}"
        for k, v in current.items()
    )
    traffic = rows(
        f"{k.replace('_', ' ')} · HTTP {v['health_http']} and deep check {v['deep_http']}, "
        f"queue {v['depth']}, {'admitted' if v['admitted'] else 'blocked'}"
        for k, v in phases.items()
    )
    return f"""
<section><small>S09 · Recovery</small><h2>Which copy matches the checkpoint?</h2>
{
        facts(
            [
                ("Records at checkpoint", expected),
                ("Current missing or changed", differences),
                ("Missing on earlier copy", missing),
            ]
        )
    }
<p class="hold">Keep the older copy offline. Replaying restrictions did not recover the accepted quote or its review.</p>
<p>The current copy contains {
        additions
    } new records from local verification. The comparison covers {len(current)} tables through {
        moment(incident["checkpoint"])
    }. Work after this point is outside the comparison.</p>
<p>We retried the interrupted audit export. The same {audit["count"]} events returned in order.
The receipt is still pending. Confirm delivery before acknowledging it.</p>
<details><summary>Inspect recovery evidence</summary>
<p>Seven changed records stopped verification on a separate test copy. The restored copy passed
a read-only check of policy history, holds, file contents, disposal records, audit events and receipts.</p>
<p>Both holds on the older copy still protect the drawing and manifest. The two changed hold records
contain temporary reasons. Check the original register before releasing either hold.</p>
<p>Pending export SHA-256<br><code>{text(audit["digest"])}</code></p>
<p>The marker was {recovery["recovery_point_age_seconds"]:.3f} seconds old. Local verification took {
        recovery[
            "verified_seconds"
        ]:.3f} seconds. The exercise allows 24 hours of loss and eight hours for restoration. These limits carry no service commitment.</p>
{records}</details></section>
<section><small>S10 · Incident</small><h2>Wrong drawing sent to one exercise recipient</h2>
<p>We revoked revision B and kept its drawing and manifest on hold. Offline copies remain possible. Engineering, purchasing and quality each reviewed the changed geometry in C. Only C could be downloaded after recovery.</p>
{
        facts(
            [
                ("Initially released ZIP files", len(first["released"])),
                ("Detection", str(round(recovery["detection_seconds"], 3)) + " s"),
                ("Containment", str(round(recovery["containment_seconds"], 3)) + " s"),
            ]
        )
    }
<details><summary>Read internal draft and UTC timeline</summary>
<p class="hold">Unsent exercise draft. Communications approval and legal deadlines remain open.</p>
<p>{text(incident["internal_only"])}</p><p>Draft recorded {
        moment(incident["drafted_at"])
    }. Next internal update due {moment(incident["next_update"])}. Owner · {
        text(recovery["roles"]["communications"])
    }.</p>
{rows(k.replace("_", " ") + " · " + moment(v) for k, v in sorted(timing.items(), key=lambda x: utc(x[1])))}
<h3>Drawing and transfer checks</h3>
<p>The source CAD files and the files inside each ZIP matched their separate manifests.
Only the intended exercise recipient received the replacement.</p>
<p>Revision B · original CAD<br><code>{text(first["cad_sha256"])}</code></p>
<p>Revision C · replacement CAD<br><code>{text(replacement["cad_sha256"])}</code></p>
<p>Original manifest<br><code>{text(first["manifest"])}</code></p>
<h3>Exercise roles</h3>{rows(k.replace("_", " ") + " · " + v for k, v in recovery["roles"].items())}
<h3>Open work</h3>{rows(k.replace("_", " ") + " · " + v for k, v in recovery["follow_up"].items())}
</details></section>
<section><small>S11 · Isolated release</small><h2>Worker outage, fallback and restore</h2>
{
        facts(
            [
                ("Observed bad minutes", window["observed_bad"]),
                ("Unknown minutes", format(window["unknown"], ",")),
                ("Measured availability", "Unavailable"),
            ]
        )
    }
<p>The health endpoint returned HTTP {
        text(phases["stopped"]["health_http"])
    }. A diagnostic upload bypassed it. The job waited {diagnostic["queue_ms"]:,} ms and finished in {
        diagnostic["duration_ms"]:,} ms. This minute counts as bad even though the worker recovered.</p>
<p>The prior services still read and wrote results after migration. The candidate worker's scheduled review
checked one due usage. An immediate replay found no work. The drill checked the served web scripts and
compared the candidate heartbeat with a separate queue challenge.</p>
<p>{rollback_summary(release, candidate)} No live traffic switched.</p>
<details><summary>Inspect traffic decisions and queue depth</summary>
<p>The 30-day calculation charges all missing minutes to the internal budget of {
        window["budget_minutes"]
    } bad minutes. One experiment cannot establish uptime.</p>
{traffic}
<p>Compatible recovery build<br><code>{text(release["recovery"]["release"])}</code></p>
<p>Verified sources in the checkpoint<br>{text(release["checkpoint"]["sources"])}</p>
<p>Prior API and worker<br><code>{text(release["prior"]["release"])}</code></p>
<p>Prior web<br><code>{text(release["prior"].get("web_release", "Unrecorded"))}</code></p>
<p>Analysis result SHA-256<br><code>{text(release["candidate_result"]["csv_sha256"])}</code></p>
</details></section>"""


def render(index, *receipts):
    complete = index["completed"]
    title = "Local checks completed" if complete else "Incomplete exercise"
    lead = (
        "The recovery, incident and rollback checks ran against invented data. No site or customer has approved these results."
        if complete
        else "Keep restored services offline. Correct the failed steps and repeat in a fresh directory. A side database alone cannot establish recovery."
    )
    failures = ""
    if not complete:
        failures = (
            """<section><h2>Checks needing attention</h2>
<p>Verify the restored service before granting access. Review the failed step in the private log. Confirm the
retained file opens, the approved report downloads and a new calculation completes. Recheck revoked access
and the missing records list. Repeat the outage and rollback checks in the isolated lab.</p>
<h3>Recorded findings</h3>"""
            + rows(index["checks_failed"])
            + "</section>"
        )
    detail = _findings(*receipts, index["candidate"]) if complete else ""
    return f"""<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>{title} · ScaleCAD operations</title><style>{STYLE}</style></head><body><main>
<header>{LOCAL_REVIEW_HEADER}<h1>{title}</h1>
<p class="hold"><strong>Customer access on hold</strong> · No release authority</p>
<p>{lead}</p><small>Candidate <code>{text(index["candidate"])}</code></small></header>
{failures}{detail}
<section><h2>Before any customer launch</h2>
<p>Missing approvals · {text(", ".join(index["pending_reviewers"]).replace("_", " "))}.</p>
<p>Verify provider backups, recovery in approved staging, build signatures, image identity, service coverage and customer terms. Keep external connections disabled.</p>
<details><summary>Inspect receipt hashes</summary>
<p>Verify the complete bundle with the SHA-256 retained outside this directory. A digest alone cannot establish who produced the evidence.</p>
{"".join("<p>" + text(k) + "<br><code>" + text(v) + "</code></p>" for k, v in index["files"].items())}
</details></section>
</main></body></html>"""
