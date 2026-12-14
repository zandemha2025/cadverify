import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { checkNoFileControls, checkPublicPage, watchPublicFiles } from '../../scripts/e2e/public-site-journey.mjs';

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
assert(Number.isInteger(port) && port > 0 && port <= 65535);
const httpBase=`http://127.0.0.1:${port}`;
const workspace=['1','true'].includes(process.env.NEXT_PUBLIC_UI_V4) ? '/app' : '/verify';
const output=new URL('../../.gstack/qa-reports/website-redesign/states/',import.meta.url);
const evidence={commit:process.env.GITHUB_SHA, checks:[], passed:false};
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
let app;
let browser;
let page;
const browserErrors=[];
const companyLogin=/^(Continue with enterprise SSO|Sign in with SSO)$/;

async function stopApp() {
  if (!app || app.exitCode !== null || app.signalCode !== null) return;
  const exit=once(app,'exit');
  app.kill('SIGTERM');
  const timeout=setTimeout(()=>app.kill('SIGKILL'),10_000);
  try { await exit; } finally { clearTimeout(timeout); }
}

// Each signup mode reads server configuration during startup. Reuse the
// loopback proxy and fake identity provider with a fresh Next process.
async function startApp(mode) {
  await stopApp();
  const magic=mode==='magic';
  app=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(port)],{
    cwd:new URL('..',import.meta.url),
    env:{
      PATH:process.env.PATH, NODE_ENV:'production', NEXT_TELEMETRY_DISABLED:'1',
      NEXT_PUBLIC_UI_V4:process.env.NEXT_PUBLIC_UI_V4,
      API_BASE:`http://127.0.0.1:${backend.address().port}`,
      AUTH_MODE:magic ? 'hybrid' : 'oidc', PUBLIC_PASSWORD_SIGNUP_ENABLED:'0',
      MAGIC_LINK_UI_ENABLED:magic ? '1' : '0', TURNSTILE_SITE_KEY:magic ? '1x00000000000000000000AA' : '',
      SSO_LOGIN_PATH:'/test-company-login', AUTH_PROXY_SECRET:randomBytes(32).toString('base64'),
    },
    stdio:['ignore','pipe','pipe'],
  });
  let ready=false;
  for (const stream of [app.stdout,app.stderr]) {
    let tail='';
    stream.on('data',chunk=>{
      if (ready) return;
      const message=tail+chunk.toString();
      ready=message.includes('Ready in');
      tail=message.slice(-8);
    });
  }
  for(let i=0;i<150;i++) {
    if(app.exitCode!==null || app.signalCode!==null) throw new Error('Next stopped before readiness');
    if(ready && await fetch(httpBase,{signal:AbortSignal.timeout(5000)}).then(r=>r.ok).catch(()=>false)) return;
    await new Promise(r=>setTimeout(r,200));
  }
  throw new Error('Site fixture did not start');
}

async function emptyFrame(name) {
  assert.equal(await page.locator('input[type="email"],input[type="password"]').evaluateAll(
    inputs=>inputs.some(input=>input.value.length>0)),false);
  await page.evaluate(()=>document.fonts.ready);
  await page.screenshot({path:new URL(name+'.png',output).pathname,animations:'disabled',fullPage:true});
}

async function companyLink(name) {
  const link = page.getByRole('main').getByRole('link', {name, exact:true});
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), '/test-company-login');
  assert.doesNotMatch(await page.getByRole('main').innerText(), /choose (?:the|your) file again/i);
  await checkNoFileControls(page);
}

try {
  await mkdir(output,{recursive:true});
  await startApp('magic');
  browser=await chromium.launch({channel:'chrome',headless:true,args:process.env.CI?['--no-sandbox','--disable-dev-shm-usage']:[]});
  const context=await browser.newContext({ignoreHTTPSErrors:true});
  page=await context.newPage();
  page.on('pageerror', error => browserErrors.push(error.name));
  const finishPublicEntry=watchPublicFiles(page);
  await page.route('https://challenges.cloudflare.com/**',r=>r.fulfill({contentType:'application/javascript',body:`window.turnstile={render(el,opts){window.__token=opts;queueMicrotask(()=>opts.callback('ui-test-token'));return 'test'},reset(){queueMicrotask(()=>window.__token.callback('ui-test-token'))},remove(){}};`}));
  await page.goto(base+'/login');
  await companyLink(companyLogin);
  const create=page.getByRole('link',{name:/Create an account/i});
  await create.click();
  await page.waitForURL(url=>url.pathname==='/signup');
  await page.getByRole('textbox',{name:'Work email',exact:true}).waitFor();
  assert.equal(await page.locator('header').count(),1,'Signup has one navigation after a client transition');
  await companyLink('Sign in with your company account');
  assert.equal(magicRequests,0,'Navigation cannot request an email');
  evidence.checks.push('Sign in opens one email-only signup screen without sending a link');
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
  assert.equal(receivedNext, '/app/many?new=1');
  assert.equal(receivedEmail,'Engineer+cell@factory.example');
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
  assert.equal(magicRequests,3,'One refused request and two successful submissions');
  evidence.checks.push('Magic-link retry preserves the return path and displays only confirmed recipients');
  await page.setViewportSize({width:320,height:740});
  await page.goto(base, {waitUntil:'load'});
  await checkPublicPage(page,'/');
  const main=page.getByRole('main');
  await main.getByRole('link',{name:'Create account',exact:true}).first().click();
  await page.waitForURL(url=>url.pathname==='/signup' && !url.search);
  await email.waitFor();
  await companyLink('Sign in with your company account');
  await main.getByRole('link',{name:'Sign in',exact:true}).click();
  await page.waitForURL(url=>url.pathname==='/login');
  await companyLink(companyLogin);
  await create.click();
  await page.waitForURL(url=>url.pathname==='/signup');
  await email.waitFor();
  await companyLink('Sign in with your company account');
  assert.equal(magicRequests,3,'Switching forms cannot send email');
  assert.equal(await main.locator('input[type="password"],input[type="tel"],input[name="name"]').count(),0);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Email form fits 320px');
  await emptyFrame('email-entry-320');
  const next=new URL(page.url()).searchParams.get('next');
  assert.equal(next ?? workspace,workspace);
  await email.fill('Engineer+cell@factory.example');
  await main.getByRole('button',{name:'Try ScaleCAD free',exact:true}).click();
  await sent.getByText(confirmedEmail,{exact:true}).waitFor();
  assert.equal(magicRequests,4);
  assert.equal(receivedNext,next);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Confirmed recipient fits 320px');
  assert.equal(await page.evaluate(async () => (await indexedDB.databases()).some(db=>db.name==='scalecad-pending-part')),false,
    'Public sign-up must leave CAD storage untouched');
  finishPublicEntry();
  evidence.checks.push('Account navigation leaves file controls, upload requests and pending storage absent');
  await page.setViewportSize({width:1280,height:850});
  // With scripts disabled, the first response must already contain the signed-in navigation.
  const signed=await browser.newContext({ignoreHTTPSErrors:true,javaScriptEnabled:false,viewport:{width:1440,height:1000}});
  await signed.addCookies([{name:'dash_session',value:'site-test',url:base}]);
  const authed=await signed.newPage();
  await authed.goto(base);
  await authed.getByText('12 of 15 checks left',{exact:true}).waitFor();
  assert.equal(await authed.getByRole('link',{name:/Get started|Sign in/}).count(),0);
  await checkPublicPage(authed,'/','signed-in');
  for (const role of ['banner','main']) {
    const open=authed.getByRole(role).getByRole('link',{name:'Open ScaleCAD',exact:true}).first();
    await open.waitFor();
    assert.equal(await open.getAttribute('href'),workspace);
  }
  await authed.setViewportSize({width:320,height:740});
  assert(await authed.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1), 'Signed-in header fits 320px');
  await signed.close();
  evidence.checks.push('Signed-in header and homepage link directly to the workspace without JavaScript');
  await context.addCookies([{name:'dash_session',value:'site-test',url:base}]);
  await page.goto(base, {waitUntil:'load'});
  await page.getByLabel('Account', {exact:true}).click();
  const [logoutFailure]=await Promise.all([
    page.waitForResponse(r=>r.url()===base+'/api/auth/logout' && r.request().method()==='POST'),
    page.getByRole('button', {name:'Log out',exact:true}).click(),
  ]);
  assert.equal(logoutFailure.status(),503);
  await page.getByRole('alert').filter({hasText:'This browser signed out'}).waitFor();
  assert.equal((await context.cookies()).filter(c=>c.name==='dash_session').length,0);
  logoutStatus=200;
  await context.addCookies([{name:'dash_session',value:'site-test',url:base}]);
  await page.goto(base, {waitUntil:'load'});
  await page.getByLabel('Account', {exact:true}).click();
  await page.getByRole('button', {name:'Log out',exact:true}).click();
  await page.locator('header[data-signed-in="false"]').waitFor();

  await checkPublicPage(page,'/');
  evidence.checks.push('Local sign-out on service failure and signed-out navigation after logout');
  await context.close();

  await startApp('managed');
  const managed=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:390,height:844}});
  page=await managed.newPage();
  page.on('pageerror', error => browserErrors.push(error.name));
  const finishManaged=watchPublicFiles(page);
  const writes=[];
  page.on('request', req=>{ if(req.method()==='POST') writes.push('unexpected POST'); });
  await page.goto(base,{waitUntil:'load'});
  await checkPublicPage(page,'/','managed');
  assert.equal(await page.getByRole('link',{name:/^(Get started|Create account)$/}).count(),0);
  const signIn=page.getByRole('banner').getByRole('link',{name:'Sign in',exact:true});
  assert.equal(await signIn.getAttribute('href'),'/login');
  await signIn.click();
  await page.waitForURL(url=>url.pathname==='/login');
  await companyLink(companyLogin);
  assert.equal(await page.getByRole('link',{name:/Create an account/i}).count(),0);
  assert.equal(await page.locator('input[type=email],input[type=password]').count(),0);
  await page.goto(base+'/signup');
  await page.getByRole('heading',{name:/^(Managed access|Contact your organization administrator)$/}).waitFor();
  await companyLink(companyLogin);
  assert.equal(await page.locator('input[type=email],input[type=password]').count(),0);
  await emptyFrame('managed-access-390');
  finishManaged();
  assert.deepEqual(writes,[]);
  assert.equal(magicRequests,4);
  assert.deepEqual(browserErrors,[]);
  evidence.checks.push('Managed access routes to company sign-in and exposes no registration form');
  evidence.passed=true;
  console.log('Passed email entry, retry, SSO, private workspace links, logout and managed-only access');
} catch (error) {
  evidence.failed={type:error.name, at:error.stack?.match(/site-redesign-states[.]mjs:[0-9]+:[0-9]+/g)};
  console.error('Site fixture failed',evidence.failed);
  process.exitCode=1;
} finally {
  try {
    await writeFile(new URL('evidence.json',output),JSON.stringify({...evidence,magicRequests},null,2)+'\n');
  } finally {
    try { await browser?.close(); } finally {
      await stopApp();
      backend.close();
      https.close();
      rmSync(tlsDir,{recursive:true,force:true});
    }
  }
}
