"""Load the built add-in in an empty lab directory and stand in for the host SDK only."""

import importlib
import json
import subprocess
import sys
import types
import zipfile
from pathlib import Path
from types import SimpleNamespace as Obj

ROOT = Path(__file__).resolve().parents[1]
CUBE = (ROOT.parents[1] / "backend/tests/assets/cube.step").read_bytes()


class Event:
    def __init__(self):
        self.isValid = True
        self.handlers = []

    def add(self, handler):
        self.handlers.append(handler)
        return True

    def remove(self, handler):
        self.handlers.remove(handler)
        return True

    def emit(self, **kwargs):
        for callback in list(self.handlers):
            callback.notify(Obj(**kwargs))


class Registry:
    def __init__(self):
        self.items = {}

    def itemById(self, key):
        return self.items.get(key)

    def insert(self, key, **kwargs):
        assert key not in self.items
        item = self.items[key] = Obj(id=key, isValid=True, **kwargs)

        def delete():
            item.isValid = False
            self.items.pop(key)
            return True

        item.deleteMe = delete
        return item

    def addCommand(self, definition):
        return self.insert(definition.id)

    def addButtonDefinition(self, key, title, description):
        return self.insert(key, commandCreated=Event(), title=title)

    def add(self, key, title, url, *options):
        return self.insert(key, url=url, incomingFromHTML=Event(), closed=Event(), isVisible=True)


class Installed:
    def __init__(self, tmp, patch):
        self.archive = tmp / "experiment.zip"
        subprocess.run([str(ROOT / "package.sh"), str(self.archive)], check=True, capture_output=True)
        self.root = tmp / "Mock host" / "AddIns"
        self.root.mkdir(parents=True)
        with zipfile.ZipFile(self.archive) as bundle:
            assert bundle.testzip() is None
            assert all(Path(k).parts == ("ScaleCADCheck", Path(k).name) for k in bundle.namelist())
            bundle.extractall(self.root)
        self.folder = self.root / "ScaleCADCheck"
        manifest = json.loads((self.folder / "ScaleCADCheck.manifest").read_text())
        assert manifest["type"] == "addin" and manifest["runOnStartup"] is False
        self.commands, self.controls, self.palettes = Registry(), Registry(), Registry()
        self.panel = Obj(controls=self.controls)
        self.ui = Obj(
            commandDefinitions=self.commands,
            palettes=self.palettes,
            allToolbarPanels=Obj(
                itemById=lambda key: self.panel if key == "SolidScriptsAddinsPanel" else None
            ),
        )
        self.app = Obj(version="test.1", userInterface=self.ui)
        self.source = Obj(
            id="urn:fixture:1",
            name="試作 bracket",
            versionNumber=2,
            versionId="urn:fixture:1?v=2",
            isComplete=True,
        )
        self.source.latestVersion = self.source
        self.doc = Obj(dataFile=self.source, isModified=False)
        self.exports = []
        self.content = CUBE
        component = object()

        def export(pair):
            path, part = pair
            assert part is component
            self.exports.append(Path(path))
            Path(path).write_bytes(self.content)
            return True

        manager = Obj(createSTEPExportOptions=lambda path, part: (path, part), execute=export)
        self.design = Obj(parentDocument=self.doc, exportManager=manager, rootComponent=component)
        self.app.activeProduct = self.design
        adsk = types.ModuleType("adsk")
        adsk.core = Obj(
            HTMLEventHandler=object,
            UserInterfaceGeneralEventHandler=object,
            CommandEventHandler=object,
            CommandCreatedEventHandler=object,
            Application=Obj(get=lambda: self.app),
        )
        adsk.fusion = Obj(Design=Obj(cast=lambda design: design))
        for name, module in (("adsk", adsk), ("adsk.core", adsk.core), ("adsk.fusion", adsk.fusion)):
            patch.setitem(sys.modules, name, module)
        # Use an isolated package namespace for each extracted bundle.
        package = "ScaleCADCheck"
        for name in list(sys.modules):
            if name == package or name.startswith(package + "."):
                patch.delitem(sys.modules, name)
        namespace = types.ModuleType(package)
        namespace.__path__ = [str(self.folder)]
        patch.setitem(sys.modules, package, namespace)
        self.bridge = importlib.import_module(package + ".ScaleCADCheck")
        assert Path(self.bridge.__file__).parent == self.folder
        self.opened = []
        self.events = []
        patch.setattr(self.bridge, "webbrowser", Obj(open=lambda url: self.opened.append(url) or True))

    def launch(self):
        self.bridge.run(None)
        self.invoke()

    def invoke(self):
        assert self.controls.itemById(self.bridge.CMD_ID)
        command = Obj(execute=Event(), destroy=Event())
        self.commands.itemById(self.bridge.CMD_ID).commandCreated.emit(command=command)
        command.execute.emit(command=command)
        command.destroy.emit(command=command)
        self.palette = self.palettes.itemById(self.bridge.PALETTE_ID)
        assert self.palette.url == (self.folder / "palette.html").as_uri()
        self.palette.sendInfoToHTML = self.render

    def render(self, channel, body):
        assert channel == "scalecad"
        self.events.append(json.loads(body))
        return "OK"

    def message(self, action, **fields):
        before = len(self.events)
        self.palette.incomingFromHTML.emit(action=action, data=json.dumps(fields))
        if len(self.events) > before:
            assert len(self.events) == before + 1
            return self.events[-1]

    def stop(self):
        self.bridge.stop(None)
        assert not self.controls.items and not self.commands.items and not self.palettes.items
        assert not self.bridge._owned
        assert not self.bridge._handlers and not self.bridge._pending and not self.bridge._result
        assert not any(p.exists() for p in self.exports)
