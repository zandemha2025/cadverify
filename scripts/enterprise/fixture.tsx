"use client";
import React from "react";
import {v4Sans, v4Disp} from "@/components/v4/fonts";
import { ShareDialog } from "@/components/v4/share/share-dialog";
import "@/components/v4/v4.css";

export default function Fixture() {
  const [data, setData] = React.useState("demo");
  const [body, setBody] = React.useState("");
  React.useEffect(() => setData(new URLSearchParams(location.search).get("data") || "demo"), []);
  const worst = data === "worst";
  return <div className={[v4Sans.variable,v4Disp.variable].join(" ")}><div className="ob" data-ui="v4">
    <nav style={{ position: "fixed", bottom: 0, left: "45%", background: "white", zIndex: 99999 }}>
      <a href="?data=demo">Demo data</a> · <a href="?data=worst">Worst case</a>
    </nav>
    <ShareDialog key={data} target={{kind: "record", id: "sample", name: worst ?
      "Fixture_AlignmentAssembly_Rev07_InternationalToolingCentre_生产线_القالب.step" : "Alignment fixture.step"}}
      loadPart={async () => ({ quantity: worst ? 10000000 : 420, specs: worst ?
        ["Inspection • First article inspection", "Material • Acier inoxydable"] : [], cadKept: true })}
      create={async payload => {setBody(JSON.stringify(payload)); return {share_url: null, share_expires_at: null}}}
      onClose={() => setBody("closed")} />
    <output hidden>{body}</output>
  </div></div>;
}
