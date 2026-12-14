import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as viewer from "../viewer-access.ts";
import * as routes from "../routes.ts";
import * as domain from "./domain.ts";
import * as sourcing from "./sourcing-model.ts";

const modules = createRequire(import.meta.url);
const ts = modules("typescript");
const react = modules("react");
const { renderToStaticMarkup } = modules("react-dom/server");
const sources = ["components", "sourcing-parts", "sourcing"].map((name) => {
  const fileName = "./" + name + ".tsx";
  const { outputText } = ts.transpileModule(readFileSync(new URL(fileName, import.meta.url), "utf8"), {
    fileName, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  return { name, outputText };
});

function screen(uploadAccess: string, query = "", {
  role = "analyst", org_role = "member", checkBlocked = null as string | null,
  loading = false, error = false, empty = false,
} = {}) {
  const paths: string[] = [];
  const actions: string[] = [];
  const invitations = empty ? [] : ["held", "revoked", "superseded"].map((status) => ({
    id: "request-" + status, usage_id: "part", title: "Fixture " + status, watermark: "مصنع", status,
    expires_at: "2030-01-02T03:04:05Z",
  }));
  const blank = () => null;
  const imports: Record<string, unknown> = {
    react, "react/jsx-runtime": modules("react/jsx-runtime"), "next/link": { default: "a" },
    "next/navigation": { useSearchParams: () => new URLSearchParams(query) },
    "lucide-react": { ArrowLeft: blank, RefreshCw: blank, CircleAlert: blank },
    "../viewer-access": viewer,
    "../shell": { useShell: () => ({ organization: { org_role }, uploadAccess, checkBlocked }) },
    "@/components/ui/auth-provider": { useAuth: () => ({ user: { role } }) },
    "../routes": routes, "./domain": domain, "./sourcing-model": sourcing,
    "./data": {
      useRead: (path: string) => {
        paths.push(path);
        return { data: { invitations }, loading, error: error ? { status: 403, message: "Access changed" } : null };
      },
      useOperation: () => ({}),
    },
    "./sourcing-contacts": { Contacts: () => "CONTACTS", AccountProof: () => "PROOF" },
    "./sourcing-release": { SourcingRelease: () => "RELEASE" },
    "./sourcing-detail": { RequestView: () => "DETAIL" },
  };
  for (const { name, outputText } of sources) {
    const exports: Record<string, unknown> = {};
    runInNewContext(outputText, { exports, require: (key: string) => imports[key] ?? {} });
    if (name === "sourcing-parts") {
      const revoke = exports.ConfirmRevoke;
      exports.ConfirmRevoke = (props: { path: string }) => {
        actions.push(props.path);
        return react.createElement(revoke, props);
      };
    }
    imports["./" + name] = exports;
  }
  const { Sourcing } = imports["./sourcing"] as typeof import("./sourcing");
  return { html: renderToStaticMarkup(react.createElement(Sourcing)) as string, paths, actions };
}

for (const mode of ["controlled", "paused"]) {
  test(mode + " only offers revocation from the sent list, including stale request and release links", () => {
    for (const query of ["", "tab=sent", "tab=contacts", "sent=old", "received=old", "usage=part&renew=old", "sent=a&sent=b"]) {
      const { html, paths, actions } = screen(mode, query, {
        role: query === "tab=sent" ? "admin" : "analyst",
        org_role: query ? "admin" : "member",
      });
      assert.deepEqual(paths, ["/supplier-evidence/invitations"]);
      assert.deepEqual(actions, ["/supplier-evidence/invitations/request-held"]);
      assert.match(html, /Revoke request/);
      assert.doesNotMatch(html, /Inbox|Open request|CONTACTS|DETAIL|RELEASE|PROOF|href=/);
    }
    const empty = screen(mode, "", { empty: true });
    assert.match(empty.html, /No sent requests/);
    assert.doesNotMatch(empty.html, /work queue|Review supplier access|href=/);
  });

  test(mode + " hides unavailable or stale invitations from blocked buyers and viewers", () => {
    for (const denied of [{ role: "superadmin" }, { role: "viewer" }, { org_role: "viewer" }, { checkBlocked: "Read-only" }]) {
      const { paths, actions, html } = screen(mode, "sent=old", denied);
      assert.deepEqual([paths, actions], [[], []]);
      assert.doesNotMatch(html, /Fixture|DETAIL|Revoke request/);
    }
    for (const pending of [{ loading: true }, { error: true }]) {
      const { html, actions } = screen(mode, "tab=sent", pending);
      assert.deepEqual(actions, []);
      assert.doesNotMatch(html, /Fixture|Revoke request/);
    }
  });
}

test("standard mode keeps the inbox, request details and release forms during an ordinary refresh", () => {
  assert.deepEqual(screen("ready").paths, ["/supplier-evidence/inbox"]);
  assert.match(screen("ready", "tab=sent").html, /Open request/);
  assert.match(screen("ready", "sent=old").html, /DETAIL/);
  assert.match(screen("ready", "usage=part").html, /RELEASE/);
  assert.match(screen("pending", "usage=part").html, /RELEASE/);
  assert.match(screen("ready", "tab=contacts", { role: "admin", org_role: "admin" }).html, /CONTACTS/);
});

test("a read-only account loses open buyer actions even if the organization role has not changed", () => {
  const buyer = { role: "admin", org_role: "admin", checkBlocked: "Read-only" };
  for (const query of ["tab=sent", "tab=contacts", "sent=old", "usage=part"]) {
    const { paths, html } = screen("viewer", query, buyer);
    assert.deepEqual(paths, []);
    assert.doesNotMatch(html, /DETAIL|CONTACTS|RELEASE|Open request/);
  }
  assert.deepEqual(screen("viewer", "", buyer).paths, ["/supplier-evidence/inbox"]);
});
