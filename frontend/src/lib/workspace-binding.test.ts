import assert from "node:assert/strict";
import { test } from "node:test";
import { ACCOUNT_HEADER, WORKSPACE_HEADER, accountHeaders, workspaceBinding } from "./workspace-binding.ts";

const active = (id = "one", role = "member") => ({
  upload_mode: "standard", account_can_write: true, active_org_id: id, organizations: [{ org_id: id, org_role: role, is_active: true }],
});

test("only a confirmed membership in the tab's account allows a file", async () => {
  const calls: {path: string; headers: Headers; body: unknown}[] = [];
  let answer = Response.json(active());
  let changes = 0;
  const tab = workspaceBinding(() => changes++, async (path, init) => {
    calls.push({ path: String(path), headers: new Headers(init?.headers), body: init?.body });
    return answer;
  });
  assert.equal(await tab.confirmUpload(), false);
  assert.equal(calls.length, 0);
  assert.throws(() => accountHeaders(0));
  assert(tab.bind(77, "one"));
  assert(tab.bind(77, "one"));
  assert.equal(await tab.confirmUpload(), true);
  assert.equal(calls[0].path, "/api/proxy/orgs");
  assert.equal(calls[0].body, undefined);
  assert.equal(calls[0].headers.get(ACCOUNT_HEADER), "77");
  assert.equal(calls[0].headers.get(WORKSPACE_HEADER), "one");
  for (const reason of [new Response(null, { status: 503 }), Response.json({}), new Response("<html>")]) {
    answer = reason;
    assert.equal(await tab.confirmUpload(), false);
    assert.equal(changes, 0);
  }
  answer = Response.json(active("two"));
  assert.equal(await tab.confirmUpload(), false);
  assert.equal(changes, 1);
  assert.equal(tab.sessionEnded(), false);
  assert.equal(tab.bind(77, "two"), false);
  assert.equal(tab.bind(77, "one"), false);
  assert.equal(await tab.confirmUpload(), false);
  assert.equal(changes, 1);
});

test("a viewer, a different account or a switch during the access check stops a check", async () => {
  for (const denied of [
    Response.json(active("one", "viewer")),
    new Response(null, {status:409, headers:{"x-scalecad-workspace-changed":"1"}}),
    new Response(null, {status:401}),
  ]) {
    let changed = false;
    const tab = workspaceBinding(() => { changed = true; }, async () => denied);
    tab.bind(4, "one");
    assert.equal(await tab.confirmUpload(), false);
    assert(changed);
  }
  let finish!: (r: Response) => void;
  const tab = workspaceBinding(() => {}, () => new Promise(resolve => { finish = resolve; }));
  assert(tab.bind(4, "one"));
  const pending = tab.confirmUpload();
  assert(!tab.bind(5, "one"));
  finish(Response.json(active()));
  assert.equal(await pending, false);
});

test("write preconditions stay on first-party calls, never on object-store links", async () => {
  const calls: Headers[] = [];
  const tab = workspaceBinding(() => {}, async (_, init) => {
    calls.push(new Headers(init?.headers));
    return new Response();
  });
  tab.bind(8, "shop");
  for (const path of ["/api/proxy/validate/cost", "https://objects.example/api/proxy/uploads", "/api/public-share/s/abc"]) {
    await tab.request(path, {method:"POST", headers:{"x-part-check-id":"test"}});
  }
  assert.deepEqual(calls.map(h=>h.get("x-part-check-id")), ["test","test","test"]);
  assert.deepEqual(calls.map(h=>h.get(WORKSPACE_HEADER)), ["shop",null,null]);
  assert.deepEqual(calls.map(h=>h.get(ACCOUNT_HEADER)), ["8",null,null]);
});

test("a raced server refusal blocks a retry but a normal business conflict does not", async () => {
  let calls = 0, changes = 0;
  const tab = workspaceBinding(() => changes++, async () => {
    calls++;
    const headers = new Headers();
    if (calls === 2) headers.set("x-scalecad-workspace-changed","1");
    return new Response(null, {status:409,headers});
  });
  tab.bind(55, "initial");
  const send = () => tab.request("/api/proxy/checks", {method:"POST"});
  assert.equal((await send()).status, 409);
  assert.equal(changes, 0);
  assert.equal((await send()).status, 409);
  assert.equal(changes, 1);
  assert.equal((await send()).status, 409);
  assert.equal(calls, 2);
});

test("an explicit account mismatch cannot be overwritten by a document binding", async () => {
  const tab = workspaceBinding(() => {}, async () => { throw new Error("must not send"); });
  tab.bind(8, "one");
  const denied = await tab.request("/api/proxy/account", { method: "DELETE", headers: accountHeaders(9) });
  assert.equal(denied.status, 409);
  assert.equal((await denied.json()).code, "workspace_changed");
});

test("sensitive actions wait for a binding and never target an external origin", async () => {
  const sent: Headers[] = [];
  const tab = workspaceBinding(() => {}, async (_, init) => {
    sent.push(new Headers(init?.headers));
    return new Response();
  }, "https://app.example");
  const route = "/api/proxy/validate/repair";
  assert.equal((await tab.required(route, { method: "POST" })).status, 409);
  assert(tab.bind(8, "one"));
  for (const path of ["https://external.example" + route, "//external.example" + route,
    "/api/proxy/../public", "/api/proxy-lookalike/file", "/api/public-share/s/abc"]) {
    assert.equal((await tab.required(path)).status, 409);
  }
  assert.equal(sent.length, 0);
  for (const path of [route, "https://app.example" + route, "https://app.example/api/proxy/checks?page=1"]) {
    assert.equal((await tab.required(path)).status, 200);
    assert.equal((await tab.request(path)).status, 200);
  }
  assert.equal(sent.length, 6);
  for (const headers of sent) {
    assert.equal(headers.get(ACCOUNT_HEADER), "8");
    assert.equal(headers.get(WORKSPACE_HEADER), "one");
  }
  assert(!tab.bind(8, "two"));
  assert.equal((await tab.required(route)).status, 409);
  assert.equal(sent.length, 6);
});

test("a late reply never replaces the workspace-changed notice", async () => {
  let finish!: (r: Response) => void;
  const tab = workspaceBinding(() => {}, () => new Promise(resolve => { finish = resolve; }));
  assert(tab.bind(4, "one"));
  const result = tab.request("/api/proxy/checks");
  assert(!tab.bind(5, "one"));
  finish(Response.json({ forbidden: true }));
  const blocked = await result;
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, "workspace_changed");
});

test("an upload identity lives only within one unchanged browser workspace", () => {
  let changes = 0;
  const tab = workspaceBinding(() => { changes++; });
  assert.equal(tab.identity(), null);
  assert(tab.bind(12, "plant"));
  assert.deepEqual(tab.identity(), { userId: 12, orgId: "plant" });
  tab.stop();
  tab.stop();
  assert.equal(changes, 1);
  assert.equal(tab.identity(), null);
  assert.equal(tab.bind(12, "plant"), false);
});

test("plan and phone checks use this tab's account", async () => {
  const sent: Headers[] = [];
  const tab = workspaceBinding(() => {}, async (_, init) => {
    sent.push(new Headers(init?.headers));
    return Response.json({});
  });
  assert.equal((await tab.required("/api/auth/me/usage")).status, 409);
  tab.bind(11, "first");
  for (const path of ["/api/auth/me/usage", "/api/auth/me/usage?check=1"]) {
    assert.equal((await tab.required(path)).status, 200);
  }
  for (const path of ["/api/auth/me/usage-extra", "https://other.example/api/auth/me/usage", "/api/auth/login"]) {
    assert.equal((await tab.required(path)).status, 409);
  }
  assert.deepEqual(sent.map(h => h.get(ACCOUNT_HEADER)), ["11", "11"]);
});

test("only exact session settings routes take bound account headers", async () => {
  const calls: Headers[] = [];
  const tab = workspaceBinding(() => {}, async (_, init) => {
    calls.push(new Headers(init?.headers));
    return Response.json({});
  });
  tab.bind(47, "second");
  for (const action of [
    "two-step/status", "two-step/enrol", "two-step/enrol-confirm", "two-step/disable",
    "two-step/recovery-codes", "two-step/org", "two-step/sign-out-others", "password/initialize",
  ]) {
    assert.equal((await tab.required("/api/auth/" + action)).status, 200);
    assert.equal(calls.at(-1)?.get(ACCOUNT_HEADER), "47");
    assert.equal(calls.at(-1)?.get(WORKSPACE_HEADER), "second");
  }
  for (const path of ["two-step/setup", "two-step/setup-confirm", "two-step/challenge",
    "two-step/enrol-more", "password/initialize/", "password/reset", "signup", "logout"]) {
    assert.equal((await tab.required("/api/auth/" + path)).status, 409);
  }
  assert.equal(calls.length, 8);
});

test("a file waiting in this tab stays local if normal uploads close after the picker opens", async () => {
  let mode: unknown = "standard";
  let resets = 0;
  const calls: string[] = [];
  const tab = workspaceBinding(() => resets++, async (path, init) => {
    calls.push(String(path));
    assert.equal(init?.body, undefined);
    return Response.json({ ...active(), upload_mode: mode });
  });
  assert(tab.bind(8, "one"));
  assert(await tab.confirmUpload());
  for (mode of ["paused", "controlled", null, undefined, 1, "open"]) {
    assert.equal(await tab.confirmUpload(), false);
  }
  mode = "standard";
  assert(await tab.confirmUpload());
  assert.equal(resets, 0);
  assert.deepEqual(calls, Array(8).fill("/api/proxy/orgs"));
});

test("a platform demotion blocks the selected file even when the organization still lists an admin", async () => {
  for (const account_can_write of [false, null, "true", 1, undefined]) {
    const tab = workspaceBinding(() => {}, async () => Response.json({ ...active("one", "admin"), account_can_write }));
    assert(tab.bind(7, "one"));
    assert.equal(await tab.confirmUpload(), false);
  }
});

test("the first and subsequent membership or usage reads can end a sign-in", async () => {
  for (const path of ["/api/proxy/orgs", "/api/auth/me/usage?check=1"]) {
    for (const bound of [false, true]) {
      for (const denied of [new Response(null, { status: 401 }), Response.json({ detail: { code: "account_deactivated" } }, { status: 403 })]) {
        let calls = 0;
        const ended: boolean[] = [];
        const tab = workspaceBinding(() => { ended.push(tab.sessionEnded()); }, async () => {
          calls++;
          return denied;
        });
        if (bound) assert(tab.bind(7, "home"));
        await tab.request(path, { headers: accountHeaders(7) });
        assert.deepEqual(ended, [true]);
        assert.equal(tab.identity(), null);
        assert.equal(tab.bind(7, "home"), false);
        assert.equal((await tab.request(path)).ok, false);
        assert.equal(await tab.confirmUpload(), false);
        assert.equal(calls, 1);
        assert.deepEqual(ended, [true]);
      }
    }
  }
});

test("the worker poll recognizes session refusals from both the API and the dashboard proxy", async () => {
  for (const [status, code] of [[401, "session_revoked"], [401, "auth_missing"], [401, "dashboard_auth_required"], [403, "account_deactivated"]] as const) {
    for (const body of [{ code }, { detail: { code } }]) {
      let changes = 0;
      const tab = workspaceBinding(() => changes++, async () => Response.json(body, { status }));
      assert(tab.bind(7, "home"));
      const denied = await tab.required("/api/proxy/checks/synthetic");
      assert.equal(denied.status, status);
      assert.deepEqual(await denied.json(), body);
      assert.equal(changes, 1);
      assert(tab.sessionEnded());
      assert.equal(tab.identity(), null);
    }
  }
});

test("resource refusals, external responses and connection errors leave the account in place", async () => {
  const tab = workspaceBinding(() => assert.fail("not a session refusal"), async path => {
    if (path.endsWith("/offline")) throw new Error("offline");
    if (path.endsWith("/orgs")) return Response.json({ code: "insufficient_role" }, { status: 403 });
    if (path.endsWith("/usage")) return Response.json({ detail: "Forbidden" }, { status: 403 });
    if (path.endsWith("/checks/a")) return Response.json({ code: "auth_invalid" }, { status: 401 });
    if (path.endsWith("/checks/b")) return new Response("Unavailable", { status: 401 });
    return Response.json({ code: "session_revoked" }, { status: 401 });
  });
  assert(tab.bind(7, "home"));
  for (const path of ["/api/proxy/orgs", "/api/auth/me/usage", "/api/proxy/checks/a", "/api/proxy/checks/b",
    "https://storage.example/api/proxy/orgs", "/api/public-share/checks/c"]) {
    const response = await tab.request(path);
    assert.equal(response.ok, false);
    assert.ok(await response.text());
  }
  await assert.rejects(tab.required("/api/proxy/offline"), /offline/);
  assert.deepEqual(tab.identity(), { userId: 7, orgId: "home" });
});

test("an abandoned refresh cannot invalidate the next workspace", async () => {
  for (const denied of [Response.json({ code: "session_revoked" }, { status: 401 }),
    new Response(null, { status: 409, headers: { "x-scalecad-workspace-changed": "1" } })]) {
    let reply!: (response: Response) => void;
    const tab = workspaceBinding(() => assert.fail("cancelled request ended the workspace"), () => new Promise(resolve => { reply = resolve; }));
    const controller = new AbortController();
    const pending = tab.request("/api/proxy/orgs", { signal: controller.signal, headers: accountHeaders(7) });
    controller.abort();
    assert(tab.bind(8, "new"));
    reply(denied);
    await assert.rejects(pending, { name: "AbortError" });
    assert.deepEqual(tab.identity(), { userId: 8, orgId: "new" });
  }
});

test("an in-flight private result is discarded once sign-in ends", async () => {
  let reply!: (response: Response) => void;
  const tab = workspaceBinding(() => {}, async path => path.endsWith("/orgs")
    ? new Response(null, { status: 401 }) : new Promise<Response>(resolve => { reply = resolve; }));
  assert(tab.bind(7, "home"));
  const poll = tab.required("/api/proxy/checks/synthetic");
  await tab.request("/api/proxy/orgs");
  reply(Response.json({ answer: "private result" }));
  const result = await poll;
  assert.equal(result.ok, false);
  assert.doesNotMatch(await result.text(), /private result/);
  assert(tab.sessionEnded());
});

test("cancellation while reading a refusal cannot end a newer visit", async () => {
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream<Uint8Array>({ start(controller) { body = controller; } }), { status: 403 });
  const tab = workspaceBinding(() => assert.fail("the visit was cancelled"), async () => response);
  assert(tab.bind(7, "home"));
  const controller = new AbortController();
  const pending = tab.request("/api/auth/me/usage", { signal: controller.signal });
  await Promise.resolve();
  controller.abort();
  body.enqueue(new TextEncoder().encode('{"code":"account_deactivated"}'));
  body.close();
  await assert.rejects(pending, { name: "AbortError" });
  assert.deepEqual(tab.identity(), { userId: 7, orgId: "home" });
});

test("a marked workspace conflict aborts the binding without ending the account", async () => {
  for (const bound of [false, true]) {
    let changes = 0;
    const tab = workspaceBinding(() => changes++, async () => new Response(null, {
      status: 409, headers: { "x-scalecad-workspace-changed": "1" },
    }));
    if (bound) assert(tab.bind(7, "home"));
    await tab.request("/api/proxy/orgs", { headers: accountHeaders(7) });
    assert.equal(changes, 1);
    assert.equal(tab.sessionEnded(), false);
    assert.equal(tab.identity(), null);
  }
});

test("a company MFA requirement removes the previous session and requests company sign-in", async () => {
  for (const body of [{ code: "oidc_mfa_required" }, { detail: { code: "oidc_mfa_required" } }]) {
    for (const path of ["/api/auth/me/usage", "/api/proxy/orgs", "/api/proxy/checks/current"]) {
      const states: boolean[] = [];
      const tab = workspaceBinding(() => states.push(tab.sessionEnded()), async () =>
        Response.json(body, { status: 403 }));
      assert(tab.bind(4, "shop"));
      assert.equal((await tab.required(path)).status, 403);
      assert.deepEqual(states, [true]);
      assert.equal(tab.identity(), null);
      assert.equal(tab.companySignInRequired(), true);
      assert.equal(await tab.confirmUpload(), false);
    }
  }
});
