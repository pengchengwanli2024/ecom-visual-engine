import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { assertBrowserSession, chromePath } from './e2e-session.mjs';

const { E2E_BASE_URL: baseUrl, E2E_EMAIL: email, E2E_PASSWORD: password, E2E_OUTPUT_DIR: outputDir } = process.env;
const fixture = JSON.parse(await fs.readFile(path.join(outputDir, 'ozon-fbs.json'), 'utf8'));
const labels = fixture.labels;
const file = Buffer.from(labels.zip_base64, 'base64');
const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ['--no-sandbox'] });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, acceptDownloads: true });
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('#login-email').fill(email);
  await page.locator('#login-password').fill(password);
  await page.getByRole('button', { name: '登录 / 切换成员账号' }).click();
  await page.locator('#login-password').waitFor({ state: 'hidden' });
  await assertBrowserSession(page, baseUrl);

  const requests = [];
  await page.route(`**/api/commerce/ozon-fbs/${labels.release_id}/labels`, async (route) => {
    const request = route.request();
    assert.equal(request.method(), 'POST');
    const body = request.postDataJSON();
    assert.deepEqual(body.posting_numbers.toSorted(), fixture.verified_postings.toSorted());
    requests.push(body);
    if (requests.length === 1) return route.fulfill({ status: 202, json: labels.pending });
    if (requests.length === 2) return route.fulfill({ json: labels.failed });
    assert.equal(body.retry_generation, labels.failed.generation);
    return route.fulfill({
      headers: { 'content-type': 'application/zip', 'content-disposition': `attachment; filename="${labels.zip_filename}"` },
      body: file,
    });
  });
  await page.getByRole('navigation', { name: '主工作台视图' }).getByRole('button', { name: '智能运营', exact: true }).click();
  await page.getByRole('tab', { name: '上架发布', exact: true }).click();
  await page.getByRole('tab', { name: 'FBS 发货', exact: true }).click();
  await page.getByRole('button', { name: new RegExp(`${fixture.posting} · 已核对备货`) }).press('Enter');
  await page.getByRole('button', { name: '下载 Ozon 标签', exact: true }).press('Enter');
  await page.getByText('Seller 正在生成标签。稍后可查询同一任务。', { exact: true }).waitFor();
  await page.getByRole('button', { name: '查询 Ozon 标签进度', exact: true }).press('Enter');
  const missing = page.getByText(`以下包裹缺少标签，可重新生成。${labels.failed.missing_postings.join('、')}`, { exact: true });
  const retry = page.getByRole('button', { name: '重新生成 Ozon 标签', exact: true });
  await missing.waitFor();
  const feedbackBox = await missing.boundingBox();
  const retryBox = await retry.boundingBox();
  assert(feedbackBox && retryBox && feedbackBox.y - (retryBox.y + retryBox.height) < 24);
  await missing.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(outputDir, 'ozon-fbs-labels-partial-mobile.png') });

  const [download] = await Promise.all([
    page.waitForEvent('download'), retry.press('Enter'),
  ]);
  const saved = path.join(outputDir, labels.zip_filename);
  assert.equal(download.suggestedFilename(), labels.zip_filename);
  await download.saveAs(saved);
  const sha256 = createHash('sha256').update(await fs.readFile(saved)).digest('hex');
  assert.equal(sha256, labels.zip_sha256);

  // Verify barcode scan readback flow on 390px mobile with recorded HTTPS acceptance responses.
  const scanFixture = fixture.label_scans;
  const scanRequests = [];
  if (scanFixture) {
    await page.route(`**/api/commerce/ozon-fbs/${labels.release_id}/label-readback`, async (route) => {
      const request = route.request();
      assert.equal(request.method(), 'POST');
      const body = request.postDataJSON();
      scanRequests.push(body.barcode);
      if (body.barcode === 'OUTSIDE-CODE') {
        return route.fulfill({ status: 409, json: { detail: 'ozon_fbs_scan_outside_release' } });
      }
      if (scanRequests.filter((code) => code !== 'OUTSIDE-CODE').length === 1) {
        return route.fulfill({ status: 200, json: scanFixture.first_response });
      }
      return route.fulfill({ status: 200, json: scanFixture.second_response });
    });

    const scanInput = page.getByLabel('Ozon 包裹标签码');
    await scanInput.fill('OUTSIDE-CODE');
    await scanInput.press('Enter');
    await page.getByText('这个标签不属于本申请的包裹。', { exact: true }).waitFor();

    await scanInput.fill('II4202 1001');
    await scanInput.press('Enter');
    await page.getByText(`标签对应包裹 ${fixture.verified_postings[0]} · 待交运`, { exact: true }).waitFor();
    await page.getByText(`标签已核对 1 / ${fixture.verified_postings.length}`, { exact: true }).waitFor();

    await scanInput.fill('FBS-LOW-89491381-2');
    await scanInput.press('Enter');
    await page.getByText(`标签对应包裹 ${fixture.verified_postings[1]} · 待交运`, { exact: true }).waitFor();
    await page.getByText(`标签已核对 ${fixture.verified_postings.length} / ${fixture.verified_postings.length}`, { exact: true }).waitFor();
  }

  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  assert.deepEqual(requests.map((item) => item.retry_generation), [undefined, undefined, 1]);
  await fs.writeFile(path.join(outputDir, 'ozon-fbs-labels-browser.json'), JSON.stringify({
    release_id: labels.release_id, pending_visible: true, missing_postings: labels.failed.missing_postings,
    retry_generation: labels.failed.generation, filename: labels.zip_filename, sha256,
    missing_feedback_near_retry: true, horizontal_overflow: false,
    label_scans_verified: scanRequests.length === 3,
    source: 'recorded HTTPS Seller acceptance responses',
  }, null, 2) + '\n');
  console.log('FBS label task, partial status, barcode scan readback, and downloaded ZIP verified in the mobile browser.');
} finally {
  await browser.close();
}
