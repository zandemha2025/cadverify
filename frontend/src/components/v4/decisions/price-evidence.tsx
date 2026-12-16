"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useAuth } from "@/components/ui/auth-provider";
import { R } from "../routes";
import { useShell } from "../shell";
import { Back, Empty, Problem, ScreenTitle, Waiting } from "./components";
import { useRead } from "./data";
import { safeId } from "./domain";
import { NewReceipt, SelectUsage } from "./evidence-form";
import { BulkReceipts } from "./evidence-stage";
import { Records, ReceiptView } from "./evidence-records";
import { PrivateReport, Studies, Lineage } from "./evidence-report";
import { registerPath, type Register } from "./evidence-model";

const tabs = {
  register: "Register",
  add: "Add one line",
  file: "Import CSV",
  report: "Compare",
  studies: "Private studies",
  impact: "Prior decisions",
};

export function PriceEvidence() {
  const { user } = useAuth();
  const { organization } = useShell();
  const params = useSearchParams();
  const tab = params.get("tab") ?? "register";
  const entry = safeId(params.get("entry")),
    receipt = safeId(params.get("receipt")),
    invitation = safeId(params.get("invitation")),
    corrects = safeId(params.get("corrects"));
  const admin = organization?.org_role === "admin";
  const allowed = !!(
    organization &&
    ["admin", "member"].includes(organization.org_role) &&
    user &&
    ["analyst", "admin"].includes(user.role)
  );
  const invalid =
    ["entry", "receipt", "invitation", "corrects"].some(
      (k) => params.has(k) && (!safeId(params.get(k)) || params.getAll(k).length !== 1),
    ) ||
    [entry, receipt, params.get("tab")].filter(Boolean).length > 1 ||
    params.getAll("tab").length > 1 ||
    ((invitation || corrects) && !entry) ||
    !Object.hasOwn(tabs, tab) ||
    (tab === "impact" && !admin);
  const listing = allowed && !invalid && !entry && (tab === "register" || tab === "studies");
  const query = useRead<Register>(listing ? registerPath : null);
  const item = query.data?.records.find((r) => r.id === receipt);
  if (!allowed || invalid)
    return (
      <div className="desk-reading">
        <Back />
        <p className="desk-warning">This page is unavailable. Check the workspace, account and address.</p>
      </div>
    );
  return (
    <div className="desk-stack">
      {(entry || receipt) && <Back label="Price register" href={R.ledger} />}
      <ScreenTitle
        title={receipt ? "Source receipt" : entry ? "Record price evidence" : "Price evidence"}
        subtitle="Private to the authorized workspace. Keep bids, orders, accepted parts and paid costs separate."
        actions={
          listing && (
            <button className="btn" type="button" onClick={query.retry}>
              Refresh register
            </button>
          )
        }
      />
      {!entry && !receipt && (
        <nav className="desk-actions" aria-label="Price evidence">
          {Object.entries(tabs)
            .filter(([slug]) => slug !== "impact" || admin)
            .map(([slug, label]) => (
              <Link
                key={slug}
                href={slug === "register" ? R.ledger : R.ledger + "?tab=" + slug}
                className={tab === slug ? "btn ink" : "btn"}
                aria-current={tab === slug ? "page" : undefined}
              >
                {label}
              </Link>
            ))}
        </nav>
      )}
      {entry && (
        <NewReceipt
          key={entry + ":" + invitation + ":" + corrects}
          id={entry}
          invitation={invitation}
          corrects={corrects}
        />
      )}
      <Problem error={query.error} retry={query.retry} />
      {query.loading && <Waiting />}
      {query.data &&
        (receipt ? (
          item ? (
            <ReceiptView row={item} refresh={query.retry} />
          ) : (
            <Empty title="Receipt unavailable">
              <p>Confirm your access to the associated use.</p>
            </Empty>
          )
        ) : tab === "studies" ? (
          <Studies records={query.data.records} />
        ) : (
          <Records list={query.data} />
        ))}
      {tab === "add" && <SelectUsage />}
      {tab === "file" && <BulkReceipts />}
      {tab === "report" && <PrivateReport />}
      {tab === "impact" && <Lineage />}
    </div>
  );
}
