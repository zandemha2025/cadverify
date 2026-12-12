import { FALLBACK_PLANS, formatProPrice } from "@/lib/billing";
import { getPlans } from "@/lib/plans";
import { SiteShell, SiteCta } from "./site-shell";

export async function PrecisePricing() {
  const plans = await getPlans();
  const { free, pro } = plans;
  const price = pro.checkout_available && pro.price?.currency.toLowerCase() === "usd" ? formatProPrice(pro.price) : null;
  const catalog = free.catalog_parts ? `${free.catalog_parts} with work email` : "Unavailable";
  return <SiteShell><div className="precise precise-pricing">
<section className="s-dark" style={{"position": "relative", "overflow": "hidden"}}>
<div className="horizon" aria-hidden="true" style={{"height": "600px"}}><div className="hz-glow" style={{"bottom": "-640px"}}></div><div className="hz-arc" style={{"top": "calc(100% - 110px)"}}></div></div>
<div className="wrap" style={{"position": "relative", "zIndex": 2, "paddingTop": "110px", "paddingBottom": "190px", "display": "flex", "flexDirection": "column", "alignItems": "center", "textAlign": "center", "gap": "22px"}}>
<h1 className="disp blurUp" style={{"fontSize": "clamp(52px, 7.4vw, 112px)"}}>Free to start.</h1>
<p className="blurUp b1" style={{"margin": 0, "maxWidth": "560px", "fontSize": "19px", "lineHeight": 1.55, "color": "var(--fg2)", "textWrap": "balance"}}>Try the sample first. Choose a plan for single parts, a catalog or a plant evaluation.</p>
</div>
</section>
<section className="s-light">
<div className="wrap" style={{"paddingTop": "72px", "paddingBottom": "120px"}}>
<div style={{"display": "grid", "gridTemplateColumns": "repeat(auto-fit, minmax(min(280px, 100%), 1fr))", "gap": "12px", "marginTop": "-150px", "position": "relative", "zIndex": 3}}>
<div className="tier " style={{}}>
<div style={{"display": "flex", "flexDirection": "column", "gap": "10px", "position": "relative"}}><span className="lbl" style={{"color": "var(--fg)"}}>Free</span><span className="disp" style={{"fontSize": "60px", "fontWeight": 200}}>$0</span><span style={{"fontSize": "15.5px", "lineHeight": 1.5, "color": "var(--fg2)", "minHeight": "70px"}}>{free.work_checks} checks with a work email, {free.personal_checks} with a personal one.</span></div>
<SiteCta className="btn btn-cta">Try ScaleCAD free</SiteCta>
<ul className="inc" style={{"position": "relative"}}><li><i></i><span>Manufacturing route screening</span></li><li><i></i><span>Mesh repair on a copy</span></li><li><i></i><span>Uses your own machines and prices</span></li><li><i></i><span>Compare estimates with actuals</span></li></ul>
</div>
<div className="tier s-dark" style={{"position": "relative", "overflow": "hidden"}}><span aria-hidden="true" style={{"position": "absolute", "left": "-30%", "right": "-30%", "bottom": "-70%", "height": "110%", "borderRadius": "50%", "background": "radial-gradient(ellipse 50% 50% at 50% 50%, var(--a2), var(--a1) 25%, transparent 64%)", "opacity": 0.4, "filter": "blur(16px)"}}></span>
<div style={{"display": "flex", "flexDirection": "column", "gap": "10px", "position": "relative"}}><span className="lbl" style={{"color": "var(--fg)"}}>Pro</span><span className="disp" style={{"fontSize": "60px", "fontWeight": 200}}>{price ?? "By request"}</span><span style={{"fontSize": "15.5px", "lineHeight": 1.5, "color": "var(--fg2)", "minHeight": "70px"}}>{pro.monthly_checks} single-part checks per billing period.</span></div>
{price ? <SiteCta className="btn btn-cta">Use ScaleCAD</SiteCta> : <a className="btn btn-cta" href="/contact">Ask about Pro</a>}
<ul className="inc" style={{"position": "relative"}}><li><i></i><span>Everything in Free</span></li><li><i></i><span>Recurring check allowance</span></li><li><i></i><span>Same catalog allowance as Free</span></li><li><i></i><span>Pilot required to apply calibration</span></li></ul>
</div>
<div className="tier " style={{}}>
<div style={{"display": "flex", "flexDirection": "column", "gap": "10px", "position": "relative"}}><span className="lbl" style={{"color": "var(--fg)"}}>Pilot</span><span className="disp" style={{"fontSize": "60px", "fontWeight": 200}}>$7,500</span><span style={{"fontSize": "15.5px", "lineHeight": 1.5, "color": "var(--fg2)", "minHeight": "70px"}}>One factory, up to 500 supported parts, 4–6 weeks.</span></div>
<a className="btn btn-ghost" href="/pilot" style={{"position": "relative", "width": "100%"}}>Plan a pilot</a>
<ul className="inc" style={{"position": "relative"}}><li><i></i><span>Review a scoped parts list</span></li><li><i></i><span>Compare documented buy prices</span></li><li><i></i><span>Test estimates when actuals exist</span></li><li><i></i><span>Review assembly and calibration options</span></li></ul>
</div>
<div className="tier " style={{}}>
<div style={{"display": "flex", "flexDirection": "column", "gap": "10px", "position": "relative"}}><span className="lbl" style={{"color": "var(--fg)"}}>Enterprise</span><span className="disp" style={{"fontSize": "60px", "fontWeight": 200}}>Custom</span><span style={{"fontSize": "15.5px", "lineHeight": 1.5, "color": "var(--fg2)", "minHeight": "70px"}}>Agree on sites, data access and delivery scope after a pilot.</span></div>
<a className="btn btn-ghost" href="/contact" style={{"position": "relative", "width": "100%"}}>Talk to us</a>
<ul className="inc" style={{"position": "relative"}}><li><i></i><span>Test volume and turnaround</span></li><li><i></i><span>Review company sign-in</span></li><li><i></i><span>Agree on rate and approval controls</span></li><li><i></i><span>Review hosting requirements</span></li></ul>
</div>
</div>
<div style={{"marginTop": "14px", "display": "flex", "flexWrap": "wrap", "justifyContent": "space-between", "alignItems": "center", "gap": "12px 24px", "padding": "20px 26px", "borderRadius": "20px", "background": "var(--bg2)"}}>
<span style={{"fontSize": "16px"}}><strong style={{"fontWeight": 600}}>Not sure a pilot is right?</strong> <span style={{"color": "var(--fg2)"}}>Discuss up to 25 parts for free. Agree on data handling before sharing CAD.</span></span>
<a className="btn btn-ghost btn-sm" href="/pilot">Discuss a pilot</a>
</div>
{plans === FALLBACK_PLANS && <p role="status">Live allowances are unavailable. These are default limits. Confirm your account limits before starting.</p>}
<h2 className="disp" style={{"marginTop": "120px", "fontSize": "clamp(36px, 4vw, 56px)"}}>Compare plans.</h2>
<p>Work email accounts have a separate catalog allowance. Scroll the comparison to see every plan.</p>
<div role="region" aria-label="Plan comparison" tabIndex={0} style={{"marginTop": "32px", "overflowX": "auto", "borderRadius": "24px", "background": "var(--card)", "padding": "22px 16px 6px"}}>
<table className="cmp">
<thead><tr><th scope="col" style={{"fontFamily": "'Instrument Sans', system-ui, sans-serif", "fontSize": "14px", "fontWeight": 600, "color": "var(--fg2)"}}>What you get</th><th scope="col">Free</th><th scope="col">Pro</th><th scope="col">Pilot</th><th scope="col">Enterprise</th></tr></thead>
<tbody>
  <tr><th scope="row">Single-part checks</th><td>{free.work_checks} work · {free.personal_checks} personal</td><td>{pro.monthly_checks} per billing period</td><td>Up to 500 supported parts in scope</td><td>By agreement</td></tr>
  <tr><th scope="row">Catalog parts</th><td>{catalog}</td><td>{catalog}</td><td>Within pilot scope</td><td>By agreement</td></tr>
  <tr><th scope="row">Machine and rate inputs</th><td>Yes</td><td>Yes</td><td>Yes</td><td>Yes</td></tr>
  <tr><th scope="row">Material screening and mesh repair</th><td>Yes</td><td>Yes</td><td>Yes</td><td>Yes</td></tr>
  <tr><th scope="row">Compare your own jobs</th><td>Yes</td><td>Yes</td><td>Yes</td><td>Yes</td></tr>
  <tr><th scope="row">Assembly analysis</th><td>No</td><td>No</td><td>Yes</td><td>By agreement</td></tr>
  <tr><th scope="row">Apply a calibration</th><td>No</td><td>No</td><td>Eligible jobs only</td><td>By agreement</td></tr>
  <tr><th scope="row">Company sign-in and directory sync</th><td>No</td><td>No</td><td>Discuss scope</td><td>By agreement</td></tr>
  <tr><th scope="row">Customer-hosted deployment</th><td>No</td><td>No</td><td>Requires review</td><td>Requires review</td></tr>
</tbody>
</table>
</div>
</div>
</section>
<section className="s-light faq" style={{"borderTop": "1px solid var(--line)"}}>
<div className="wrap" style={{"paddingTop": "110px", "paddingBottom": "130px", "display": "grid", "gridTemplateColumns": "repeat(auto-fit, minmax(min(400px, 100%), 1fr))", "gap": "32px 96px"}}>
<h2 className="disp" style={{"fontSize": "clamp(36px, 4vw, 56px)"}}>Pricing questions.</h2>
<div>
<details><summary>What happens when my free checks run out?<span className="plus"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"></path></svg></span></summary><p style={{"margin": "0 0 26px", "maxWidth": "620px", "fontSize": "17px", "lineHeight": 1.65, "color": "var(--fg2)"}}>Your free allowance does not renew. Pro adds a recurring allowance for single-part checks. Talk to us about a pilot for assembly analysis or calibration.</p></details>
<details><summary>Why does a work email get more checks?<span className="plus"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"></path></svg></span></summary><p style={{"margin": "0 0 26px", "maxWidth": "620px", "fontSize": "17px", "lineHeight": 1.65, "color": "var(--fg2)"}}>Work email accounts can evaluate a parts list as well as individual parts. Personal accounts include single-part checks.</p></details>
<details style={{"borderBottom": "1px solid var(--line)"}}><summary>Is the pilot fee credited?<span className="plus"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M6 1v10M1 6h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"></path></svg></span></summary><p style={{"margin": "0 0 26px", "maxWidth": "620px", "fontSize": "17px", "lineHeight": 1.65, "color": "var(--fg2)"}}>If you continue with an annual agreement, the $7,500 pilot fee counts toward the first year. Confirm the credit in the order form.</p></details>
</div>
</div>
</section>
</div></SiteShell>; }
