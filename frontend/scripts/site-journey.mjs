import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import {
  checkNoFileControls, checkPasswordSignup, checkPublicPage, checkPublicNavigation,
  PUBLIC_NAV_TARGETS, publicRoutes, watchPublicFiles,
} from '../../scripts/e2e/public-site-journey.mjs';

const base = process.env.APP_URL || 'http://localhost:3000';
const output = (process.env.E2E_ARTIFACT_DIR || new URL('../../.gstack/qa-reports/website-redesign/', import.meta.url).pathname).replace(/\/?$/, '/');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
const page = await context.newPage();
const finishPublicEntry = watchPublicFiles(page);
const errors = [];
page.on('pageerror', error => errors.push(error.name));
page.on('console', message => {
  if (message.type() !== 'error') return;
  const text = message.text();
  if (text.includes('503') || text.includes('mailto:')) return;
  if (text.includes('400') && message.location().url.includes('/api/auth/password/reset/complete')) return;
  errors.push('Console error at ' + new URL(page.url()).pathname);
});
const checks = [];
// UI fixture only: never contact CAPTCHA providers or send real sign-in emails.
await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', route => route.fulfill({ contentType: 'application/javascript', body: `const widgets=new Map();window.turnstile={render(el,opts){const id=String(widgets.size);widgets.set(id,opts);queueMicrotask(()=>opts.callback('ui-test-token'));return id},reset(id){queueMicrotask(()=>widgets.get(id)?.callback('ui-test-token'))},remove(id){widgets.delete(id)}};` }));
async function visit(route) {
  const response = await page.goto(base + route, { waitUntil: 'networkidle' });
  if (response) assert.equal(response.status(), 200, route);
  else assert(route.includes('#') && new URL(page.url()).pathname === new URL(base + route).pathname, `Expected a document response or fragment navigation: ${route}`);
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator('h1').count(), 1, `One heading on ${route}`);
  if (publicRoutes.includes(route)) {
    await checkPublicPage(page, route);
    assert.doesNotMatch(await page.locator('body').innerText(), /\b(?:pricing|developers|sample)\b|\$7,500|\$149\b/i, route + ' still sells a plan or promotes an example');
  } else await checkNoFileControls(page);
  for (const href of await page.locator('a[href^="mailto:"]').evaluateAll(links => links.map(link => link.getAttribute('href')))) {
    assert.match(href, /^mailto:[^?]+@scalecad\.ai(?:\?|$)/, `Branded contact on ${route}`);
  }
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `No overflow on ${route}`);
  for (const anchor of await page.locator('a[href^="#"]').evaluateAll(links => links.map(link => link.getAttribute('href')))) {
    assert(await page.locator(`[id="${anchor.slice(1)}"]`).count(), `Missing anchor ${route}${anchor}`);
  }
}
async function checkMenuKeyboard() {
  const header = page.getByRole('banner');
  const open = header.getByRole('button', { name: 'Open navigation' });
  const close = header.getByRole('button', { name: 'Close navigation' });
  const primary = header.getByRole('navigation', { name: 'Primary' });
  const links = PUBLIC_NAV_TARGETS.map(({ label }) => primary.getByRole('link', { name: label, exact: true }));
  const signup = header.getByRole('link', { name: 'Get started' });
  async function press(key, target) {
    await page.keyboard.press(key);
    assert(await target.evaluate(el => el === document.activeElement), `${key} should focus ${target}`);
  }
  async function closed() {
    await open.waitFor();
    assert.equal(await open.getAttribute('aria-expanded'), 'false');
    assert.equal(await primary.isVisible(), false);
  }

  for (const width of [390, 320, 1000]) {
    await page.setViewportSize({ width, height: 844 });
    await closed();
    await signup.focus();
    await press('Tab', open);
    await press('Enter', close);
    await checkPublicNavigation(page);
    await press('Tab', links[0]);
    if (width === 390) await page.screenshot({ path: output + 'menu-keyboard-390.png' });
    await press('Shift+Tab', close);
    for (const link of links) await press('Tab', link);
    await press('Escape', open);
    await closed();
  }

  await press('Space', close);
  for (const link of links) await press('Tab', link);
  await page.keyboard.press('Tab');
  await closed();
  assert(await page.getByRole('main').evaluate(main => main.contains(document.activeElement)), 'Tab exits to page content');
  await open.focus();
  await press('Enter', close);
  await press('Shift+Tab', signup);
  await closed();
  await open.click();
  await close.click();
  await closed();
  await open.click();
  await page.getByRole('main').click({ position: { x: 2, y: 480 } });
  await closed();

  await open.click();
  await press('Tab', links[0]);
  await page.setViewportSize({ width: 1001, height: 844 });
  await header.locator('button[aria-controls="site-navigation"][aria-expanded="false"]').waitFor({ state: 'attached' });
  await checkPublicNavigation(page);
  assert.equal(await open.isVisible(), false);
  await primary.locator('a:focus').waitFor();
  assert(await links[0].evaluate(link => link === document.activeElement), 'Resize preserves focus on Platform');
  await header.getByRole('link', { name: 'ScaleCAD home' }).focus();
  for (const link of links) await press('Tab', link);
  await press('Escape', links.at(-1));
  await press('Tab', header.getByRole('link', { name: 'Sign in' }));
  await page.setViewportSize({ width: 390, height: 844 });
  await closed();
  checks.push('Mobile menu follows the toggle, dismisses on escape, focus exit or outside click, and resets at desktop width');
}
try {
  await visit('/');
  await checkPublicNavigation(page);
  assert.equal(await page.locator('meta[property="og:title"]').getAttribute('content'), 'ScaleCAD — See what it takes to make your part');
  const preview = await context.request.get(base + '/opengraph-image');
  assert.equal(preview.status(), 200);
  assert.match(preview.headers()['content-type'], /image\/png/);
  await writeFile(output + 'social.png', await preview.body());
  const main = page.getByRole('main');
  const primary = main.getByRole('link', { name: 'Create account', exact: true }).first();
  const verifyEntry = async (width, height) => {
    await page.setViewportSize({width, height});
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await primary.getAttribute('href'), '/signup');
    assert(await primary.evaluate((button) => {
      const r = button.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight && r.height >= 44
        && button.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
    }), 'Unobstructed first click at ' + width);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Page fits ' + width);
    await page.screenshot({path: output + 'entry-' + width + '.png'});
  };
  for (const size of [[320,568],[390,844],[768,1024],[1024,768],[1440,900]]) await verifyEntry(...size);
  await page.screenshot({ path: output + 'home-desktop.png', fullPage: true });
  await main.getByRole('link', {name:'Watch demo', exact:true}).click();
  const player = page.getByRole('dialog', {name: 'Inside ScaleCAD'});
  await player.waitFor();
  await player.getByRole('link', {name: 'Explore the steps'}).click();
  await page.waitForURL(url => url.pathname === '/' && url.hash === '#how-it-works');
  await page.waitForFunction(() => {
    const box = document.querySelector('#how-it-works')?.getBoundingClientRect();
    return box && box.top < innerHeight && box.bottom > 0;
  });
  await page.screenshot({ path: output + 'demo-desktop.png' });
  await page.getByText('Which file do I need?', {exact:true}).click();
  await page.getByText(/Export one part from your design software/).waitFor();
  const requests = [];
  page.on('request', req => { if (req.method() === 'POST' && req.url().includes('/api/')) requests.push(new URL(req.url()).pathname); });
  await primary.focus();
  await page.keyboard.press('Enter');
  await page.waitForURL(url => url.pathname === '/signup');
  await checkPasswordSignup(page);
  assert.equal(new URL(page.url()).search, '');
  await page.locator('main').getByRole('link', {name:'Log in', exact:true}).click();
  await page.waitForURL(url => url.pathname === '/login');
  await page.getByLabel('Password', {exact:true}).waitFor();
  await checkNoFileControls(page);
  await page.locator('main').getByRole('link', { name: 'Create an account', exact: true }).click();
  await page.waitForURL(url => url.pathname === '/signup');
  await checkPasswordSignup(page);
  assert.equal(new URL(page.url()).searchParams.get('next') ?? '/verify', '/verify');
  assert.deepEqual(requests, [], 'Account navigation must not submit a form');
  checks.push('Watch demo reaches the walkthrough. Create account opens an email and password form, including after a round trip to Log in.');
  // Stub only account requests: never create users or send credentials to a live service.
  let fields;
  await page.route('**/api/auth/signup', route => {
    fields = Object.keys(route.request().postDataJSON());
    return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ message: 'Account service is temporarily unavailable. Please try again shortly.' }) });
  });
  await page.getByLabel('Email', { exact: true }).fill('website-check@example.test');
  await page.getByLabel('Password', { exact: true }).fill('SiteTestPassword123');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await page.getByText('Account service is temporarily unavailable. Please try again shortly.', { exact: true }).waitFor();
  assert.deepEqual(requests, ['/api/auth/signup']);
  assert(fields.includes('email') && fields.includes('password'));
  assert(!fields.some(key => ['name', 'phone', 'file'].includes(key)));
  assert(await page.getByRole('button', { name: 'Create account', exact: true }).isEnabled());
  await page.getByLabel('Password', {exact:true}).fill('');
  await page.getByLabel('Email', {exact:true}).fill('');
  await page.screenshot({ path: output + 'signup-desktop.png', fullPage: true });
  checks.push('Sign-up offers a retry after a service outage');
  const routes = publicRoutes.filter(route => route !== '/');
  for(const route of routes) await visit(route);
  checks.push(`${routes.length} supporting routes: HTTP 200, one h1, valid anchors, no horizontal overflow`);
  await visit('/about');
  assert.equal(new URL(page.url()).pathname, '/company', 'About resolves to the canonical company page');
  await page.getByRole('heading', { name: 'Nazeem Ahmed · Founder' }).waitFor();
  await visit('/pilot');
  assert.match(await page.locator('main').innerText(), /25 .{0,25}parts/i);
  assert.match(await page.locator('main').innerText(), /500 supported part numbers/);
  for (const path of ['/pricing', '/plans', '/developers', '/sample?view=design']) {
    const retired = await context.request.get(base + path, {maxRedirects:0});
    assert.equal(retired.status(), 308, path);
    assert.equal(new URL(retired.headers().location, base).pathname, '/');
  }
  const cancelled = await context.request.get(base + '/pricing?checkout=cancelled', {maxRedirects:0});
  assert.equal(cancelled.status(), 307);
  assert.equal(new URL(cancelled.headers().location, base).pathname, '/history');
  for (const path of ['/robots.txt', '/sitemap.xml']) {
    const file = await context.request.get(base + path);
    assert.equal(file.status(), 200);
    assert.doesNotMatch(await file.text(), /\/(pricing|developers|sample)\b/);
  }
  await visit('/contact');
  assert.equal(await page.locator('main a[href="mailto:nazeem@scalecad.ai"]').count(), 2);
  await visit('/security');
  await page.getByRole('link', { name: 'Email the security contact', exact: true }).waitFor();
  checks.push('Retired public pages and search listings, pilot scope, company redirect, founder and branded contacts');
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
    await page.getByLabel('Account email', { exact: true }).fill('');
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
  await page.getByRole('link', { name: 'Plan a team pilot' }).click();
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
  await checkMenuKeyboard();
  await page.getByRole('button', { name: 'Open navigation' }).click();
  assert.equal(await page.getByRole('button', { name: 'Close navigation' }).getAttribute('aria-expanded'), 'true');
  const nav = await checkPublicNavigation(page);
  await nav.getByRole('link', {name: 'Platform', exact: true}).click();
  await page.waitForURL('**/platform');
  await page.getByRole('button', { name: 'Open navigation' }).waitFor();
  for (const route of routes) await visit(route);
  await visit('/pilot');
  await page.screenshot({ path: output + 'pilot-mobile.png', fullPage: true });
  await visit('/company');
  await page.screenshot({ path: output + 'company-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 320, height: 740 });
  await visit('/');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await visit('/');
  assert.equal(await page.locator('canvas').count(), 0, 'Marketing renders without WebGL');
  checks.push('390px and 320px layouts, mobile navigation, reduced motion, no WebGL requirement');
  finishPublicEntry();
  checks.push('No public or account screen opened a file picker or sent an upload');
  assert.deepEqual(errors, [], 'No browser errors');
  await writeFile(output + 'journey-results.json', JSON.stringify({ base, checks, browserErrors: errors, accountRequests: 'Stubbed only; no real accounts created', liveUpload: 'Requires user session; not claimed as tested' }, null, 2));
  console.log(checks.join('\n'));
} finally { await browser.close(); }
