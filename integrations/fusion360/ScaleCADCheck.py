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
    if (tag != _key_tag(key) or site["api_origin"] != os.environ.get("FUSION_TEST_API")
            or site["web_origin"] != os.environ.get("FUSION_TEST_WEB")):
        raise ValueError("The local connection changed. Check the site and preview again.")
    return key


def _prepare():
    design, host = _design()
    api = client.local_origin(os.environ.get("FUSION_TEST_API", ""))
    web = client.local_origin(os.environ.get("FUSION_TEST_WEB", ""))
    key = _credentials()
    site = client.site_policy(api, web, key, host)
    export = step_export.capture(design, host)
    export["manifest"]["policy_sha256"] = site["policy_sha256"]
    return site, export, _key_tag(key), None


def _preview(site, export):
    return {"view": "preview", "source": export["manifest"], "size": len(export["bytes"]),
            "api": site["api_origin"], "site": site["site_id"], "web": site["web_origin"]}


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
        identity = step_export.identity(*_design())
        source = export["manifest"]
        if any(source[k] != v for k, v in identity.items()):
            raise ValueError("The document changed. Preview it again.")
        if action == "confirm" and manifest is None:
            manifest = {**source, "material_class": values["material"], "quantities": list(values["quantities"])}
        elif action != "retry" or manifest is None or values:
            raise ValueError("Preview the current document before changing an export.")
        try:
            answer = client.send_export(site, key, manifest, export["bytes"])
        except client.ScaleCadError as exc:
            if not exc.retryable:
                raise
            _pending = site, export, tag, manifest
            return {**_preview(site, export), "view": "unconfirmed", "material": manifest["material_class"],
                    "quantities": manifest["quantities"], "retry_after_s": exc.retry_after_s}
        _result = site, answer["receipt"], tag
        return {"view": "result", "label": manifest["label"], "revision": manifest["revision"],
                "model": view_model.build(site["web_origin"], answer["validation"], answer["cost"])}
    if action == "open" and _result:
        site, receipt, tag = _result
        link = client.confirm_link(site, _check_site(site, tag), receipt)
        if not webbrowser.open(link):
            raise ValueError("The local browser did not open the saved record.")
        return None
    raise ValueError("Preview the current document before sending it.")


class Incoming(adsk.core.HTMLEventHandler):
    def notify(self, args):
        try:
            response = _handle(args.action, json.loads(args.data or "{}"))
            if response:
                _send(response)
        except (ValueError, client.ScaleCadError) as exc:
            _send({"view": "error", "message": str(exc)})
        except Exception:
            _send({"view": "error", "message": "Check the active sample and local site configuration."})


class Closed(adsk.core.UserInterfaceGeneralEventHandler):
    def notify(self, args):
        _handle("cancel", {})


def _listen(event, handler):
    event.add(handler)
    _handlers.append((event, handler))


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
        _listen(args.command.execute, Execute())


def run(context):
    ui = adsk.core.Application.get().userInterface
    stop(context)
    command = ui.commandDefinitions.addButtonDefinition(CMD_ID, TITLE, "Local test with a saved synthetic design")
    _listen(command.commandCreated, Created())
    panel = ui.allToolbarPanels.itemById("SolidScriptsAddinsPanel")
    if panel:
        panel.controls.addCommand(command)


def stop(context):
    global _palette
    _handle("cancel", {})
    for event, handler in reversed(_handlers):
        if event.isValid:
            event.remove(handler)
    _handlers.clear()
    ui = adsk.core.Application.get().userInterface
    panel = ui.allToolbarPanels.itemById("SolidScriptsAddinsPanel")
    for item in (ui.palettes.itemById(PALETTE_ID), panel and panel.controls.itemById(CMD_ID),
                 ui.commandDefinitions.itemById(CMD_ID)):
        if item and item.isValid:
            item.deleteMe()
    _palette = None
