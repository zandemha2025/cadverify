"""Preview legacy sources with --org ORG. Supply --apply PREVIEW_DIGEST to journal a matching preview."""
import argparse
import asyncio
import json

from src.db.engine import dispose_engine, get_session_factory
from src.services.usage_backfill import backfill


async def run(org: str, apply: str | None) -> None:
    try:
        async with get_session_factory()() as session:
            report = await backfill(session, org, apply_digest=apply)
            if apply:
                await session.commit()
        print(json.dumps(report, sort_keys=True))
    finally:
        await dispose_engine()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--org", required=True)
    parser.add_argument("--apply", help="Digest from the reviewed preview")
    args = parser.parse_args()
    asyncio.run(run(args.org, args.apply))
