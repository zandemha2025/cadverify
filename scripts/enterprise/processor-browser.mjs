// Give this private process a synthetic key and consent. Intercept every untrusted destination locally.
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import fs from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
import {once} from "node:events";
import {spawn} from "node:child_process";
import {createServer} from "node:net";
const frontend = fileURLToPath(new URL("../../frontend/",import.meta.url));
const {chromium}=createRequire(path.join(frontend,"package.json"))("playwright-core");
const out=process.argv[2];
assert(out,"Choose a private output directory.");
await fs.mkdir(out,{recursive:true,mode:0o700});
async function check(mode){
  const listener=createServer().listen(0,"127.0.0.1");
  await once(listener,"listening");
  const {port}=listener.address();
  await new Promise(resolve=>listener.close(resolve));
  const origin="http://127.0.0.1:"+port;
  const service=spawn(process.execPath,["node_modules/next/dist/bin/next","start","-H","127.0.0.1","-p",String(port)],{
    cwd:frontend,stdio:["ignore","ignore","inherit"],
    env:{PATH:process.env.PATH,HOME:process.env.HOME,API_BASE:"http://127.0.0.1:1",NODE_ENV:"production",NEXT_TELEMETRY_DISABLED:"1",
      POSTHOG_PROJECT_TOKEN:"phc_local_probe_do_not_send",ENTERPRISE_RESTRICTED:mode==="restricted"?"1":"0",ENTERPRISE_PROCESSORS:mode==="disabled"?"off":"on"}
  });
  let browser;
  try{
    browser=await chromium.launch({headless:true});
    const p=await browser.newPage({serviceWorkers:"block"});
    const probes=[],notes=[];
    const canary="fixture-PROTECTED-9c4";
    await p.route("**/*",route=>{
      const req=route.request(),u=new URL(req.url());
      if(u.origin===origin)return route.continue();
      const leaked=[req.url(),req.postData(),JSON.stringify(req.headers())].some(s=>s?.includes(canary));
      probes.push({host:u.hostname,leaked});
      return route.abort("blockedbyclient");
    });
    p.on("pageerror",e=>notes.push(e.name));
    await p.addInitScript(()=>{
      localStorage.setItem("scalecad_privacy_choices_v3",JSON.stringify({analytics:true,visitors:true,recordings:true}));
      Object.defineProperty(navigator,"doNotTrack",{value:"0",configurable:true});
    });
    for(let i=0;i<100;i++){
      if(service.exitCode!==null)throw Error("Isolated runtime exited");
      if((await fetch(origin+"/login",{redirect:"manual"}).catch(()=>null))?.ok)break;
      await new Promise(r=>setTimeout(r,100));
    }
    const res=await p.goto(origin+"/login?part="+canary,{waitUntil:"load"});
    assert(res.ok());
    const policy=res.headers()["content-security-policy"]??"";
    await p.locator("input[type=email]").first().fill(canary+"@example.test");
    await p.locator("input[type=email]").first().blur();
    await p.evaluate(()=>window.dispatchEvent(new Event("scalecad:privacy-choices")));
    await p.waitForLoadState("networkidle");
    const enabled=await p.locator('html').getAttribute("data-processors");
    const result={mode,probes,notes,enabled,allowsTelemetry:/posthog|sentry/.test(policy),hasKey:(await p.content()).includes("phc_local_probe_do_not_send")};
    await fs.writeFile(path.join(out,mode+".json"),JSON.stringify(result,null,2));
    console.log(mode,JSON.stringify(result).slice(0,205));
    return result;
  }finally{
    try{if(browser)await browser.close()}finally{if(service.exitCode===null){service.kill("SIGTERM");await once(service,"exit");}}
  }
}
const standard=await check("standard");
assert(standard.probes.some(r=>/posthog/.test(r.host)),"The consent control must attempt telemetry to prove interception works.");
for(const name of ["restricted","disabled"]){
 const r=await check(name);
 assert.equal(r.probes.length,0,"Nonessential destination contacted");
 assert.equal(r.enabled,"off");assert(!r.hasKey&&!r.allowsTelemetry);
 assert.deepEqual(r.notes,[]);
}
