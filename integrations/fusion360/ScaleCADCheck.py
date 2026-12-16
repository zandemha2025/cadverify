"""Fusion host bridge for a local, manually started experiment."""

import hashlib
import json
import os
import webbrowser
from pathlib import Path

import adsk.core
import adsk.fusion

from . import scalecad_client as client
from . import step_export, view_model

PALETTE_ID = "ScaleCADPalette"
CMD_ID = "ScaleCADCheckCmd"
TITLE = "Preview ScaleCAD test export"
_handlers = []
_owned = []
_palette = None
_pending = None
_result = None


def _credentials():
    key = os.environ.get("FUSION_TEST_KEY", "").strip()
    if not key:
        raise ValueError("Start the local test with a temporary read-write key in the host process.")
    return key


def _design():
    app = adsk.core.Application.get()
    design = adsk.fusion.Design.cast(app.activeProduct)
    if not design or not design.rootComponent:
        raise ValueError("Open a saved sample design.")
    return design, app.version


def _key_tag(key):
    return hashlib.sha256(key.encode()).digest()


def _check_site(site, tag):
    key = _credentials()
    if (
        tag != _key_tag(key)
        or site["api_origin"] != os.environ.get("FUSION_TEST_API")
        or site["web_origin"] != os.environ.get("FUSION_TEST_WEB")
    ):
        raise ValueError("The local connection changed. Check the site and preview again.")
    return key


def _active_source(manifest):
    try:
        identity = step_export.identity(*_design())
    except (ValueError, RuntimeError, AttributeError):
        return False
    return all(manifest.get(k) == value for k, value in identity.items())


def _confirmed(source, values):
    lots = values.get("quantities")
    if (
        values.get("material") not in ("polymer", "aluminum", "steel", "stainless", "titanium")
        or not isinstance(lots, list)
        or not 1 <= len(lots) <= 10
        or any(type(n) is not int or not 1 <= n <= 1_000_000 for n in lots)
        or lots != sorted(set(lots))
    ):
        raise ValueError("Choose a material and up to ten distinct, increasing whole lot sizes.")
    return {**source, "material_class": values["material"], "quantities": list(lots)}


def _prepare():
    design, host = _design()
    api = client.local_origin(os.environ.get("FUSION_TEST_API", ""))
    web = client.local_origin(os.environ.get("FUSION_TEST_WEB", ""))
    key = _credentials()
    site = client.site_policy(api, web, key, host)
    export = step_export.capture(design, host)
    if not _active_source(export["manifest"]):
        raise ValueError("The active document changed during export. Preview the current sample again.")
    export["manifest"]["policy_sha256"] = site["policy_sha256"]
    return site, export, _key_tag(key), None


def _preview(site, export):
    return {
        "view": "preview",
        "source": export["manifest"],
        "size": len(export["bytes"]),
        "api": site["api_origin"],
        "site": site["site_id"],
        "web": site["web_origin"],
    }


def _send(message):
    if _palette and _palette.isValid:
        _palette.sendInfoToHTML("scalecad", json.dumps(message))


def _handle(action, values):
    global _pending, _result
    if action == "cancel":
        _pending = _result = None
        return {"view": "start"}
    if action == "preview":
        _pending = _result = None
        _pending = _prepare()
        site, export, _, _ = _pending
        return _preview(site, export)
    if action in {"confirm", "retry"} and _pending:
        site, export, tag, manifest = _pending
        _pending = None
        key = _check_site(site, tag)
        source = export["manifest"]
        if not _active_source(source):
            raise ValueError("The document changed. Preview it again.")
        if action == "confirm" and manifest is None:
            manifest = _confirmed(source, values)
        elif action != "retry" or manifest is None or values:
            raise ValueError("Preview the current document before changing an export.")
        try:
            answer = client.send_export(site, key, manifest, export["bytes"])
        except client.ScaleCadError as exc:
            if not exc.retryable:
                raise
            _pending = site, export, tag, manifest
            return {
                **_preview(site, export),
                "view": "unconfirmed",
                "material": manifest["material_class"],
                "quantities": manifest["quantities"],
                "retry_after_s": exc.retry_after_s,
            }
        _result = site, answer["receipt"], tag, manifest
        return {
            "view": "result",
            "source": manifest,
            "site": site["site_id"],
            "label": manifest["label"],
            "revision": manifest["revision"],
            "model": view_model.build(site["web_origin"], answer["validation"], answer["cost"]),
        }
    if action == "open" and _result:
        site, receipt, tag, source = _result
        resume = {"view": "resume", "source": source, "site": site["site_id"]}
        key = _check_site(site, tag)
        if not _active_source(source):
            return resume
        link = client.confirm_link(site, key, receipt)
        if not _active_source(source):
            return resume
        _check_site(site, tag)
        if not webbrowser.open(link):
            raise ValueError("The local browser did not open the saved record.")
        return {**resume, "view": "opened"}
    raise ValueError("Preview the current document before sending it.")


class Incoming(adsk.core.HTMLEventHandler):
    def notify(self, args):
        try:
            response = _handle(args.action, json.loads(args.data or "{}"))
            if response:
                _send(response)
        except (ValueError, client.ScaleCadError) as exc:
            _send({"view": "error", "message": str(exc)})
        except Exception:  # noqa: BLE001 - never echo host paths or connection details into HTML
            _send({"view": "error", "message": "Check the active sample and local site configuration."})


class Closed(adsk.core.UserInterfaceGeneralEventHandler):
    def notify(self, args):
        _handle("cancel", {})


def _listen(event, handler):
    event.add(handler)
    _handlers.append((event, handler))
    return event, handler


def _detach(binding):
    event, handler = binding
    if event.isValid:
        event.remove(handler)
    _handlers.remove(binding)


class CommandClosed(adsk.core.CommandEventHandler):
    def notify(self, args):
        _detach(self.execute_binding)
        _detach(self.destroy_binding)


class Execute(adsk.core.CommandEventHandler):
    def notify(self, args):
        global _palette
        _handle("cancel", {})
        if _palette and _palette.isValid:
            _palette.isVisible = True
            _send({"view": "start"})
            return
        ui = adsk.core.Application.get().userInterface
        html = (Path(__file__).resolve().parent / "palette.html").as_uri()
        _palette = ui.palettes.add(PALETTE_ID, TITLE, html, True, True, True, 420, 610, True)
        _listen(_palette.incomingFromHTML, Incoming())
        _listen(_palette.closed, Closed())


class Created(adsk.core.CommandCreatedEventHandler):
    def notify(self, args):
        closed = CommandClosed()
        closed.execute_binding = _listen(args.command.execute, Execute())
        closed.destroy_binding = _listen(args.command.destroy, closed)


def run(context):
    ui = adsk.core.Application.get().userInterface
    stop(context)
    panel = ui.allToolbarPanels.itemById("SolidScriptsAddinsPanel")
    if not panel:
        ui.messageBox("Open the Design workspace and restart the ScaleCAD test add-in.")
        return
    if (
        ui.commandDefinitions.itemById(CMD_ID)
        or panel.controls.itemById(CMD_ID)
        or ui.palettes.itemById(PALETTE_ID)
    ):
        ui.messageBox("A ScaleCAD command or panel is already loaded. Stop the other copy first.")
        return
    command = ui.commandDefinitions.addButtonDefinition(
        CMD_ID, TITLE, "Local test with a saved synthetic design"
    )
    _owned.append(command)
    _listen(command.commandCreated, Created())
    _owned.append(panel.controls.addCommand(command))


def stop(context):
    global _palette
    _handle("cancel", {})
    while _handlers:
        _detach(_handlers[-1])
    if _palette and _palette.isValid:
        _palette.deleteMe()
    _palette = None
    while _owned:
        item = _owned.pop()
        if item and item.isValid:
            item.deleteMe()
