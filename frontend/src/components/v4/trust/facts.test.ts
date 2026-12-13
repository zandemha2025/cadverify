/**
 * "Your files and data" says only what the code does today. These pin the
 * statements that matter most to someone deciding whether to upload a CAD file.
 * Run: node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test src/components/v4/trust/facts.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { ACCESS, CHOICES, DATA_PAGE, DELETING, SECTIONS, SERVICES, SHARE_LINKS, UPLOAD_LINE, WHO, hostingSection, type DeploymentFacts } from "./facts.ts";

const all = [UPLOAD_LINE, ...DATA_PAGE.meta, ...SECTIONS.flatMap((s) => [s.title, ...s.rows.flatMap((r) => [r.k, r.v])]), ...SERVICES.flatMap((s) => [s.name, s.gets, s.when])].join("\n");

test("the upload notice identifies sharing, approval and training before files leave the user", () => {
  assert.match(UPLOAD_LINE, /approval/i);
  assert.match(UPLOAD_LINE, /links and packages/i);
  assert.match(UPLOAD_LINE, /train/i);
  assert.doesNotMatch(all, /Only your team|No one outside|Everyone in it|fails keeps nothing|Nothing expires|at once\. Backups/i);
  const review = SECTIONS.find((s) => s.id === "review")!.rows.map((r) => r.v).join(" ");
  assert.match(review, /backups/i);
  assert.match(review, /support/i);
  assert.match(review, /synthetic parts/i);
  assert.doesNotMatch(review, /\bsamples?\b/i);
});

test("share links say plainly who can see them, that they end after 7 days, what a supplier sees, and who can switch them off", () => {
  const text = SHARE_LINKS.rows.map((r) => r.v).join(" ");
  assert.match(text, /Anyone with the link, without signing in/);
  assert.match(text, /findings/);
  assert.match(text, /ends 7 days after it’s made/);
  assert.match(text, /1, 30 or 90 days or a date up to a year ahead/);
  assert.match(text, /shows your cost estimate only when you turn it on/);
  assert.match(text, /CAD file.*explicitly include/);
  assert.match(text, /copies.*downloaded/);
  assert.match(text, /The person who made a link, or an admin, can switch it off/);
  assert.doesNotMatch(text, /no end date/);
  const downloads = WHO.rows.find((r) => r.k === "Downloads")!.v;
  assert.match(downloads, /RFQ package.*share link/);
});

test("deleting says what goes, who may, what stays, and promises nothing about backups", () => {
  const text = DELETING.rows.map((r) => r.v).join(" ");
  assert.match(text, /removes the stored file/);
  assert.match(text, /active hold/);
  assert.match(text, /retention policy/);
  assert.match(text, /cleanup can finish later/);
  assert.match(text, /It can’t be undone/);
  assert.match(text, /admin can delete the organization/);
  assert.match(text, /without its name or results/);
  // An org's audit rows lose the actor; usage counts lose the file's fingerprint.
  assert.match(text, /without email, network address or browser/);
  assert.match(text, /usage counts, without the files’ fingerprints/);
  assert.match(text, /Backups and the storage provider’s earlier versions of files aren’t changed by it/);
  // No retention period is promised for backups.
  assert.doesNotMatch(text, /\b\d+ days\b/);
  // Account deletion is in the app, with what blocks it and what stays.
  assert.match(text, /You can delete your sign-in account in Account, Security/);
  assert.match(text, /cannot proceed while you’re the only admin of an organization others are in/);
  assert.match(text, /one-way fingerprint.*free checks and catalog parts/);
  assert.match(text, /The email can’t be read back from the fingerprint/);
  assert.doesNotMatch(text, /isn’t in ScaleCAD yet/);
});

test("staff access is disclosed, including file names", () => {
  const staff = WHO.rows.find((r) => r.k === "ScaleCAD staff")!.v;
  assert.match(staff, /file names/);
  assert.match(staff, /can’t open your files/);
});

test("no certification, at-rest encryption promise or retention period is claimed", () => {
  assert.doesNotMatch(all, /SOC ?2|ISO ?27001|HIPAA|GDPR compliant|certified/i);
  assert.doesNotMatch(all, /encrypted at rest|AES-?256/i);
  assert.doesNotMatch(all, /retained for|deleted after|\bwithin \d+ days\b/i);
  assert.doesNotMatch(all, /!/);
});

test("every section has an id, a noun title and plain rows", () => {
  const ids = new Set(SECTIONS.map((s) => s.id));
  assert.equal(ids.size, SECTIONS.length);
  for (const s of SECTIONS) {
    assert.ok(s.rows.length > 0, s.id);
    for (const r of s.rows) assert.ok(r.k && r.v.endsWith("."), `${s.id}: ${r.k}`);
  }
});

test("the CRM row says no files, file names or results go there", () => {
  const crm = SERVICES.find((s) => s.name.startsWith("Notion"))!;
  assert.match(crm.gets, /No files, file names or results/);
  assert.match(crm.when, /when enabled/i);
  assert.match(crm.when, /requests.*Notion’s trash/);
  assert.doesNotMatch(all, /Notion empties its trash|\bAlways\b/);
  // it-13: said plainly, it doesn't depend on the privacy choices.
  assert.match(crm.when, /whatever your privacy choices/);
});

test("three separate privacy choices, each with its own vendor row (it-23)", () => {
  const names = SERVICES.map((s) => s.name);
  assert.ok(names.includes("PostHog (product analytics)") && names.includes("PostHog (session recordings)") && names.includes("RB2B (business visitors)"));
  assert.match(SERVICES.find((s) => s.name === "RB2B (business visitors)")!.when, /Only with business visitor identification on/);
  const text = CHOICES.rows.map((r) => r.v).join(" ");
  assert.match(text, /Supplier share pages load none of these/);
  assert.match(text, /Turning one off stops it at once/);
});

const local: DeploymentFacts = {
  file_storage: { kind: "local", region: null, encryption: null, s3_compatible: false },
  declared: { hosting: null, data_region: null, encryption_at_rest: null, backup_retention_days: null },
};
const rows = (d: DeploymentFacts | null) => Object.fromEntries(hostingSection(d).rows.map(({ k, v }) => [k, v]));

test("a missing provider, region, backup term or encryption statement stays visibly unknown", () => {
  const unknown = rows(null);
  for (const v of Object.values(unknown)) assert.match(v, /Not stated for this deployment/);
  const region = rows({ ...local, declared: { ...local.declared, data_region: "fixture-east" } });
  assert.match(region["File storage"], /server’s own disk/);
  assert.equal(region["Data region"], "fixture-east.");
  for (const k of ["Hosting provider", "Encryption at rest", "Backups"]) assert.equal(region[k], unknown[k]);
  const provider = rows({ ...local, declared: { ...local.declared, hosting: "Example Host" } });
  assert.equal(provider["Hosting provider"], "Example Host.");
  assert.equal(provider["Data region"], unknown["Data region"]);
});

test("KMS applies only to object writes, independently of operator statements", () => {
  const store: DeploymentFacts["file_storage"] = { kind: "s3", region: "us-east-1", encryption: "sse-kms", s3_compatible: false };
  const s3 = rows({ ...local, file_storage: store });
  assert.match(s3["File storage"], /Amazon S3.*us-east-1.*requests SSE-KMS/);
  assert.equal(s3["Encryption at rest"], rows(null)["Encryption at rest"]);
  assert.equal(s3["Data region"], rows(null)["Data region"]);
  const custom = rows({
    file_storage: { ...store, s3_compatible: true, region: null },
    declared: { ...local.declared, encryption_at_rest: "Disk only.", backup_retention_days: 1 },
  });
  assert.match(custom["File storage"], /S3-compatible.*region.*not stated/);
  assert.doesNotMatch(custom["File storage"], /Amazon|AWS|Every/);
  assert.equal(custom["Encryption at rest"], "Disk only.");
  assert.match(custom.Backups, /1 day\./);
  for (const r of Object.values(custom)) assert.ok(r.endsWith("."), r);
});

test("malformed deployments cannot manufacture a cloud provider or retention period", () => {
  for (const file_storage of [{}, { kind: "s3" }, { kind: "other" }]) {
    const facts = { ...local, file_storage } as DeploymentFacts;
    assert.equal(rows(facts)["File storage"], rows(null)["File storage"]);
  }
  for (const days of [0, 1.5, 3651, "7"]) {
    const declared = { ...local.declared, backup_retention_days: days } as DeploymentFacts["declared"];
    assert.equal(rows({ ...local, declared }).Backups, rows(null).Backups);
  }
  assert.match(rows({ ...local, declared: { ...local.declared, backup_retention_days: 3650 } }).Backups, /3650 days\./);
});

test("sign-in and access state only what the code enforces", () => {
  const text = ACCESS.rows.map((r) => r.v).join(" ");
  assert.match(text, /authenticator app/);
  assert.match(text, /An admin can require it for every member/);
  assert.match(text, /30, 90 or 365 days/);
  assert.match(text, /set up with ScaleCAD support for your organization/);
  assert.doesNotMatch(text, /network address/);
});
