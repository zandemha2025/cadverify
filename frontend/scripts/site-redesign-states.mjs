import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';

// Deliberate boundary fixtures: exercise Next's real server/session/proxy code;
// never send email or grant an actual account during a marketing UI check.
let sendStatus = 503;
let logoutStatus = 503;
let receivedEmail;
let receivedNext;
let confirmedEmail;
let magicRequests=0;
const backend = createServer(async (req, res) => {
  res.setHeader('content-type', 'application/json');
  if (req.url === '/auth/me') {
    if (!req.headers.cookie?.includes('dash_session=site-test')) { res.statusCode=401; res.end('{}'); return; }
    res.end(JSON.stringify({ id: 1, email: 'engineer@factory.example', role: 'member', auth_provider: 'magic_link' }));
  } else if (req.url === '/auth/me/usage') res.end(JSON.stringify({ cap: 15, remaining: 12 }));
  else if (req.url === '/auth/logout-all') { res.statusCode=logoutStatus; res.end('{}'); }
  else if (req.url === '/auth/magic/start') {
    magicRequests++;
    const data=await new Response(req,{headers:{"content-type":req.headers["content-type"]}}).formData();
    receivedEmail=data.get('email');
    receivedNext=data.get('next');
    res.statusCode=sendStatus;
    res.end(sendStatus===200 ? JSON.stringify({status:'sent',sent_to:confirmedEmail}) : '{"detail":{"message":"Email delivery is temporarily unavailable."}}');
  } else { res.statusCode=404;res.end('{}'); }
});
backend.listen(0,'127.0.0.1'); await once(backend,'listening');
const port=Number(process.env.E2E_SITE_STATES_PORT || 3219);
const httpBase=`http://localhost:${port}`;
// Production CSP upgrades insecure requests. Exercise it over HTTPS, as deployed.
const tlsDir=mkdtempSync(join(tmpdir(),'scalecad-site-tls-'));
execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-keyout',join(tlsDir,'key.pem'),'-out',join(tlsDir,'cert.pem'),'-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost,IP:127.0.0.1'],{stdio:'ignore'});
const https=createHttpsServer({key:readFileSync(join(tlsDir,'key.pem')),cert:readFileSync(join(tlsDir,'cert.pem'))},(req,res)=>{
  const upstream=request({hostname:'127.0.0.1',port,path:req.url,method:req.method,headers:{...req.headers,'x-forwarded-proto':'https','x-forwarded-host':req.headers.host}},response=>{
    res.writeHead(response.statusCode,response.headers); response.pipe(res);
  });
  upstream.on('error',()=>{res.writeHead(502);res.end();});
  req.pipe(upstream);
});
https.listen(0,'127.0.0.1'); await once(https,'listening');
const base=`https://localhost:${https.address().port}`;
const app=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--port',String(port)],{
  cwd:new URL('..',import.meta.url),
  env:{...process.env,API_BASE:`http://127.0.0.1:${backend.address().port}`,MAGIC_LINK_UI_ENABLED:'1',TURNSTILE_SITE_KEY:'1x00000000000000000000AA',PUBLIC_PASSWORD_SIGNUP_ENABLED:'0',SSO_LOGIN_PATH:'/test-company-login',AUTH_PROXY_SECRET:Buffer.from('site-ui-test-secret-not-a-real-secret-0000').toString('base64')},
  stdio:['ignore','pipe','pipe'],
});
let logs='';app.stdout.on('data',chunk=>logs+=chunk);app.stderr.on('data',chunk=>logs+=chunk);
let browser;
let page;
async function pendingPart() {
  return page.evaluate(async () => {
    const part=await new Promise((resolve,reject)=>{
      const request=indexedDB.open('scalecad-pending-part',1);
      request.onsuccess=()=>{
        const db=request.result;
        const parts=db.transaction('parts').objectStore('parts');
        const count=parts.count();
        const read=parts.get('pending');
        read.onsuccess=()=>{
          if (count.result!==(read.result ? 1 : 0)) reject(new Error('Unexpected staged files in the isolated browser'));
          else resolve(read.result);
        };
        read.onerror=()=>reject(read.error);
        db.close();
      };
      request.onerror=()=>reject(request.error);
    });
    if (!part) return null;
    return {name:part.name,email:part.email,fixtureMatches:await part.file.text()==='ISO-10303-21;'};
  });
}

async function checkCompanyWarning(form) {
  const link=form.getByRole('link',{name:'Sign in with your company account',exact:true});
  const warning=form.getByText('With company sign-in, you’ll need to choose your file again.',{exact:true});
  await warning.waitFor();
  assert.equal(await link.getAttribute('href'),'/test-company-login');
  const id=await warning.getAttribute('id');
  assert(id);
  assert.equal(await link.getAttribute('aria-describedby'),id);
}

try {
  for(let i=0;i<100;i++) {
    if(app.exitCode!==null) throw new Error(logs);
    if(logs.includes("Ready in") && await fetch(httpBase).then(r=>r.ok).catch(()=>false)) break;
    await new Promise(r=>setTimeout(r,200));
    if(i===99) throw new Error(`Site fixture did not start: ${logs}`);
  }
  browser=await chromium.launch({channel:'chrome',headless:true,args:process.env.CI?['--no-sandbox','--disable-dev-shm-usage']:[]});
  const context=await browser.newContext({ignoreHTTPSErrors:true});
  page=await context.newPage();
  page.on("requestfailed", request=>{if(request.failure()?.errorText!=="net::ERR_ABORTED") console.error("Request failed:", request.method(), request.url(), request.failure()?.errorText); });
  page.on("pageerror", error=>console.error("Page error:", error.message));
  page.on("console", message=>{ if(message.type()==="error") console.error("Browser error:",message.text()); });
  await page.route('https://challenges.cloudflare.com/**',r=>r.fulfill({contentType:'application/javascript',body:`window.turnstile={render(el,opts){window.__token=opts;queueMicrotask(()=>opts.callback('ui-test-token'));return 'test'},reset(){queueMicrotask(()=>window.__token.callback('ui-test-token'))},remove(){}};`}));
  await page.goto(base+'/login');
  const create=page.getByRole('link',{name:/Create an account/i});
  await create.click();
  await page.waitForURL(url=>url.pathname==='/signup');
  await page.getByRole('textbox',{name:'Work email',exact:true}).waitFor();
  assert.equal(await page.locator('header').count(),1,'Signup has one navigation after a client transition');
  assert.equal(magicRequests,0,'Navigation cannot request an email');
  await page.goto(base+'/signup?next=%2Fapp%2Fmany%3Fnew%3D1');
  const email=page.getByRole('textbox',{name:'Work email',exact:true});
  await page.getByText('New accounts start with 15 free checks for work email or 3 for personal email.',{exact:true}).waitFor();
  await email.fill('person@gmail.com');
  await page.getByText('New personal accounts start with 3 free checks.',{exact:true}).waitFor();
  await email.fill('Engineer+cell@factory.example');
  await page.getByText('New work accounts start with 15 free checks.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Try ScaleCAD free',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'Email delivery is temporarily unavailable.'}).waitFor();
  assert.equal(receivedEmail,'Engineer+cell@factory.example');
  assert.equal(receivedNext, '/app/many?new=1');
  sendStatus=200;
  confirmedEmail='engineer@factory.example';
  await page.getByRole('button',{name:'Try ScaleCAD free',exact:true}).click();
  await page.getByRole('heading',{name:'Check your inbox.',exact:true}).waitFor();
  const sent=page.getByRole('status').filter({hasText:'Check your inbox.'});
  await sent.getByText(confirmedEmail,{exact:true}).waitFor();
  assert.doesNotMatch(await sent.innerText(),/\+cell|free checks/i);
  await page.getByRole('button',{name:'Use a different email'}).click();
  assert.equal(await email.inputValue(),'');
  confirmedEmail=undefined;
  await email.fill('person@gmail.com');
  await page.getByRole('button',{name:'Try ScaleCAD free',exact:true}).click();
  await sent.waitFor();
  assert.doesNotMatch(await sent.innerText(),/@|free checks/i,'Without a confirmed recipient, never guess the address or remaining checks');
  confirmedEmail='engineer@factory.example';
  // Wait for 'load', not 'networkidle': the marketing page keeps a long-lived
  // connection open (Turnstile), so networkidle can never settle and times out
  // intermittently in CI. The actions below auto-wait for their own elements.
  await page.goto(base, {waitUntil:'load'});
  await page.locator('main input[type="file"]').setInputFiles({name:'part.txt',mimeType:'text/plain',buffer:Buffer.from('invalid')});
  await page.getByRole('alert').filter({hasText:'STEP, STL or IGES'}).waitFor();
  await page.locator('main input[type="file"]').setInputFiles({name:'part.step',mimeType:'application/octet-stream',buffer:Buffer.from('ISO-10303-21;')});
  await page.getByText('part.step',{exact:true}).waitFor();
  const fileForm = page.locator('.cv-upload-signup');
  await checkCompanyWarning(fileForm);
  await fileForm.getByRole('textbox', {name:'Work email',exact:true}).fill('engineer@factory.example');
  await fileForm.getByRole('button', {name:'Try ScaleCAD free',exact:true}).click();
  await fileForm.getByRole('heading', {name:'Check your inbox.',exact:true}).waitFor();
  assert.deepEqual(await pendingPart(),{name:'part.step',email:confirmedEmail,fixtureMatches:true});
  await page.getByRole('button',{name:'Use a different file'}).click();
  await page.getByRole('button',{name:'Check my part',exact:true}).waitFor();
  assert.equal(await pendingPart(),null,'Removing a held file clears its account binding');
  await page.getByText('part.step',{exact:true}).waitFor({state:'hidden'});
  // A visitor can switch between sign-in and sign-up before submitting an email.
  const returnedFile='弁-حامل-'+'x'.repeat(72)+'.step';
  const requestsBeforeSwitch=magicRequests;
  await page.locator('main input[type="file"]').setInputFiles({name:returnedFile,mimeType:'application/octet-stream',buffer:Buffer.from('ISO-10303-21;')});
  await fileForm.getByRole('link',{name:'Sign in',exact:true}).click();
  await page.waitForURL(url=>url.pathname==='/login');
  await page.getByText(returnedFile,{exact:true}).first().waitFor();
  const company = page.getByRole('link', {name:/Continue with enterprise SSO|Sign in with SSO/});
  assert.equal(await company.getAttribute('aria-describedby'), 'sso-file');
  assert.equal(await page.locator('#sso-file').innerText(), 'Choose the file again after company sign-in.');
  await page.getByRole('link',{name:/Create an account/i}).click();
  await page.waitForURL(url=>url.pathname==='/signup');
  const returned=page.locator('.cv-signup-page .cv-signup-card');
  await returned.getByText(returnedFile,{exact:true}).waitFor();
  await checkCompanyWarning(returned);
  assert.equal(magicRequests,requestsBeforeSwitch);
  assert.equal(await pendingPart(),null,'No file stored before submitting an email');
  assert(!decodeURIComponent(page.url()).includes(returnedFile));
  await page.setViewportSize({width:320,height:740});
  assert(await returned.getByText(returnedFile,{exact:true}).evaluate(el=>{
    const box=el.getBoundingClientRect();
    return box.left>=-1 && box.right<=innerWidth+1;
  }),'Long file name fits 320px');
  await email.fill('Engineer+cell@factory.example');
  await returned.getByRole('button',{name:'Try ScaleCAD free',exact:true}).click();
  await sent.getByText(confirmedEmail,{exact:true}).waitFor();
  assert.equal(magicRequests,requestsBeforeSwitch+1);
  assert.equal(receivedNext,null,'A held file checks first');
  assert.deepEqual(await pendingPart(),{name:returnedFile,email:confirmedEmail,fixtureMatches:true});
  await returned.getByRole('button',{name:'Remove file',exact:true}).click();
  await returned.getByText(returnedFile,{exact:true}).waitFor({state:'hidden'});
  assert.equal(await pendingPart(),null);
  await page.setViewportSize({width:1280,height:850});
  // With scripts disabled, the first response must already contain the signed-in navigation.
  const signed=await browser.newContext({ignoreHTTPSErrors:true,javaScriptEnabled:false,viewport:{width:1440,height:1000}});
  await signed.addCookies([{name:'dash_session',value:'site-test',url:base}]);
  const authed=await signed.newPage();
  await authed.goto(base);
  await authed.getByText('12 of 15 checks left',{exact:true}).waitFor();
  assert.equal(await authed.getByRole('link',{name:/Get started|Sign in/}).count(),0);
  assert(await authed.getByRole('link',{name:/Open ScaleCAD/}).count()>0);
  await authed.setViewportSize({width:320,height:740});
  assert(await authed.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1), 'Signed-in header fits 320px');
  await signed.close();
  await context.addCookies([{name:'dash_session',value:'site-test',url:base}]);
  await page.goto(base, {waitUntil:'load'});
  await page.getByLabel('Account', {exact:true}).click();
  const [logoutFailure]=await Promise.all([
    page.waitForResponse(r=>r.url()===base+'/api/auth/logout' && r.request().method()==='POST'),
    page.getByRole('button', {name:'Log out',exact:true}).click(),
  ]);
  assert.equal(logoutFailure.status(),503,await logoutFailure.text());
  await page.getByRole('alert').filter({hasText:'This browser signed out'}).waitFor();
  assert.equal((await context.cookies()).filter(c=>c.name==='dash_session').length,0);
  logoutStatus=200;
  await context.addCookies([{name:'dash_session',value:'site-test',url:base}]);
  await page.goto(base, {waitUntil:'load'});
  await page.getByLabel('Account', {exact:true}).click();
  await page.getByRole('button', {name:'Log out',exact:true}).click();
  await page.locator('header[data-signed-in="false"]').waitFor();

  console.log('PASS: new-account tiers, proxy errors and confirmed recipients, CAD handoff across sign-in and signup, SSO warning, file removal, signed-in navigation and logout');
} catch (error) {
  console.error(logs);
  if (page && !page.isClosed()) console.error(await page.locator("header").innerText().catch(()=>"Header unavailable"));
  throw error;
} finally {
  try { await browser?.close(); } finally { app.kill("SIGTERM"); backend.close(); https.close(); rmSync(tlsDir,{recursive:true,force:true}); }
}
