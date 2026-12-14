"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { useAuth } from "@/components/ui/auth-provider";
import { BILLING_CHANGED, billingStatus, PRO_SIGN_IN_HREF, requestCheckout, requestPortal, SALES_MAILTO } from "@/lib/billing";

type Props = {
  label?: string;
  className?: string;
  style?: CSSProperties;
  checkoutAvailable?: boolean;
};

function AccountBillingButton({
  userId, portal, label, className, style, checkoutAvailable,
}: Props & { userId: number; portal: boolean }) {
  const [available, setAvailable] = useState<boolean | null>(checkoutAvailable ?? null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [alreadyPro, setAlreadyPro] = useState(false);
  const manage = portal || alreadyPro;

  useEffect(() => {
    if (manage || checkoutAvailable !== undefined) return;
    let live = true;
    void billingStatus(userId).then((status) => {
      if (!live || !status) return;
      if (status === "changed") {
        setChanged(true);
        setError(BILLING_CHANGED);
      } else setAvailable(status.checkout_available);
    });
    return () => { live = false; };
  }, [checkoutAvailable, manage, userId]);

  async function open() {
    if (working) return;
    if (changed) return window.location.reload();
    setError(null);
    setWorking(true);
    const outcome = await (manage ? requestPortal(userId) : requestCheckout(userId));
    if (outcome.kind === "redirect") return window.location.assign(outcome.url);
    if (outcome.kind === "sign_in") return window.location.assign(outcome.href);
    if (outcome.kind === "manage") setAlreadyPro(true);
    else {
      setChanged(outcome.kind === "changed");
      setError(outcome.message);
    }
    setWorking(false);
  }

  if (!manage && available === false) {
    return <a href={SALES_MAILTO} className={className} style={style}>Email us for more checks</a>;
  }
  const action = alreadyPro ? "Manage billing" : label;
  const pending = manage ? "Opening billing…" : "Opening checkout…";
  return <>
    {alreadyPro && <span role="status">You’re already on Pro. </span>}
    <button type="button" onClick={() => void open()} disabled={working} aria-busy={working} className={className} style={style}>
      {changed ? "Reload billing" : working ? pending : action}
    </button>
    {error && <span role="alert" style={{ display: "block", marginTop: 8, fontSize: 13, lineHeight: 1.5 }}>
      {error} {!changed && !manage && <a href={SALES_MAILTO} style={{ textDecoration: "underline" }}>Email us</a>}
    </span>}
  </>;
}

function BillingButton(props: Props & { portal: boolean }) {
  const { user } = useAuth();
  if (!user) return <a href={PRO_SIGN_IN_HREF} className={props.className} style={props.style}>Sign in for billing</a>;
  return <AccountBillingButton key={user.id} userId={user.id} {...props} />;
}

export function UpgradeButton({ label = "Upgrade to Pro", ...props }: Props) {
  return <BillingButton portal={false} label={label} {...props} />;
}

export function ManageBillingButton({ label = "Manage billing", ...props }: Omit<Props, "checkoutAvailable">) {
  return <BillingButton portal label={label} {...props} />;
}
