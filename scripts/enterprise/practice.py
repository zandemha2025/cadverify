"""Open a temporary ScaleCAD workshop with fictional accounts and local services."""

from __future__ import annotations

import argparse
import os
import signal
import tempfile
from pathlib import Path

from workspace_lab import Lab, git


def practice(minutes: int, *, check: bool) -> None:
    revision = git("rev-parse", "HEAD")
    with tempfile.TemporaryDirectory(prefix="sc-practice-", dir="/tmp") as folder:
        base = Path(folder)
        lab = Lab(base, base / "practice", revision)
        with lab.resources:
            print("Preparing a local copy of ScaleCAD. Use sample data only.", flush=True)
            lab.start()
            print("Opening Chromium. Close the practice guide or press Ctrl+C here to finish.", flush=True)
            lab.process(
                "practice",
                ["node", "scripts/enterprise/practice-browser.mjs"],
                lab.root,
                extra={
                    "DATABASE_URL": lab.private["DATABASE_URL"],
                    "E2E_ARTIFACT_DIR": str(lab.out),
                    "PRACTICE_MINUTES": str(minutes),
                    "PRACTICE_CHECK": "1" if check else "0",
                },
                timeout=minutes * 60 + 240,
            )
    print("Practice closed. The temporary database and workspace were removed.", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--minutes", type=int, default=45, help="Practice time after setup, from 2 to 120 minutes."
    )
    parser.add_argument(
        "--check", action="store_true", help="Exercise all four tasks in a visible test window, then close."
    )
    args = parser.parse_args()
    if not 2 <= args.minutes <= 120:
        parser.error("Choose a duration between 2 and 120 minutes.")
    if os.getuid() == 0:
        parser.error("PostgreSQL requires a non-root user.")
    os.umask(0o077)

    def interrupt(*_):
        raise KeyboardInterrupt()

    signal.signal(signal.SIGTERM, interrupt)
    try:
        practice(args.minutes, check=args.check)
    except KeyboardInterrupt:
        print("Practice interrupted. The temporary workspace was removed.")
    except RuntimeError as error:
        parser.exit(
            1, f"{error}. Run workspace_lab.py in a new evidence folder with --only practice for details.\n"
        )


if __name__ == "__main__":
    main()
