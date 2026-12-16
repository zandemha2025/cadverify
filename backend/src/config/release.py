"""Runtime identity shared by API and worker processes."""

import os


def build_id() -> str:
    return (
        os.getenv("PROOFSHAPE_BUILD_ID")
        or os.getenv("RENDER_GIT_COMMIT")
        or os.getenv("GITHUB_SHA")
        or os.getenv("CI_COMMIT_SHA")
        or "unknown"
    )
