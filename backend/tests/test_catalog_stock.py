"""Catalog stock defaults are separate from ordinary body pricing."""

from src.services.catalog_bodies import weldment_stock


def test_only_unanswered_weldment_stock_defaults_to_steel():
    assert weldment_stock("weldment", None) == ("steel", "weldment_default")
    for declared in ("steel", "polymer", "aluminum"):
        assert weldment_stock("weldment", declared) == (declared, "file")


def test_ordinary_bodies_do_not_use_weldment_stock():
    for declared in (None, "steel", "polymer"):
        assert weldment_stock("assembly", declared) is None
