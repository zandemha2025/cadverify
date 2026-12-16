/**
 * "Your files and data" says only what the code does today. These pin the
 * statements that matter most to someone deciding whether to upload a CAD file.
 * Run: node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --test src/components/v4/trust/facts.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { factSection, servicesSection } from "../../site/fact-sections.ts";
import { DEFAULT_LINK_DAYS, LINK_DAYS, madeText } from "../share/words.ts";
import { PENDING_PART_TTL_MS } from "../../../lib/pending-part.ts";
import { RESUME_TTL_MS } from "../../../lib/api/part-upload-plan.ts";
import { ACCESS, ACCOUNT, CHOICES, DATA_PAGE, DELETING, SECTIONS, SERVICES, SHARE_LINKS, UPLOAD_LINE, USE, WHERE, WHO, hostingSection, type DeploymentFacts, type FactSection } from "./facts.ts";

const facts = (s: FactSection) => s.rows.map((r) => r.v).join(" ");
const all = [UPLOAD_LINE, ...DATA_PAGE.meta, ...SECTIONS.flatMap((s) => [s.title, s.short, facts(s)]), ...SERVICES.flatMap((s) => [s.name, s.gets, s.when])].join("\n");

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

test("the upload line names the workspace audience without promising exclusive access", () => {
  const audience = "Everyone in your workspace can see standard saved parts and costs. Controlled parts may need extra permission.";
  assert.ok(UPLOAD_LINE.startsWith(audience));
  assert.ok(WHO.short?.startsWith(audience));
  assert.match(WHO.short ?? "", /Share links and quote packages/);
  assert.ok(DATA_PAGE.meta.includes("Saved to your workspace"));
  assert.match(UPLOAD_LINE, /permission/);
  assert.doesNotMatch(UPLOAD_LINE + " " + WHO.short, /only your team|stays in your organization/i);
  assert(WHO.rows.some(row => row.k === "Server operators"));
});

test("signed-out notices retain the upload anchors and service details without sending readers to account settings", () => {
  const docs = SECTIONS.map(s => factSection(s));
  for (const id of ["who", "use", "delete", "share"]) assert.ok(docs.some(s => s.id === id));
  for (const doc of docs) assert.doesNotMatch(doc.href ?? "", /^\/(app|developers|sample|pricing)\b/);
  assert.equal(factSection(DELETING).href, "/privacy#retention");
  const services = servicesSection();
  assert.doesNotMatch(services.body, /nothing else|every outside service/i);
  assert.equal(services.bullets?.length, SERVICES.length);
  for (const row of SERVICES) {
    assert.ok(services.bullets?.some(item => item.includes(row.name) && item.includes(row.gets) && item.includes(row.when)));
  }
  for (const section of [...docs, services]) {
    assert.doesNotMatch([section.body, ...(section.bullets ?? [])].join(" "), /[:;]/);
  }
});

test("the upload notice covers failed checks, retained previews and each separate browser store", () => {
  const text = facts(WHERE);
  assert.match(text, /large CAD files.*ZIP.*temporary storage.*different region/i);
  assert.match(text, /failed check.*file name.*upload/i);
  assert.match(text, /large files.*3D preview.*GLB/i);
  assert.match(text, /older.*preview.*other tabs/i);
  const local = WHERE.rows.find(row => row.k === "In this browser")!.v;
  assert.match(local, /out of checks.*account and workspace IDs/i);
  assert.match(local, /reopen.*up to 2 hours/i);
  assert.match(local, /expired.*older.*email.*remain.*lookup or save/i);
  assert.doesNotMatch(local, /store.*with your account email|deleted after 2 hours/i);
  assert.ok(text.includes(PENDING_PART_TTL_MS / 3_600_000 + " hours"));
  assert.match(text, /resume.*file name.*fingerprint/i);
  assert.ok(text.includes(RESUME_TTL_MS / 3_600_000 + " hours"));
  assert.match(text, /can remain/i);
  assert.doesNotMatch(all, /keeps nothing|never saved|no files are stored/i);
});

test("share links disclose public access, direct downloads, unverified replies and the API exception", () => {
  const text = facts(SHARE_LINKS);
  assert.match(text, /Anyone with the link.*without signing in/);
  assert.match(text, /findings/);
  assert.match(text, /Share dialog.*default/);
  assert.ok(text.includes(DEFAULT_LINK_DAYS + " days"));
  for (const choice of LINK_DAYS) assert.ok(text.includes(choice.label));
  assert.match(text, /date up to a year ahead/);
  assert.match(madeText(null), /no end date/);
  assert.match(text, /API.*no end date/);
  assert.match(text, /cost estimate.*CAD file.*separately/);
  assert.match(text, /download.*package/i);
  assert.match(text, /submit.*quote.*unverified/i);
  assert.match(text, /made the link.*admin.*switch it off/);
  assert.match(text, /copies already downloaded/i);
  const downloads = WHO.rows.find((r) => r.k === "Downloads")!.v;
  assert.match(downloads, /quote request.*CAD file.*package/);
  assert.match(downloads, /share link.*if you select/);
});

test("deleting says what goes, who may, what stays, and promises nothing about backups", () => {
  const text = facts(DELETING);
  assert.match(text, /active hold/);
  assert.match(text, /retention policy/);
  assert.match(text, /no one else checked or costed/);
  assert.match(text, /checks.*cost records.*PDFs/);
  assert.match(text, /stored files.*separate.*retry/i);
  assert.match(text, /It can’t be undone/);
  assert.match(text, /admin can delete the organization/);
  assert.match(text, /file fingerprint.*free checks/i);
  assert.match(text, /email.*network address.*browser/);
  assert.match(text, /usage counts.*without.*fingerprint/i);
  assert.match(text, /backups.*earlier file versions/i);
  assert.doesNotMatch(text, /at once|immediately|no trace/i);
  assert.doesNotMatch(text, /\b\d+ days\b/);
  // Account deletion is in the app, with what blocks it and what stays.
  assert.match(text, /only admin.*other members/);
  assert.match(text, /email fingerprint.*free checks.*catalog/i);
  assert.match(text, /billing.*invoices/i);
  assert.doesNotMatch(text, /isn’t in ScaleCAD yet/);
});

test("a work address alone does not grant access to a coworker’s files", () => {
  const who = facts(WHO);
  assert.match(who, /work email alone doesn’t give coworkers access/i);
  assert.match(who, /your own workspace/i);
  assert.match(who, /invitation.*company sign-in.*active workspace/i);
});

test("organization members see saved costs and staff access is separate from storage access", () => {
  assert.match(facts(WHO), /members.*saved parts.*cost records/i);
  const staff = WHO.rows.find((r) => r.k === "ScaleCAD staff")!.v;
  assert.match(staff, /file names/);
  assert.match(staff, /audit.*file contents/i);
  assert.match(facts(WHO), /storage.*database/);
});

test("signup, pilot email and remote photo processing explain which data moves and when", () => {
  assert.match(facts(ACCOUNT), /email.*password.*time zone/i);
  assert.doesNotMatch(ACCOUNT.rows[0].v, /your name|full name/i);
  assert.match(facts(ACCOUNT), /pilot.*company.*deployment.*network address/i);
  const email = SERVICES.find((s) => s.name.startsWith("Resend"))!;
  assert.match(email.gets, /pilot.*email.*company.*deployment.*description/i);
  const photo = SERVICES.find((s) => s.name.startsWith("Replicate"))!;
  assert.match(photo.gets, /image/);
  assert.match(photo.when, /remote.*consent/i);
  assert.match(facts(USE), /Photo to 3D.*Replicate/);
  assert.doesNotMatch(all, /no AI service|nothing else receives|every outside service/i);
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
  assert.match(crm.gets, /account ID.*email.*contact phone/i);
  assert.match(crm.gets, /no CAD files, file names or results/i);
  assert.match(crm.when, /enabled/i);
  assert.match(facts(ACCOUNT), /requests.*Notion’s trash/);
  assert.doesNotMatch(all, /Notion empties its trash|\bAlways\b/);
  // it-13: said plainly, it doesn't depend on the privacy choices.
  assert.match(crm.when, /independent of analytics/i);
});

test("three separate privacy choices, each with its own vendor row (it-23)", () => {
  const names = SERVICES.map((s) => s.name);
  assert.ok(names.includes("PostHog (product analytics)") && names.includes("PostHog (session recordings)") && names.includes("RB2B (business visitors)"));
  assert.match(SERVICES.find((s) => s.name === "RB2B (business visitors)")!.when, /Only with business visitor identification on/);
  const text = CHOICES.rows.map((r) => r.v).join(" ");
  assert.match(text, /supplier share pages/i);
  assert.match(text, /RB2B.*reload/);
  assert.match(text, /Do Not Track/);
});

const local: DeploymentFacts = {
  file_storage: { kind: "local", region: null, encryption: null, s3_compatible: false },
  declared: { hosting: null, data_region: null, encryption_at_rest: null, backup_retention_days: null },
};
const rows = (d: DeploymentFacts | null) => Object.fromEntries(hostingSection(d).rows.map(({ k, v }) => [k, v]));

test("a missing provider, region, backup term or encryption statement stays visibly unknown", () => {
  const unknown = rows(null);
  assert.deepEqual(Object.keys(unknown), ["Saved files", "Temporary uploads", "Hosting provider", "Data region", "Encryption at rest", "Backups"]);
  for (const v of Object.values(unknown)) assert.match(v, /Not stated for this deployment/);
  const region = rows({ ...local, declared: { ...local.declared, data_region: "fixture-east" } });
  assert.match(region["Saved files"], /server’s own disk/);
  assert.equal(region["Temporary uploads"], unknown["Temporary uploads"]);
  assert.equal(region["Data region"], "fixture-east.");
  for (const k of ["Hosting provider", "Encryption at rest", "Backups"]) assert.equal(region[k], unknown[k]);
  const provider = rows({ ...local, declared: { ...local.declared, hosting: "Example Host" } });
  assert.equal(provider["Hosting provider"], "Example Host.");
  assert.equal(provider["Data region"], unknown["Data region"]);
});

test("KMS applies only to object writes, independently of operator statements", () => {
  const store: DeploymentFacts["file_storage"] = { kind: "s3", region: "us-east-1", encryption: "sse-kms", s3_compatible: false };
  const s3 = rows({ ...local, file_storage: store });
  assert.match(s3["Saved files"], /Amazon S3.*us-east-1.*requests SSE-KMS/);
  assert.equal(s3["Temporary uploads"], rows(null)["Temporary uploads"]);
  assert.equal(s3["Encryption at rest"], rows(null)["Encryption at rest"]);
  assert.equal(s3["Data region"], rows(null)["Data region"]);
  const custom = rows({
    file_storage: { ...store, s3_compatible: true, region: null },
    declared: { ...local.declared, encryption_at_rest: "Disk only.", backup_retention_days: 1 },
  });
  assert.match(custom["Saved files"], /S3-compatible.*region.*not stated/);
  assert.doesNotMatch(custom["Saved files"], /Amazon|AWS|Every/);
  assert.equal(custom["Encryption at rest"], "Disk only.");
  assert.match(custom.Backups, /1 day\./);
  for (const r of Object.values(custom)) assert.ok(r.endsWith("."), r);
});

test("malformed deployments cannot manufacture a cloud provider or retention period", () => {
  for (const file_storage of [{}, { kind: "s3" }, { kind: "other" }]) {
    const facts = { ...local, file_storage } as DeploymentFacts;
    assert.equal(rows(facts)["Saved files"], rows(null)["Saved files"]);
    assert.equal(rows({ ...local, direct_upload_storage: facts.file_storage })["Temporary uploads"], rows(null)["Temporary uploads"]);
  }
  for (const days of [0, 1.5, 3651, "7"]) {
    const declared = { ...local.declared, backup_retention_days: days } as DeploymentFacts["declared"];
    assert.equal(rows({ ...local, declared }).Backups, rows(null).Backups);
  }
  assert.match(rows({ ...local, declared: { ...local.declared, backup_retention_days: 3650 } }).Backups, /3650 days\./);
});

test("public and workspace notices separate the locations of temporary uploads and saved files", () => {
  const deployment: DeploymentFacts = {
    file_storage: { kind: "s3", region: "us-west-2", encryption: null, s3_compatible: false },
    direct_upload_storage: { kind: "s3", region: "eu-central-1", encryption: "sse-kms", s3_compatible: false },
    declared: { hosting: null, data_region: null, encryption_at_rest: null, backup_retention_days: null },
  };
  const section = hostingSection(deployment);
  const bullets = factSection(section).bullets!;
  assert.ok(bullets.includes("Saved files · Amazon S3, region us-west-2."));
  assert.ok(bullets.includes("Temporary uploads · Amazon S3, region eu-central-1. ScaleCAD requests SSE-KMS when writing to this store."));
  assert.equal(rows(deployment)["Encryption at rest"], rows(null)["Encryption at rest"]);

  // An older endpoint can return a signing region even for a custom provider.
  deployment.file_storage.s3_compatible = true;
  deployment.direct_upload_storage = null;
  const custom = facts(hostingSection(deployment));
  assert.match(custom, /S3-compatible.*region not stated/i);
  assert.doesNotMatch(custom, /us-west-2|eu-central-1|Amazon S3|KMS/);
  assert.equal(rows(deployment)["Temporary uploads"], rows(null)["Temporary uploads"]);
});

test("sign-in and access state only what the code enforces", () => {
  const text = ACCESS.rows.map((r) => r.v).join(" ");
  assert.match(text, /Sign in.*available/);
  assert.doesNotMatch(text, /Google/);
  assert.match(text, /authenticator app/);
  assert.match(text, /admin can require it/);
  assert.match(text, /30, 90 or 365 days/);
  assert.match(text, /no expiry/);
  assert.match(text, /set up with ScaleCAD support for your organization/);
  assert.doesNotMatch(text, /network address/);
});
