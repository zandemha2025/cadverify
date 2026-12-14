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

test("the upload line names the workspace audience without promising exclusive access", () => {
  const audience = "Everyone in your workspace can see saved parts and costs.";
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
  assert.match(crm.gets, /account ID.*email.*phone/i);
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

test("hosting facts come only from the deployment's configuration, never a guess (it-11)", () => {
  const unknown = hostingSection(null).rows.map((r) => r.v).join(" ");
  assert.doesNotMatch(unknown, /encrypted|KMS|S3|region [a-z]/i);
  assert.match(unknown, /Not stated for this deployment/);
  assert.equal(hostingSection(null).rows.find(r => r.k === "Backups")?.v,
    "The host sets backup retention. Not stated for this deployment. Ask for it in a security review.");
  const local = hostingSection({ file_storage: { kind: "local", region: null, encryption: null, s3_compatible: false }, declared: { hosting: null, data_region: null, encryption_at_rest: null, backup_retention_days: null } });
  assert.match(local.rows[0].v, /server’s own disk/);
  assert.match(local.rows.find(r => r.k === "Encryption at rest")!.v, /Not stated/);
  const s3 = hostingSection({ file_storage: { kind: "s3", region: "us-east-1", encryption: "sse-kms", s3_compatible: false }, declared: { hosting: "Render", data_region: "Oregon, US", encryption_at_rest: null, backup_retention_days: 30 } });
  assert.equal(s3.rows.find(r => r.k === "Saved files")?.v, "Amazon S3, region us-east-1.");
  assert.match(s3.rows.find(r => r.k === "Temporary uploads")!.v, /unconfirmed/i);
  assert.equal(s3.rows.find(r => r.k === "Encryption at rest")?.v, "ScaleCAD requests KMS encryption for saved files.");
  assert.equal(s3.rows.find(r => r.k === "Hosting and region")?.v, "Render, Oregon, US.");
  assert.equal(s3.rows.find(r => r.k === "Backups")?.v,
    "The hosting configuration states 30 days. Deleting in ScaleCAD leaves existing backups unchanged.");
  for (const r of [...local.rows, ...s3.rows]) assert.ok(r.v.endsWith("."), r.k);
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
  assert.ok(bullets.includes("Temporary uploads · Amazon S3, region eu-central-1."));
  assert.equal(section.rows.find(r => r.k === "Encryption at rest")?.v, "ScaleCAD requests KMS encryption for temporary uploads.");

  // An older endpoint can return a signing region even for a custom provider.
  deployment.file_storage.s3_compatible = true;
  deployment.direct_upload_storage = null;
  const custom = facts(hostingSection(deployment));
  assert.match(custom, /S3-compatible.*location is unconfirmed/i);
  assert.doesNotMatch(custom, /us-west-2|eu-central-1|Amazon S3|KMS/);
  assert.match(hostingSection(null).rows.find(r => r.k === "Temporary uploads")!.v, /unconfirmed/i);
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
