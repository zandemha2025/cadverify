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
let plansReady = false;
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
  else if (req.url === '/billing/plans') {
    res.statusCode = plansReady ? 200 : 503;
    res.end(plansReady ? JSON.stringify({free:{work_checks:15,personal_checks:3,catalog_parts:50,phone_verification_required:true}}) : '{}');
  }
  else if (req.url === '/auth/logout-all') { res.statusCode=logoutStatus; res.end(logoutStatus===200 ? '{"ok":true,"session_version":2}' : '{}'); }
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
  const existing=mode==='existing';
  app=spawn(process.execPath,['node_modules/next/dist/bin/next','start','--hostname','127.0.0.1','--port',String(port)],{
    cwd:new URL('..',import.meta.url),
    env:{
      PATH:process.env.PATH, NODE_ENV:'production', NEXT_TELEMETRY_DISABLED:'1',
      NEXT_PUBLIC_UI_V4:process.env.NEXT_PUBLIC_UI_V4,
      API_BASE:`http://127.0.0.1:${backend.address().port}`,
      AUTH_MODE:magic ? 'hybrid' : existing ? 'password' : 'oidc', PUBLIC_PASSWORD_SIGNUP_ENABLED:mode==='managed' ? '1' : '0',
      MAGIC_LINK_UI_ENABLED:magic ? '1' : '0', TURNSTILE_SITE_KEY:magic ? '1x00000000000000000000AA' : '',
      SSO_LOGIN_PATH:existing ? '' : '/test-company-login', AUTH_PROXY_SECRET:randomBytes(32).toString('base64'),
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
  const deadline = performance.now() + 30_000;
  while (performance.now() < deadline) {
    if(app.exitCode!==null || app.signalCode!==null) throw new Error('Next stopped before readiness');
    const timeout = Math.max(1, Math.min(5000, Math.floor(deadline - performance.now())));
    if (ready && await fetch(httpBase, { signal: AbortSignal.timeout(timeout) }).then(r => r.ok).catch(() => false)) return;
    const remaining = deadline - performance.now();
    if (remaining > 0) await new Promise(r => setTimeout(r, Math.min(200, remaining)));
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

// Map the site's origin to the loopback server. Intercept the vendor loader
// before it can leave the browser and allow only GETs on this local fixture.
async function conflictingAccounts() {
  const ctx = await browser.newContext({ignoreHTTPSErrors:true, viewport:{width:320, height:740}});
  const target = new URL(base);
  target.hostname = 'signin.scalecad.ai';
  try {
    const cookie = {name:'dash_session', path:'/', secure:true, httpOnly:true, sameSite:'Lax'};
    await ctx.addCookies([
      {...cookie, domain:target.hostname, value:'site-test'},
      {...cookie, domain:'.scalecad.ai', value:'older'},
    ]);
    assert.equal((await ctx.cookies(target.href)).filter(c=>c.name===cookie.name).length, 2);
    const tab = await ctx.newPage();
    for (const path of ['/login/complete', workspace]) {
      const result = await tab.goto(target.origin+path);
      assert.equal(result.status(), 409);
      assert.equal(result.headers()['cache-control'], 'no-store');
      assert.equal(tab.url(), target.origin+path);
      assert.match(await tab.locator('body').innerText(), /clear site data/);
      assert.doesNotMatch(await tab.locator('body').innerText(), /site-test|engineer@|older/);
      assert.equal(await tab.locator('input[type=file]').count(), 0);
    }
    await tab.screenshot({path:new URL('session-conflict-320.png',output).pathname});
    evidence.checks.push('A host-only login and a different shared session stop before opening either workspace');
  } finally {
    await ctx.close();
  }
}

async function previousCampaign(tab) {
  await tab.evaluate(() => {
    sessionStorage.setItem('scalecad_attribution', JSON.stringify({utm_campaign:'Spring-order'}));
    sessionStorage.setItem('scalecad_attribution_account', '1');
  });
  assert.deepEqual(await campaignKeys(tab), [true, true]);
}

const campaignKeys = tab => tab.evaluate(() =>
  ['scalecad_attribution', 'scalecad_attribution_account'].map(name => sessionStorage.getItem(name) !== null)
);

async function quotaWithdrawal(mode) {
  const url = new URL(base);
  url.hostname = 'scalecad.ai';
  url.pathname = '/security';
  const key = 'scalecad_privacy_choices_v3';
  const old = 'scalecad_analytics_consent_v2';
  const ctx = await browser.newContext({
    serviceWorkers: 'block', ignoreHTTPSErrors: true, viewport: {width:320, height:740},
    storageState: {cookies: [], origins: [{origin:url.origin, localStorage:[
      {name:key, value:JSON.stringify({analytics:true, recordings:true, visitors:true})},
      {name:old, value:'yes'},
    ]}]},
  });
  let visitors = 0;
  let loads = 0;
  try {
    await ctx.route('**/*', async route => {
      const req = route.request();
      const dest = new URL(req.url());
      if (req.method() !== 'GET') return route.abort();
      if (dest.hostname === 'ddwl4m2hdecbv.cloudfront.net') {
        visitors++;
        return route.fulfill({contentType:'application/javascript', body:'window.testVisitorLoaded=true'});
      }
      if (dest.origin !== url.origin) return route.abort();
      if (req.isNavigationRequest()) loads++;
      return route.continue();
    });
    await ctx.addInitScript(({ key, old, mode }) => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (name, value) {
        if ((this === localStorage && (name === key || name === old)) ||
            (mode === 'page' && this === sessionStorage && name === 'scalecad_privacy_paused')) {
          throw new DOMException('Full', 'QuotaExceededError');
        }
        return set.call(this, name, value);
      };
      const remove = Storage.prototype.removeItem;
      Storage.prototype.removeItem = function (name) {
        if (mode !== 'quota' && this === localStorage && (name === key || name === old)) {
          throw new DOMException('Locked', 'SecurityError');
        }
        return remove.call(this, name);
      };
    }, { key, old, mode });
    page = await ctx.newPage();
    page.on('pageerror', error => browserErrors.push(error.name));
    page.setDefaultTimeout(15_000);
    await page.goto(url.href);
    await page.waitForFunction(() => window.testVisitorLoaded === true);
    assert.equal(visitors, 1);
    const choices = page.getByRole('button', {name:'Privacy choices', exact:true});
    const dialog = page.getByRole('dialog', {name:'Privacy choices'});
    await choices.click();
    assert.equal(await dialog.locator('input:checked').count(), 3);
    await previousCampaign(page);
    const decline = dialog.getByRole('button', {name:'Decline all'});
    if (mode === 'page') {
      await decline.click();
      const warning = dialog.getByRole('alert');
      await warning.waitFor();
      assert.match(await warning.innerText(), /Visitor identification may still be running/);
      await warning.scrollIntoViewIfNeeded();
      await page.screenshot({path:new URL('locked-storage-320.png',output).pathname, animations:'disabled'});
      assert.deepEqual(await campaignKeys(page), [false, false]);
      assert.equal(loads, 1);
      assert.equal(visitors, 1);
      evidence.checks.push('Blocked browser and tab storage explains how to stop a loaded script without a blind reload');
      return;
    }
    await Promise.all([page.waitForEvent('load'), decline.click()]);
    // Verify that the new document has read the saved choices. A network
    // connection can stay open for the lifetime of the page.
    if (mode === 'quota') {
      await choices.click();
      await dialog.waitFor();
      assert.equal(await dialog.locator('input:checked').count(), 0);
    }
    assert.equal(loads, 2);
    assert.equal(visitors, 1, 'A storage error must not restart visitor identification');
    if (mode === 'tab') {
      const warning = page.getByRole('alert').filter({hasText:'This tab has paused all optional tools'});
      await warning.waitFor();
      assert.equal(await page.evaluate(() => sessionStorage.getItem('scalecad_privacy_paused')), 'off');
      await page.screenshot({path:new URL('tab-protection-320.png',output).pathname, animations:'disabled'});
    } else {
      assert.deepEqual(await page.evaluate(keys => keys.map(k => localStorage.getItem(k)), [key,old]), [null,null]);
    }
    await page.reload({waitUntil:'load'});
    if (mode === 'tab') await page.getByRole('button', {name:'Dismiss', exact:true}).click();
    await choices.click();
    await dialog.waitFor();
    assert.equal(await dialog.locator('input:checked').count(), 0);
    assert.equal(visitors, 1);
    assert.equal(loads, 3);
    assert.deepEqual(await campaignKeys(page), [false, false]);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    await page.screenshot({path:new URL('withdrawal-'+mode+'-320.png',output).pathname, animations:'disabled'});
    evidence.checks.push(mode === 'tab' ? 'When removal fails the tab stays opted out after two reloads and explains the scope'
      : 'With full storage, declining revokes both saved choices and the visitor loader stays off across reloads');
  } finally {
    await ctx.close();
  }
}

try {
  await mkdir(output,{recursive:true});
  await startApp('magic');
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--no-proxy-server','--host-resolver-rules=MAP scalecad.ai 127.0.0.1, MAP signin.scalecad.ai 127.0.0.1', ...(process.env.CI?['--no-sandbox','--disable-dev-shm-usage']:[])]});
  const context=await browser.newContext({ignoreHTTPSErrors:true});
  page=await context.newPage();
  page.on('pageerror', error => browserErrors.push(error.name));
  const finishPublicEntry=watchPublicFiles(page);
  let blockChallenge=true;
  let challengeLoads=0;
  const retry=page.getByRole('button',{name:'Retry security check',exact:true});
  const blocked=page.getByRole('alert').filter({hasText:'allow challenges.cloudflare.com'});
  const widget=page.locator('[data-test-challenge]');
  await page.route('https://challenges.cloudflare.com/**',route=>{
    challengeLoads++;
    if (blockChallenge) return route.abort('failed');
    return route.fulfill({contentType:'application/javascript',body:`
      window.turnstile={
        render(el,opts){
          const box=document.createElement('div');
          box.dataset.testChallenge=opts.size;
          box.style.width=opts.size==='compact'?'150px':'300px';
          box.style.height=opts.size==='compact'?'140px':'65px';
          el.append(box);
          window.__token=opts;
          queueMicrotask(()=>opts.callback('ui-test-token'));
          return 'test';
        },
        remove(){document.querySelector('[data-test-challenge]')?.remove()}
      };`});
  });
  await page.setViewportSize({width:320,height:740});
  async function checkChallengeNonce(response) {
    const csp = await response.headerValue("content-security-policy");
    assert(csp);
    const present = await page.evaluate(policy => {
      const loader = [...document.scripts].find(s => s.src.startsWith("https://challenges.cloudflare.com/turnstile/"));
      return !!loader?.nonce && policy.includes("'nonce-" + loader.nonce + "'");
    }, csp);
    assert(present, "The new challenge script must carry this document’s nonce");
  }
  await page.goto(base+'/signup');
  await blocked.waitFor();
  const unknown=page.locator('.cv-email-tier');
  await unknown.filter({hasText:'Check your workspace for your allowance.'}).waitFor();
  assert.doesNotMatch(await unknown.innerText(), /free|\d+ checks/i);
  assert.match(await unknown.innerText(), /Phone verification may apply/);
  await page.getByRole('button',{name:'Send sign-in link',exact:true}).waitFor();
  await emptyFrame('unknown-checks-320');
  assert.equal(magicRequests,0);
  evidence.checks.push('When plan lookup fails, signup offers a sign-in link without promising free checks');
  plansReady=true;
  const signInPage = await page.goto(base+'/login');
  await blocked.waitFor();
  await companyLink(companyLogin);
  await emptyFrame('security-blocked-login-320');
  blockChallenge=false;
  await retry.press('Enter');
  await widget.waitFor();
  assert.equal(await widget.getAttribute('data-test-challenge'),'compact');
  await checkChallengeNonce(signInPage);
  assert.equal(magicRequests,0,'A security retry must not send a link');
  evidence.checks.push('A blocked sign-in challenge explains the error and retries with the keyboard');
  const create=page.getByRole('link',{name:/Create an account/i});
  if (workspace==='/app') {
    const newEmail=page.getByText('A new email creates an account',{exact:true});
    await newEmail.waitFor();
    await page.getByRole('button',{name:'Use password',exact:true}).click();
    await page.getByText('Email and password',{exact:true}).waitFor();
    await page.locator('input[type=password]').waitFor();
    assert.equal(await newEmail.count(),0);
    assert.equal(await create.getAttribute('href'),'/signup','Registration by email remains available');
    await emptyFrame('hybrid-password-320');
    await page.getByRole('button',{name:'Use email link',exact:true}).click();
    await newEmail.waitFor();
    await widget.waitFor();
    assert.equal(await page.locator('input[type=password]').count(),0);
    assert.equal(magicRequests,0);
    evidence.checks.push('Password sign-in and email registration have distinct instructions when switching methods');
  }
  await create.click();
  await page.waitForURL(url=>url.pathname==='/signup');
  await page.getByRole('textbox',{name:'Email',exact:true}).waitFor();
  assert.equal(await page.locator('header').count(),1,'Signup has one navigation after a client transition');
  await companyLink('Sign in with your company account');
  assert.equal(magicRequests,0,'Navigation cannot request an email');
  evidence.checks.push('Sign in opens one email-only signup screen without sending a link');
  const destination='/app/many?new=1';
  const directedSignup='/signup?next='+encodeURIComponent(destination);
  blockChallenge=true;
  const signUpPage = await page.goto(base+directedSignup);
  const email=page.getByRole('textbox',{name:'Email',exact:true});
  const send=page.getByRole('button',{name:'Try ScaleCAD free',exact:true});
  await blocked.waitFor();
  assert(await send.isDisabled());
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await emptyFrame('security-blocked-signup-320');
  await email.fill('person@factory.example');
  blockChallenge=false;
  const beforeRetry=challengeLoads;
  await retry.click();
  await widget.waitFor();
  assert.equal(challengeLoads,beforeRetry+1);
  await checkChallengeNonce(signUpPage);
  evidence.checks.push('Retried sign-in and registration scripts use the nonce from the current document policy');
  assert.equal(await email.inputValue(),'person@factory.example');
  assert.equal(await widget.getAttribute('data-test-challenge'),'compact');
  await page.waitForFunction(()=>!document.querySelector('.cv-signup-card button[type="submit"]').disabled);
  await page.evaluate(()=>window.__token['expired-callback']());
  await page.getByRole('alert').filter({hasText:'security check expired'}).waitFor();
  assert(await send.isDisabled());
  await retry.click();
  await widget.waitFor();
  await page.waitForFunction(()=>!document.querySelector('.cv-signup-card button[type="submit"]').disabled);
  assert.equal(await email.inputValue(),'person@factory.example');
  assert.equal(magicRequests,0);
  evidence.checks.push('Blocked and expired signup checks require a fresh answer without losing the email');
  const existing=page.getByRole('main').getByRole('link',{name:'Sign in',exact:true});
  assert.equal(await existing.getAttribute('href'),'/login?next='+encodeURIComponent(destination));
  await existing.click();
  await page.waitForURL(url=>url.pathname==='/login' && url.searchParams.get('next')===destination);
  await create.click();
  await page.waitForURL(base+directedSignup);
  await email.waitFor();
  assert.equal(magicRequests,0);
  evidence.checks.push('Switching from signup to sign-in and back preserves the requested workspace page');
  await page.locator('.cv-email-tier').filter({hasText:'Free to start. Up to 15 free checks per work email or 3 per personal email. Free checks don’t reset.'}).waitFor();
  // The API can require the check even when the web process has no SMS setting.
  await page.locator('.cv-email-tier').filter({hasText:'Verify your phone before your first free check.'}).waitFor();
  const notice = page.locator('[data-signup-notice]');
  await notice.getByRole('link', { name: 'Terms', exact: true }).waitFor();
  assert.match(await notice.innerText(), /visit dates to Notion/);
  assert(await send.evaluate(button => {
    const note = document.querySelector('[data-signup-notice]');
    return !!(note.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING)
      && note.getBoundingClientRect().bottom <= button.getBoundingClientRect().top;
  }));
  await emptyFrame('phone-notice-320');
  const invalid = page.getByRole('alert').filter({hasText:'email address'});
  for (const [width,value] of [[1440,'engineering+production-planning@workshop'],[320,'المشتريات@مصنع'],[320,''],[320,'buyer@plant']]) {
    await page.setViewportSize({width,height:740});
    await email.fill(value);
    await send.click();
    await invalid.waitFor();
    assert.equal(await invalid.innerText(),value ? 'Enter a complete email address, like you@example.com.' : 'Enter your email address.');
    assert.equal(await email.inputValue(),value);
    assert(await email.evaluate(el=>el===document.activeElement));
    assert.equal(await email.getAttribute('aria-invalid'),'true');
    const describedBy = await email.getAttribute('aria-describedby');
    assert(describedBy?.split(' ').includes(await invalid.getAttribute('id')));
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    assert.equal(magicRequests,0);
    assert(await send.isEnabled());
    if (!value) await emptyFrame('email-required-320');
  }
  await email.fill('person@gmail.com');
  await invalid.waitFor({state:'detached'});
  assert.notEqual(await email.getAttribute('aria-invalid'),'true');
  await page.locator('.cv-email-tier').filter({hasText:'Up to 3 free checks. Personal email. Free checks don’t reset.'}).waitFor();
  await email.fill('Engineer+cell@factory.example');
  await page.locator('.cv-email-tier').filter({hasText:'Up to 15 free checks. Work email. Free checks don’t reset.'}).waitFor();
  await email.evaluate(input=>{ input.value='Buyer+cell@factory.example'; });
  await page.getByRole('button',{name:'Try ScaleCAD free',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'Email delivery is temporarily unavailable.'}).waitFor();
  assert.equal(magicRequests,1);
  evidence.checks.push('An empty or incomplete address returns focus to email. Only a corrected address sends a request.');
  assert.equal(receivedEmail,'Buyer+cell@factory.example');
  assert.equal(receivedNext, '/app/many?new=1');
  sendStatus=200;
  confirmedEmail='buyer@factory.example';
  await page.getByRole('button',{name:'Try ScaleCAD free',exact:true}).click();
  await page.getByRole('heading',{name:'Check your inbox.',exact:true}).waitFor();
  assert.equal(receivedNext, '/app/many?new=1');
  assert.equal(receivedEmail,'Buyer+cell@factory.example');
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
  evidence.checks.push('Email retry keeps the autofilled address and return path. The receipt shows only the confirmed recipient.');
  await page.goto(base+'/signup?next=%2F%2Fother.example');
  await existing.waitFor();
  assert.equal(await existing.getAttribute('href'),'/login','An external return path must be discarded');

  const pilotPath='**/api/pilot/request';
  let pilotReads=0;
  let pilotWrites=0;
  await page.route(pilotPath,route=>{
    if (route.request().method()!=='GET') {
      pilotWrites++;
      return route.abort('failed');
    }
    if (++pilotReads===1) return route.fulfill({status:503,json:{}});
    return route.continue();
  });
  blockChallenge=true;
  await page.goto(base+'/pilot#pilot');
  const pilot=page.getByRole('form',{name:'Plan a pilot'});
  const requestButton=pilot.getByRole('button',{name:'Send request'});
  await pilot.getByRole('alert').filter({hasText:'email us directly'}).waitFor();
  assert(await requestButton.isDisabled());
  await pilot.getByLabel('Your question').fill('Will a pilot review this fixture?');
  await retry.click();
  await blocked.waitFor();
  assert(await requestButton.isDisabled());
  blockChallenge=false;
  await retry.click();
  await widget.waitFor();
  await page.waitForFunction(()=>!document.querySelector('.cv-pilot-form button[type="submit"]').disabled);
  assert.equal(await pilot.getByLabel('Your question').inputValue(),'Will a pilot review this fixture?');
  assert.equal(pilotReads,2);
  assert.equal(pilotWrites,0);
  assert.equal(magicRequests,3);
  await page.unroute(pilotPath);
  evidence.checks.push('Retrying pilot settings and a blocked challenge keeps the question and sends no request');
  for (const edit of [false,true]) {
    // Simulate durable-first intake. The first submission is recorded before its response is lost.
    const recorded=new Map();
    const attempts=[];
    const release=Promise.withResolvers();
    await page.route(pilotPath,async route=>{
      if (route.request().method()==='GET') return route.continue();
      const {requestId,what}=route.request().postDataJSON();
      attempts.push(requestId);
      if (!recorded.has(requestId)) recorded.set(requestId,what);
      if (attempts.length===1) {
        await release.promise;
        return route.abort('connectionreset');
      }
      // Even a successful response cannot confirm an edit with the previous receipt.
      const receipt=edit && attempts.length===2 ? attempts[0] : requestId;
      return route.fulfill({json:{status:'received',receipt}});
    });
    if (edit) {
      await page.goto(base+'/company?workflow=Sourcing#pilot');
      await widget.waitFor();
    }
    const question=pilot.getByLabel('Your question');
    const original='Can we check a fixture?';
    const revised='Can we check a different fixture?';
    const unconfirmed=pilot.getByRole('alert').filter({hasText:'couldn’t confirm'});
    const receipt=pilot.getByRole('status').filter({hasText:'CV-'});
    await pilot.getByLabel('Work email').fill('review@example.test');
    await pilot.getByRole('textbox',{name:'Company',exact:true}).fill('Fixture workshop');
    await question.fill('   ');
    await requestButton.click();
    await pilot.getByRole('alert').filter({hasText:'company and question'}).waitFor();
    assert.equal(attempts.length,0,'A workflow does not replace a missing question');
    await question.fill(original);
    if (!edit) {
      const extra = pilot.locator('input[name="website"]');
      await extra.evaluate(node => { node.value = "https://workshop.example"; });
      await requestButton.click();
      await pilot.getByRole('alert').filter({hasText:'send again'}).waitFor();
      assert.equal(await extra.inputValue(), '');
      assert.equal(attempts.length, 0);
      assert.equal(await receipt.count(), 0);
      assert.equal(await question.inputValue(), original);
      assert.equal(await pilot.getByLabel('Work email').inputValue(), 'review@example.test');
      await pilot.screenshot({
        path: new URL('pilot-autofill.png',output).pathname, animations: 'disabled',
        mask: [pilot.locator('input[type="email"],input[name="company"],textarea')],
      });
    }
    try {
      await requestButton.click();
      await pilot.getByRole('button',{name:'Sending…'}).waitFor();
      for (const name of ['email','company','workflow','what'])
        assert(await pilot.locator('[name="'+name+'"]').isDisabled(),name+' was editable while sending');
    } finally {
      release.resolve();
    }
    await unconfirmed.waitFor();
    assert.equal(await question.inputValue(),original);
    assert.equal(await receipt.count(),0);
    if (edit) {
      await question.fill(revised);
      const stale=page.waitForResponse(res=>res.url()===base+'/api/pilot/request' && res.request().method()==='POST');
      await requestButton.click();
      assert.equal((await stale).status(),200);
      await unconfirmed.waitFor();
      assert.equal(await receipt.count(),0);
      assert.equal(await question.inputValue(),revised);
      assert.notEqual(attempts[1],attempts[0]);
    }
    await requestButton.click();
    await receipt.waitFor();
    assert.equal(attempts.length,edit ? 3 : 2);
    assert.equal(recorded.size,edit ? 2 : 1);
    assert.equal(attempts.at(-1),attempts.at(-2));
    assert(recorded.get(attempts[0]).endsWith(original));
    if (edit) assert.equal(recorded.get(attempts[1]),'Sourcing: '+revised);
    assert.equal(await receipt.getByText('CV-'+attempts.at(-1),{exact:true}).count(),1);
    await page.unroute(pilotPath);
  }
  evidence.checks.push('Pilot intake fixture checks accidental autofill, a lost response, unchanged retry, edited retry and stale receipt');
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
  await previousCampaign(page);
  const [logoutFailure]=await Promise.all([
    page.waitForResponse(r=>r.url()===base+'/api/auth/logout' && r.request().method()==='POST'),
    page.getByRole('button', {name:'Log out',exact:true}).click(),
  ]);
  assert.equal(logoutFailure.status(),503);
  await page.getByRole('alert').filter({hasText:'We asked this browser to clear its local sign-in'}).waitFor();
  assert.equal((await context.cookies()).filter(c=>c.name==='dash_session').length,0);
  assert.deepEqual(await campaignKeys(page), [false, false]);
  logoutStatus=200;
  await context.addCookies([{name:'dash_session',value:'site-test',url:base}]);
  await page.goto(base, {waitUntil:'load'});
  await page.getByLabel('Account', {exact:true}).click();
  await previousCampaign(page);
  await page.getByRole('button', {name:'Log out',exact:true}).click();
  await page.locator('header[data-signed-in="false"]').waitFor();

  await checkPublicPage(page,'/');
  assert.deepEqual(await campaignKeys(page), [false, false]);
  evidence.checks.push('With no analytics SDK, either sign-out clears the account and its campaign');
  evidence.checks.push('Local sign-out on service failure and signed-out navigation after logout');
  await context.close();

  await conflictingAccounts();
  for (const mode of ['quota','tab','page']) await quotaWithdrawal(mode);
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
  evidence.checks.push('Managed access routes to company sign-in and exposes no registration form');
  await managed.close();

  await startApp('existing');
  const existingUsers=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:320,height:740}});
  page=await existingUsers.newPage();
  page.on('pageerror', error => browserErrors.push(error.name));
  page.on('request', req=>{ if(req.method()==='POST') writes.push('unexpected POST'); });
  const finishExisting=watchPublicFiles(page);
  await page.goto(base,{waitUntil:'load'});
  await checkPublicPage(page,'/','managed');
  await page.getByRole('banner').getByRole('link',{name:'Sign in',exact:true}).click();
  await page.waitForURL(url=>url.pathname==='/login');
  await page.locator('input[type=email]').waitFor();
  await page.locator('input[type=password]').waitFor();
  await page.getByText('Access is managed by your organization administrator.',{exact:true}).waitFor();
  assert.equal(await page.locator('a[href^="/signup"]').count(),0);
  assert.equal(await page.getByRole('link',{name:companyLogin}).count(),0);
  assert.equal(await page.getByRole('button',{name:/send link|email me a sign-in link/i}).count(),0);
  await checkNoFileControls(page);
  await emptyFrame('existing-sign-in-320');
  finishExisting();
  assert.deepEqual(writes,[]);
  evidence.checks.push('Existing accounts can sign in by password without a dead-end registration link');
  assert.equal(magicRequests,4);
  assert.deepEqual(browserErrors,[]);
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
