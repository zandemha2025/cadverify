import assert from "node:assert/strict";
import { test } from "node:test";
import { workspaceBinding } from "../../lib/workspace-binding.ts";
import { accessNotice, accessReader, allowanceNote, checkoutNotice, reviewAllowance, initialAccess, uploadAccess } from "./upload-access.ts";

const trial = { plan: "trial", unlimited: false, used: 1, cap: 5, remaining: 4, phone_verification_required: false };
const phone = { ...trial, phone_verification_required: true, phone_verification_available: true };
const org = (role: string, id = "home") => ({ org_id: id, name: "الرسم 部品", org_role: role, is_active: true });
const group = (role: string) => ({ upload_mode: "standard", account_can_write: true, active_org_id: "home", organizations: [org(role)] });
const team = group("member");
const noWorkspace = { active_org_id: null, organizations: [] };

test("an account without a workspace gets invitation help, never an upload or billing confirmation", () => {
  for (const usage of [null, phone, { ...trial, plan: "pro" }]) {
    const access = uploadAccess(usage, noWorkspace);
    assert.deepEqual(access, { usage: null, orgs: null, uploadAccess: "unassigned" });
    assert.doesNotMatch(checkoutNotice(access), /Pro is active/);
  }
  for (const bad of [{ organizations: [] }, { active_org_id: null }, { ...team, active_org_id: null },
    { ...team, organizations: [] }, { ...noWorkspace, active_org_id: "" }]) {
    assert.equal(uploadAccess(trial, bad).uploadAccess, "failed");
  }
});

test("losing the last membership drops the prior workspace and requires reopening Home", async () => {
  let access = initialAccess;
  let memberships = Response.json(team);
  const reader = accessReader(next => { access = next; }, async url =>
    url === "/api/proxy/orgs" ? memberships : Response.json(trial));
  await reader.refresh();
  assert.equal(access.uploadAccess, "ready");
  memberships = Response.json(noWorkspace);
  await reader.refresh();
  assert.deepEqual(access, { ...initialAccess, uploadAccess: "changed" });
  memberships = Response.json(group("admin"));
  await reader.refresh();
  assert.equal(access.uploadAccess, "changed");
});

test("only a successful membership read can show invitation help and a fresh invitation can restore access", async () => {
  let access = initialAccess;
  let memberships = Response.json(noWorkspace, { status: 403 });
  const reader = accessReader(next => { access = next; }, async url =>
    url === "/api/proxy/orgs" ? memberships : Response.json(trial));
  await reader.refresh();
  assert.equal(access.uploadAccess, "failed");
  memberships = Response.json(noWorkspace);
  await reader.refresh();
  assert.equal(access.uploadAccess, "unassigned");
  memberships = Response.json(group("viewer"));
  await reader.refresh();
  assert.equal(access.uploadAccess, "viewer");
});

test("the two answers must identify one active membership and a known phone decision", () => {
  assert.equal(initialAccess.uploadAccess, "pending");
  for (const missing of [null, {}, { ...trial, phone_verification_required: undefined },
    { ...trial, phone_verification_required: "false" }, { ...trial, remaining: -1 }, { ...trial, remaining: 6 }]) {
    assert.equal(uploadAccess(missing, team).uploadAccess, "failed");
  }
  for (const broken of [null, {}, group("unknown"), { ...team, active_org_id: "another" },
    { ...team, organizations: [org("admin"), org("viewer")] },
    { ...team, organizations: [org("admin"), org("viewer", "other")] }]) {
    assert.equal(uploadAccess(trial, broken).uploadAccess, "failed");
  }
});

test("only active members and admins pass, including a counted part at zero remaining and a genuine unlimited plan", () => {
  const mixed = { ...team, organizations: [{ ...org("admin", "other"), is_active: false }, org("viewer")] };
  assert.equal(uploadAccess(trial, mixed).uploadAccess, "viewer");
  assert.equal(uploadAccess(phone, mixed).uploadAccess, "viewer");
  assert.equal(uploadAccess(phone, team).uploadAccess, "phone");
  assert.equal(uploadAccess({ ...trial, used: 5, remaining: 0 }, team).uploadAccess, "ready");
  const pilot = { ...trial, plan: "pilot", unlimited: true, cap: null, used: null, remaining: null };
  assert.equal(uploadAccess(pilot, group("admin")).uploadAccess, "ready");
});

test("a refresh in another workspace never transfers a waiting file to it", () => {
  const first = uploadAccess(trial, team);
  const failed = uploadAccess(trial, null, first);
  const different = uploadAccess(trial, { upload_mode: "standard", account_can_write: true, active_org_id: "new", organizations: [org("member", "new")] }, failed);
  assert.equal(different.uploadAccess, "changed");
  assert.equal(uploadAccess(trial, team, different).uploadAccess, "changed");
});

test("the picker never promises a check from an empty or unlimited allowance", () => {
  assert.equal(allowanceNote(null), null);
  assert.equal(allowanceNote(uploadAccess(trial, team).usage), null);
  const empty = uploadAccess({ ...trial, used: 5, remaining: 0 }, team);
  assert.match(allowanceNote(empty.usage) ?? "", /No new checks left.*recheck a file/);
  const unlimited = uploadAccess({ ...trial, plan: "pilot", unlimited: true, cap: null, used: null, remaining: null }, team);
  assert.equal(allowanceNote(unlimited.usage), "Checks aren’t counted on your plan.");
});

test("a departed page cannot unlock files after either lookup finishes", async () => {
  const roles = Promise.withResolvers<Response>();
  const seen: string[] = [];
  const reader = accessReader(next => seen.push(next.uploadAccess), async url =>
    url === "/api/proxy/orgs" ? roles.promise : Response.json(trial));
  const pending = reader.refresh();
  reader.cancel();
  roles.resolve(Response.json(team));
  await pending;
  assert.deepEqual(seen, ["pending"]);
});

test("a late grant cannot overtake the new phone requirement, failed read or retry", async () => {
  const grant = Promise.withResolvers<Response>();
  const submissions: string[] = [];
  let response = grant.promise;
  const reader = accessReader(s => submissions.push(s.uploadAccess), async (url, init) => {
    assert.equal(init?.cache, "no-store");
    assert(init?.signal);
    if (url === "/api/proxy/orgs") return Response.json(team);
    assert.equal(url, "/api/auth/me/usage");
    return response;
  });
  const first = reader.refresh();
  assert.deepEqual(submissions, ["pending"]);
  response = Promise.resolve(Response.json(phone));
  await reader.refresh();
  grant.resolve(Response.json(trial));
  await first;
  assert.deepEqual(submissions, ["pending", "pending", "phone"]);
  response = Promise.resolve(new Response("", { status: 503 }));
  await reader.refresh();
  response = Promise.resolve(Response.json(trial));
  await reader.refresh();
  assert.deepEqual(submissions.slice(-4), ["pending", "failed", "pending", "ready"]);
});

test("role lookup failures leave a selection waiting until access is restored", async () => {
  let memberships = Response.json(team);
  let access = initialAccess;
  const reader = accessReader(next => { access = next; }, async url =>
    url === "/api/proxy/orgs" ? memberships : Response.json(trial));
  await reader.refresh();
  assert.equal(access.uploadAccess, "ready");
  memberships = new Response("bad json");
  await reader.refresh();
  assert.equal(access.uploadAccess, "failed");
  memberships = Response.json(group("viewer"));
  await reader.refresh();
  assert.equal(access.uploadAccess, "viewer");
  memberships = Response.json(team);
  await reader.refresh();
  assert.equal(access.uploadAccess, "ready");
});

test("a checkout return only confirms a plan the account actually has", () => {
  assert.equal(checkoutNotice(initialAccess), "Checking your plan…");
  for (const usage of [null, trial, { ...trial, plan: "pilot" }, { ...trial, plan: "pro", remaining: -1 }]) {
    const text = checkoutNotice(uploadAccess(usage, team));
    assert.doesNotMatch(text, /on Pro|Pro is active|receipt|checks are ready/i);
    assert.match(text, /billing/i);
  }
  const pro = uploadAccess({ ...trial, plan: "pro", cap: 120 }, team);
  assert.equal(checkoutNotice(pro), "Pro is active. 120 checks a month.");
  assert.equal(checkoutNotice({ ...pro, uploadAccess: "pending" }), "Checking your plan…");
  assert.doesNotMatch(checkoutNotice(uploadAccess(pro.usage, null)), /Pro is active/);
});

test("a review explains the counting rule without inferring a charge from organization records", () => {
  for (const usage of [trial, { ...trial, remaining: 1 }, { ...trial, plan: "pro" }]) {
    const message = reviewAllowance(uploadAccess(usage, team).usage);
    assert.match(message, /new file uses 1 check/i);
    assert.match(message, /same name and contents/i);
    assert.doesNotMatch(message, /checked before|already checked/i);
  }
  assert.equal(reviewAllowance(null), "");
  assert.match(reviewAllowance(uploadAccess({ ...trial, remaining: 0 }, team).usage), /No new checks/);
  assert.match(reviewAllowance(uploadAccess({ ...trial, unlimited: true, remaining: null, used: null, cap: null }, team).usage), /aren’t counted/);
});

test("workspace restrictions take precedence over available checks and phone prompts", async () => {
  const pilot = { ...trial, plan: "pilot", unlimited: true, used: null, cap: null, remaining: null };
  for (const mode of ["paused", "controlled"] as const) {
    for (const usage of [pilot, phone, null]) {
      const state = uploadAccess(usage, { ...team, upload_mode: mode });
      assert.equal(state.uploadAccess, mode);
      assert.equal(state.orgs?.active, "home");
      assert.match(accessNotice[state.uploadAccess] ?? "", /upload/i);
    }
  }
  for (const unknown of [undefined, "", 1, null, "active"]) {
    assert.equal(uploadAccess(pilot, { ...team, upload_mode: unknown }).uploadAccess, "failed");
  }
  let active = initialAccess;
  let mode = "controlled";
  const reader = accessReader(next => { active = next; }, async path =>
    Response.json(path === "/api/proxy/orgs" ? { ...team, upload_mode: mode } : pilot));
  for (const next of ["controlled", "paused", "standard"]) {
    mode = next;
    await reader.refresh();
    assert.equal(active.uploadAccess, next === "standard" ? "ready" : next);
  }
});

test("a required phone check cannot be waived or started when messages are unavailable", () => {
  const blocked = { ...phone, phone_verification_available: false };
  const access = uploadAccess(blocked, team);
  assert.equal(access.uploadAccess, "phone-unavailable");
  assert.match(accessNotice[access.uploadAccess] ?? "", /text message/i);
  assert.equal(uploadAccess({ ...phone, phone_verification_available: true }, team).uploadAccess, "phone");
  for (const value of ["false", 1, null, undefined]) {
    assert.equal(uploadAccess({ ...phone, phone_verification_available: value }, team).uploadAccess, "failed");
  }
  assert.equal(uploadAccess({ ...trial, phone_verification_available: false }, team).uploadAccess, "ready");
  assert.equal(uploadAccess(blocked, group("viewer")).uploadAccess, "viewer");
  assert.equal(uploadAccess(blocked, { ...team, upload_mode: "paused" }).uploadAccess, "paused");
});

test("an organization admin cannot start a check on a read-only account", () => {
  const admin = group("admin");
  for (const reply of [phone, trial, null]) {
    const denied = { ...admin, account_can_write: false };
    assert.equal(uploadAccess(reply, denied).uploadAccess, "viewer");
    assert.equal(uploadAccess(reply, { ...denied, upload_mode: "paused" }).uploadAccess, "paused");
  }
  for (const unknown of [undefined, "true", null, 1]) {
    assert.equal(uploadAccess(trial, { ...admin, account_can_write: unknown }).uploadAccess, "failed");
  }
});

test("a refresh never reopens upload controls while a restriction is checked", async () => {
  for (const held of ["paused", "controlled", "phone-unavailable", "viewer", "failed"]) {
    let active = initialAccess;
    let ready = false;
    const reader = accessReader(next => { active = next; }, async path => {
      if (path !== "/api/proxy/orgs") {
        return Response.json(!ready && held === "phone-unavailable" ? { ...phone, phone_verification_available: false } : trial);
      }
      if (!ready && held === "failed") return new Response(null, { status: 503 });
      if (!ready && held === "viewer") return Response.json(group("viewer"));
      return Response.json({ ...team, upload_mode: !ready && held !== "phone-unavailable" ? held : "standard" });
    });
    await reader.refresh();
    assert.equal(active.uploadAccess, held);
    ready = true;
    const retry = reader.refresh();
    if (held === "failed") {
      assert.equal(active.uploadAccess, "pending");
      assert.equal(active.usage, null);
    } else {
      assert.equal(active.uploadAccess, held);
    }
    await retry;
    assert.equal(active.uploadAccess, "ready");
  }
});

test("a phone outage discovered after navigation retires a pending grant", async () => {
  let active = initialAccess;
  const reader = accessReader(next => { active = next; }, async path =>
    Response.json(path === "/api/proxy/orgs" ? team : phone));
  await reader.refresh();
  assert.equal(active.uploadAccess, "phone");
  const early = reader.refresh();
  reader.reportUnavailablePhone();
  await early;
  assert.equal(active.uploadAccess, "phone-unavailable");
  assert.equal(active.usage?.phone_verification_available, false);
  await reader.refresh();
  assert.equal(active.uploadAccess, "phone");
});

test("returning to a tab keeps the picker mounted while a fresh check can remove write access", async () => {
  const states: string[] = [];
  let membership = team;
  const reader = accessReader(next => states.push(next.uploadAccess), async url =>
    Response.json(url === "/api/proxy/orgs" ? membership : trial));
  await reader.refresh();
  membership = group("viewer");
  await reader.resume();
  assert.deepEqual(states, ["pending", "ready", "viewer"]);
});

test("restoring a tab while an access check is in flight reuses it", async () => {
  let calls = 0;
  const states: string[] = [];
  const reader = accessReader(next => states.push(next.uploadAccess), async url => {
    calls++;
    return Response.json(url === "/api/proxy/orgs" ? team : phone);
  });
  const initial = reader.refresh();
  await reader.resume();
  await initial;
  assert.deepEqual(states, ["pending", "phone"]);
  assert.equal(calls, 2);
});

test("returning after sign-out or a workspace switch ignores both delayed grants from the previous visit", async () => {
  for (const outcome of ["ended", "changed", "ready"]) {
    const states: string[] = [];
    const delayed = Promise.withResolvers<void>();
    const oldSignals: AbortSignal[] = [];
    let visit = "initial";
    const calls: string[] = [];
    const tab = workspaceBinding(() => {
      reader.cancel();
      states.push(tab.sessionEnded() ? "ended" : "changed");
    }, async (url, init) => {
      calls.push(visit);
      const reply = Response.json(url.endsWith("/orgs") ? team : trial);
      if (visit === "old") {
        if (init?.signal) oldSignals.push(init.signal);
        await delayed.promise;
        return reply;
      }
      if (visit === "returned" && outcome === "ended") return Response.json({ code: "session_revoked" }, { status: 401 });
      if (visit === "returned" && outcome === "changed") {
        return new Response(null, { status: 409, headers: { "x-scalecad-workspace-changed": "1" } });
      }
      return reply;
    });
    const reader = accessReader(next => {
      if (next.orgs) tab.bind(7, next.orgs.active);
      states.push(next.uploadAccess);
    }, tab.request);
    await reader.refresh();
    visit = "old";
    const stale = reader.resume();
    try {
      reader.suspend();
      visit = "hidden";
      await reader.refresh(); // A job can finish while this tab is hidden.
      visit = "returned";
      await Promise.all([reader.resume(), reader.resume()]);
    } finally {
      delayed.resolve();
      await stale;
    }
    assert.deepEqual(calls, ["initial", "initial", "old", "old", "returned", "returned"]);
    assert.deepEqual(oldSignals.map(signal => signal.aborted), [true, true]);
    assert.deepEqual(states, ["pending", "ready", outcome]);
    assert.equal(tab.identity() !== null, outcome === "ready");
  }
});

test("a failed or partial membership refresh never releases a confirmed upload restriction", async () => {
  for (const mode of ["paused", "controlled"] as const) {
    let role = { ...group("admin"), upload_mode: mode as string };
    let online = true;
    let active = initialAccess;
    const reader = accessReader(next => { active = next; }, async path => {
      if (path.endsWith("/usage")) return Response.json(trial);
      return online ? Response.json(role) : new Response(null, { status: 503 });
    });
    await reader.refresh();
    assert.equal(active.uploadAccess, mode);
    online = false;
    await reader.resume();
    assert.equal(active.uploadAccess, mode);
    assert.equal(active.orgs?.accountCanWrite, false);
    online = true;
    role = { ...role, upload_mode: "incomplete" };
    const retry = reader.refresh();
    assert.equal(active.uploadAccess, mode);
    await retry;
    assert.equal(active.uploadAccess, mode);
    role = { ...role, upload_mode: "standard" };
    await reader.refresh();
    assert.equal(active.uploadAccess, "ready");
    assert.equal(active.orgs?.accountCanWrite, true);
  }
});

test("a new membership limit stops optional tools in the open tab while usage is still loading", async (t) => {
  const dataset = { processors: "on" };
  for (const [key, value] of Object.entries({ document: { documentElement: { dataset } }, window: new EventTarget() })) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (prior) Object.defineProperty(globalThis, key, prior);
      else Reflect.deleteProperty(globalThis, key);
    });
  }

  let policy: unknown = { ...team, nonessential_processors: true };
  let delay: Promise<void> | undefined;
  const reader = accessReader(() => {}, async (path) => {
    if (path.endsWith("/orgs")) return Response.json(policy);
    await delay;
    return Response.json(trial);
  });
  t.after(reader.cancel);

  await reader.refresh();
  assert.equal(dataset.processors, "on");
  let finish!: () => void;
  delay = new Promise<void>((resolve) => { finish = resolve; });
  // A protected membership outside the active workspace can also limit this account.
  policy = { ...team, nonessential_processors: false };
  const pending = reader.refresh();
  await new Promise((done) => setImmediate(done));
  const whilePending = dataset.processors;
  finish();
  await pending;
  assert.equal(whilePending, "off");
  policy = { ...team, nonessential_processors: true };
  await reader.refresh();
  assert.equal(dataset.processors, "off", "only the next document may restore optional tools");

  for (policy of [team, null, { ...team, nonessential_processors: "on" },
    { ...team, nonessential_processors: true, upload_mode: "paused" },
    { ...team, nonessential_processors: true, upload_mode: "controlled" }]) {
    dataset.processors = "on";
    await reader.refresh();
    assert.equal(dataset.processors, "off");
  }
});
