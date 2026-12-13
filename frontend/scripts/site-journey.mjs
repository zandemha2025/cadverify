import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';

const base = process.env.APP_URL || 'http://localhost:3000';
const output = (process.env.E2E_ARTIFACT_DIR || new URL('../../.gstack/qa-reports/website-redesign/', import.meta.url).pathname).replace(/\/?$/, '/');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
page.on('console', message => { if(message.type() === 'error' && !message.text().includes('503') && !message.text().includes('mailto:') && !(message.text().includes('400') && message.location().url.includes('/api/auth/password/reset/complete'))) errors.push(message.text()); });
const checks = [];
// UI fixture only: never contact CAPTCHA providers or send real sign-in emails.
await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', route => route.fulfill({ contentType: 'application/javascript', body: `const widgets=new Map();window.turnstile={render(el,opts){const id=String(widgets.size);widgets.set(id,opts);queueMicrotask(()=>opts.callback('ui-test-token'));return id},reset(id){queueMicrotask(()=>widgets.get(id)?.callback('ui-test-token'))},remove(id){widgets.delete(id)}};` }));
async function visit(route) {
  const response = await page.goto(base + route, { waitUntil: 'networkidle' });
  if (response) assert.equal(response.status(), 200, route);
  else assert(route.includes('#') && new URL(page.url()).pathname === new URL(base + route).pathname, `Expected a document response or fragment navigation: ${route}`);
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator('h1').count(), 1, `One heading on ${route}`);
  for (const href of await page.locator('a[href^="mailto:"]').evaluateAll(links => links.map(link => link.getAttribute('href')))) {
    assert.match(href, /^mailto:[^?]+@scalecad\.ai(?:\?|$)/, `Branded contact on ${route}`);
  }
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `No overflow on ${route}`);
  for (const anchor of await page.locator('a[href^="#"]').evaluateAll(links => links.map(link => link.getAttribute('href')))) {
    assert(await page.locator(`[id="${anchor.slice(1)}"]`).count(), `Missing anchor ${route}${anchor}`);
  }
}
try {
  await visit('/');
  assert.equal((await page.locator('h1').innerText()).replace(/\s+/g, ' '), 'Can you make it?');
  await page.getByRole('navigation', { name: 'Primary', exact: true }).getByRole('link', { name: 'Pricing', exact: true }).waitFor();
  const homeOffer = page.locator('section').filter({has: page.getByRole('link', {name:'Compare plans', exact:true})});
  const homePrice = await homeOffer.locator('span.display.num').filter({hasText:/^(By request|\$.*\/(mo|yr))$/}).innerText();
  await homeOffer.getByText('One factory, up to 500 supported parts over 4–6 weeks. Confirm the first-year credit in your annual agreement.', {exact:true}).waitFor();
  await page.screenshot({ path: output + 'home-desktop.png', fullPage: true });
  await page.screenshot({ path: output + 'hero-desktop.png' });
  const apiRequests = [];
  page.on('request', request => { if(request.url().includes('/api/proxy/')) apiRequests.push(request.url()); });
  await page.getByRole('link', { name: 'View sample output', exact: true }).click();
  await page.getByRole('button', { name: 'What’s wrong with the design?', exact: true }).click();
  await page.getByRole('heading', { name: 'Two problems. Neither one stops a lathe.' }).waitFor();
  await page.getByRole('button', { name: 'What will it cost?', exact: true }).click();
  await page.getByRole('heading', { name: '$14.14 a part. Here’s where it goes.' }).waitFor();
  await page.getByRole('button', { name: /Hourly machine rate/ }).click();
  await page.getByText('What the example shop charges per hour for this printer. On your account, it’s your own rate.').waitFor();
  await page.getByRole('link', { name: 'Sample part', exact: true }).click();
  await page.waitForURL('**/sample');
  await page.getByRole('button', { name: 'Design review', exact: true }).click();
  // The injection-molding row names its blocking finding: "Blocked: <finding>" (a5bc6367).
  await page.locator('.cv-evidence-rows > div', { has: page.getByText('Injection molding', { exact: true }) }).getByText('Blocked: 1 sidewall < 1.0° draft', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Resource estimate', exact: true }).click();
  await page.getByText('$14.14', { exact: true }).waitFor();
  assert.match(await page.locator('.cv-sample-note').innerText(), /No measured outcomes/);
  await page.locator('.cv-source-details summary').first().click();
  await page.getByText(/CAD volume 4.63/).waitFor();
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download record' }).click();
  const download = await downloadEvent;
  assert.equal(download.suggestedFilename(), 'scalecad-sample.json');
  await page.screenshot({ path: output + 'sample-desktop.png', fullPage: true });
  assert.deepEqual(apiRequests, [], 'Public sample requires no backend');
  await page.getByRole('link', { name: 'Continue with your own part' }).click();
  await page.waitForURL(url => url.pathname === '/login');
  assert.match(page.url(), /next=(%2F|\/)(analyze|verify)/);
  await page.getByRole('link', { name: 'Create an account', exact: true }).click();
  await page.waitForURL(url => url.pathname === '/signup');
  assert.match(page.url(), /next=(%2F|\/)(analyze|verify)/);
  // Stub only account requests: never create users or send credentials to a live service.
  await page.route('**/api/auth/signup', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Account service is temporarily unavailable. Please try again shortly.' }) }));
  await page.getByLabel('Full name', { exact: true }).fill('ScaleCad QA User');
  await page.getByLabel('Email', { exact: true }).fill('website-check@example.test');
  await page.getByLabel('Password', { exact: true }).fill('sample-test-123');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByText('Account service is temporarily unavailable. Please try again shortly.', { exact: true }).waitFor();
  assert(await page.getByRole('button', { name: 'Create account', exact: true }).isEnabled());
  await page.screenshot({ path: output + 'signup-desktop.png', fullPage: true });
  checks.push('Homepage → sample → all evidence views → source disclosure → download → login → signup; destination retained; retryable outage state');
  const routes = ['/method','/platform','/teams','/teams/in-house-manufacturing','/teams/design-engineering','/teams/cost-engineering','/teams/sourcing','/teams/shop-owners','/security','/developers','/api-reference','/company','/pilot-report','/status','/privacy','/terms','/dpa','/pricing','/about','/contact','/pilot'];
  for(const route of routes) await visit(route);
  checks.push(`${routes.length} supporting routes: HTTP 200, one h1, valid anchors, no horizontal overflow`);
  await visit('/about');
  assert.equal(new URL(page.url()).pathname, '/company', 'About resolves to the canonical company page');
  await page.getByRole('heading', { name: 'Nazeem Ahmed · Founder' }).waitFor();
  await visit('/pricing');
  await page.getByRole('heading', { name: 'Free to start.' }).waitFor();
  assert((await page.locator('h1').boundingBox()).y < 500, 'Pricing headline stays above the fold');
  await page.getByText('One factory, up to 500 supported parts, 4–6 weeks.', {exact:true}).waitFor();
  await page.getByText('Discuss up to 25 parts for free. Agree on data handling before sharing CAD.', {exact:true}).waitFor();
  for (const name of ['Plan a pilot', 'Discuss a pilot']) {
    assert.equal(await page.locator('main').getByRole('link', {name, exact:true}).getAttribute('href'), '/pilot');
  }
  const credit = page.locator('details').filter({hasText:'Is the pilot fee credited?'});
  await credit.locator('summary').click();
  assert.match(await credit.innerText(), /If you continue with an annual agreement, the \$7,500 pilot fee counts toward the first year\. Confirm the credit in the order form\./);
  const pro = page.locator('main .tier').filter({has:page.getByText('Pro', {exact:true})});
  const price = await pro.locator('span.disp').innerText();
  assert.equal(price, homePrice, 'The home and pricing pages show the same offer');
  if (price === 'By request') {
    assert.equal(await pro.getByRole('link', {name:'Ask about Pro', exact:true}).getAttribute('href'), '/contact');
    assert.equal(await pro.getByRole('link', {name:'Use ScaleCAD', exact:true}).count(), 0);
  } else {
    assert.match(price, /^\$[\d,]+(?:\.\d\d)?\/(?:mo|yr)$/);
    assert.equal(await pro.getByRole('link', {name:'Use ScaleCAD', exact:true}).getAttribute('href'), '/signup');
  }
  assert.doesNotMatch(await page.locator('main').innerText(), /Contact us/);
  assert.doesNotMatch(await page.locator('main').innerText(), /\[149\]|\[50\]/);
  await page.screenshot({ path: output + 'pricing-desktop.png', fullPage: true });
  await visit('/contact');
  assert.equal(await page.locator('main a[href="mailto:nazeem@scalecad.ai"]').count(), 2);
  await visit('/security');
  await page.getByRole('link', { name: 'Email the security contact', exact: true }).waitFor();
  checks.push('Audit regressions: pricing and qualification scope, about redirect, founder attribution, branded contacts');
  // UI fixtures never contact Turnstile or send real reset emails.
  await visit('/login');
  await page.getByRole('link', { name: 'Forgot your password?', exact: true }).click();
  await page.waitForURL('**/forgot-password');
  await page.getByRole('heading', { name: 'Forgot your password?', exact: true }).waitFor();
  await visit('/forgot-password');
  if (await page.getByLabel('Account email', { exact: true }).count()) {
    let resetRequest;
    await page.route('**/api/auth/password/reset/start', async route => {
      resetRequest = route.request().postDataJSON();
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: { message: 'Email recovery is temporarily unavailable.' } }) });
    });
    await page.getByLabel('Account email', { exact: true }).fill('recovery-ui@example.test');
    await page.getByRole('button', { name: 'Send reset link', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Email recovery is temporarily unavailable.' }).waitFor();
    assert.equal(resetRequest.turnstileToken, 'ui-test-token');
    await page.unroute('**/api/auth/password/reset/start');
    await page.route('**/api/auth/password/reset/start', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
    await page.reload();
    await page.getByLabel('Account email', { exact: true }).fill('recovery-ui@example.test');
    await page.getByRole('button', { name: 'Send reset link', exact: true }).click();
    await page.getByRole('status').filter({ hasText: 'If an active password account matches' }).waitFor();
    await page.unroute('**/api/auth/password/reset/start');
    checks.push('Password recovery request: CAPTCHA token, retryable outage, generic acknowledgement (email/CAPTCHA fixture only)');
  } else {
    await page.getByRole('alert').filter({ hasText: 'Email password recovery is unavailable here.' }).waitFor();
    checks.push('Password recovery request: honest unavailable state without configured Turnstile site key');
  }
  await page.screenshot({ path: output + 'forgot-password-desktop.png', fullPage: true });
  await visit('/reset-password');
  await page.getByRole('alert').filter({ hasText: 'missing or malformed' }).waitFor();
  const resetToken = 'A'.repeat(43);
  let resetPayload;
  let resetPosts = 0;
  await page.route('**/api/auth/password/reset/complete', async route => {
    resetPosts++;
    resetPayload = route.request().postDataJSON();
    await route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ detail: { message: 'This reset link is invalid or expired. Request a new link.' } }) });
  });
  await visit(`/reset-password#token=${resetToken}`);
  await page.getByLabel('New password', { exact: true }).waitFor();
  assert.equal(new URL(page.url()).hash, '', 'Reset proof is scrubbed from the visible URL');
  assert.equal(resetPosts, 0, 'Visiting the email link never consumes it');
  await page.getByLabel('New password', { exact: true }).fill('UITestPassword456');
  await page.getByLabel('Confirm new password', { exact: true }).fill('DifferentPassword456');
  await page.getByRole('button', { name: 'Reset password', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'do not match' }).waitFor();
  assert.equal(resetPosts, 0, 'Mismatched confirmation stays local');
  await page.getByLabel('Confirm new password', { exact: true }).fill('UITestPassword456');
  await page.getByRole('button', { name: 'Reset password', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'invalid or expired' }).waitFor();
  assert.deepEqual(resetPayload, { token: resetToken, password: 'UITestPassword456' });
  await page.unroute('**/api/auth/password/reset/complete');
  await page.route('**/api/auth/password/reset/complete', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' }));
  await page.getByRole('button', { name: 'Reset password', exact: true }).click();
  await page.getByRole('heading', { name: 'Password reset', exact: true }).waitFor();
  assert.equal(await page.locator('input[type="password"]').count(), 0);
  await page.locator('main').getByRole('link', { name: 'Log in', exact: true }).waitFor();
  await page.screenshot({ path: output + 'password-reset-success-desktop.png', fullPage: true });
  await page.unroute('**/api/auth/password/reset/complete');
  checks.push('Password reset: missing/expired proof, URL scrubbing, no consumption on GET, password confirmation, success and login (API fixture only)');
  await visit('/teams/design-engineering');
  await page.getByRole('link', { name: 'Talk through your workflow' }).click();
  await page.waitForURL(url => url.pathname === '/pilot');
  assert.equal(await page.getByLabel('What are you working on?').inputValue(), 'Design engineering');
  assert.equal(await page.locator('form').evaluate(form => form.checkValidity()), false);
  await page.getByLabel('Work email', { exact: true }).fill('website-check@example.test');
  await page.getByRole('textbox', { name: 'Company', exact: true }).fill('Website check');
  await page.getByLabel('Your question', { exact: true }).fill('Evaluate an example part. This is an automated UI check; no email is sent.');
  let pilotPayload;
  await page.route('**/api/pilot/request', async route => {
    pilotPayload = route.request().postDataJSON();
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Online intake is temporarily unavailable. Please retry later.' }) });
  });
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Online intake is temporarily unavailable.' }).waitFor();
  const requestId = pilotPayload.requestId;
  assert.match(pilotPayload.what, /^Design engineering:/);
  await page.unroute('**/api/pilot/request');
  await page.route('**/api/pilot/request', async route => {
    assert.equal(route.request().postDataJSON().requestId, requestId, 'Retry keeps its idempotency key');
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'received', receipt: requestId }) });
  });
  await page.getByRole('button', { name: 'Send request', exact: true }).click();
  await page.getByRole('status').filter({ hasText: `CV-${requestId}` }).waitFor();
  await page.unroute('**/api/pilot/request');
  checks.push('Pilot form validates fields, retries outages and shows its receipt (requests stubbed; real persistence covered in human journey)');
  await page.setViewportSize({ width: 390, height: 844 });
  await visit(`/reset-password#token=${resetToken}`);
  await page.getByLabel('New password', { exact: true }).waitFor();
  await page.screenshot({ path: output + 'reset-password-mobile.png', fullPage: true });
  await visit('/');
  await page.screenshot({ path: output + 'home-mobile.png', fullPage: true });
  await page.screenshot({ path: output + 'hero-mobile.png' });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  assert.equal(await page.getByRole('button', { name: 'Close navigation' }).getAttribute('aria-expanded'), 'true');
  await page.getByRole('navigation', { name: 'Primary', exact: true }).getByRole('link', { name: 'Developers', exact: true }).click();
  await page.waitForURL('**/developers');
  await visit('/sample?view=resources');
  await page.getByText('$14.14', { exact: true }).waitFor();
  await page.screenshot({ path: output + 'sample-mobile.png', fullPage: true });
  for(const route of routes) await visit(route);
  await visit('/pricing');
  await page.screenshot({ path: output + 'pricing-mobile.png', fullPage: true });
  await visit('/pilot');
  await page.screenshot({ path: output + 'pilot-mobile.png', fullPage: true });
  await visit('/company');
  await page.screenshot({ path: output + 'company-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 320, height: 740 });
  await visit('/'); await visit('/sample');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await visit('/');
  assert.equal(await page.locator('canvas').count(), 0, 'Marketing renders without WebGL');
  checks.push('390px and 320px layouts, mobile navigation, reduced motion, no WebGL requirement');
  assert.deepEqual(errors, [], 'No browser errors');
  await writeFile(output + 'journey-results.json', JSON.stringify({ base, checks, browserErrors: errors, accountRequests: 'Stubbed only; no real accounts created', liveUpload: 'Requires user session; not claimed as tested' }, null, 2));
  console.log(checks.join('\n'));
} finally { await browser.close(); }
