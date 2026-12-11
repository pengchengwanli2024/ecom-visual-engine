import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { assertBrowserSession, chromePath } from "./e2e-session.mjs";

const { E2E_BASE_URL: baseUrl, E2E_EMAIL: email, E2E_PASSWORD: password, E2E_OUTPUT_DIR: outputDir } = process.env;
const listing = JSON.parse(await fs.readFile(path.join(outputDir, "listing-ozon.json"), "utf8"));
const receipt = listing.catalog;
const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill(password);
  await page.getByRole("button", { name: "登录 / 切换成员账号" }).click();
  await page.locator("#login-password").waitFor({ state: "hidden" });
  await assertBrowserSession(page, baseUrl);
  await page.getByRole("navigation", { name: "主工作台视图" }).getByRole("button", { name: "智能运营", exact: true }).click();
  await page.getByRole("tab", { name: "上架发布", exact: true }).click();
  await page.getByRole("tab", { name: "经营概览", exact: true }).click();

  const table = page.getByRole("region", { name: "商品经营明细" });
  await table.getByRole("columnheader", { name: "平台 SKU" }).waitFor();
  const status = table.getByText("商品档案待复核", { exact: true });
  await status.scrollIntoViewIfNeeded();
  const row = table.getByRole("row").filter({ has: page.getByText("商品档案待复核", { exact: true }) });
  assert.equal(await row.getByText(receipt.report_sku, { exact: true }).count(), 1);
  assert.equal(await row.getByRole("cell", { name: String(receipt.sales_units), exact: true }).count(), 1);
  assert.equal(await row.getByRole("cell", { name: String(receipt.available_inventory), exact: true }).count(), 1);
  assert.equal(await row.getByRole("button", { name: /^商品档案/ }).count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.screenshot({ path: path.join(outputDir, "catalog-identity-review-mobile.png") });

  await row.getByRole("button", { name: `测算补货 ${receipt.report_sku}` }).press("Enter");
  await page.getByText("按店铺快照测算补货", { exact: true }).waitFor();
  console.log("Catalog identity review and keyboard restock entry passed.");

  const photos = listing.picture_readback;
  const pathToCard = `/api/commerce/listing/${photos.matching.release_id}/ozon-card`;
  let pictureReply = photos.errors;
  let cardRequests = 0;
  await page.route(`**${pathToCard}`, async (route) => {
    assert.equal(route.request().method(), "GET");
    cardRequests++;
    await route.fulfill({ json: pictureReply });
  });
  await page.getByRole("tab", { name: "上架发布", exact: true }).click();
  await page.getByRole("tab", { name: "上架审批", exact: true }).press("Enter");
  await page.getByRole("button", { name: new RegExp(listing.sku) })
    .filter({ has: page.getByText("商品身份已核对", { exact: true }) }).press("Enter");

  const inspect = page.getByRole("button", { name: "核对 Ozon 卡片", exact: true });
  const resultCard = page.getByTestId("listing-ozon-card-result");
  await inspect.press("Enter");
  await resultCard.getByText("Seller 报告配图错误，请在 Seller 后台查看详情。", { exact: true }).waitFor();
  await resultCard.getByText("回读 1 张 · 本申请 1 张 · 1 条配图错误", { exact: true }).waitFor();
  assert.equal(await resultCard.getByText("商品卡记录 · 2 张", { exact: true }).count(), 0);
  await resultCard.getByText(photos.errors.card.product_id_exact, { exact: true }).waitFor();
  await resultCard.scrollIntoViewIfNeeded();
  const errorsFits = await page.evaluate(() => document.documentElement.scrollWidth === window.innerWidth);
  assert.equal(errorsFits, true);
  await resultCard.screenshot({ path: path.join(outputDir, "ozon-pictures-error-mobile.png") });

  pictureReply = photos.matching;
  await inspect.press("Enter");
  await resultCard.getByText("Seller 返回的图片数量与本申请一致，请在后台核对主图和顺序。", { exact: true }).waitFor();
  await resultCard.getByText("回读 1 张 · 本申请 1 张", { exact: true }).waitFor();
  await resultCard.screenshot({ path: path.join(outputDir, "ozon-pictures-matched-mobile.png") });
  assert.equal(cardRequests, 2);
  await fs.writeFile(path.join(outputDir, "ozon-picture-browser.json"), JSON.stringify({
    release_id: photos.matching.release_id, product_id: photos.matching.card.product_id_exact,
    displayed_errors_with_same_count: true, displayed_matched_count: true, horizontal_overflow: !errorsFits,
    displayed_picture_endpoint_count_only: true, read_only_requests: cardRequests,
    source: "recorded isolated HTTPS Seller responses",
  }, null, 2) + "\n");
  console.log("Ozon picture results and exact product ID verified in the mobile browser.");

  const sale = listing.sale_readback;
  const readback = page.getByRole("region", { name: "Ozon 商品身份回读" });
  const readbackTrigger = readback.getByRole("button", { name: "查询并保存回读", exact: true });
  await readback.getByText("平台未返回该货号", { exact: false }).waitFor();
  assert.equal(await readback.getByText("Seller 列为在售", { exact: true }).count(), 0);
  let saleReply = sale.reviewing;
  let readbackRequests = 0;
  await page.route(`**/api/commerce/listing/${sale.in_sale.release_id}/ozon-readback`, async (route) => {
    assert.equal(route.request().method(), "POST");
    readbackRequests++;
    await route.fulfill({ json: saleReply });
  });
  await readbackTrigger.press("Enter");
  await readback.getByText("Seller 未列为在售", { exact: true }).waitFor();
  await readback.getByText("审核中", { exact: true }).waitFor();
  await readback.screenshot({ path: path.join(outputDir, "ozon-sale-reviewing-mobile.png") });

  saleReply = sale.in_sale;
  await readbackTrigger.press("Enter");
  await readback.getByText("Seller 列为在售", { exact: true }).waitFor();
  await readback.getByText("审核通过", { exact: true }).waitFor();
  await readback.getByText("查看回读来源", { exact: true }).press("Enter");
  const source = sale.in_sale.readback.latest.availability.source_ref;
  await readback.getByText(source, { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await readback.screenshot({ path: path.join(outputDir, "ozon-sale-verified-mobile.png") });

  saleReply = sale.stock_conflict;
  await readbackTrigger.press("Enter");
  await readback.getByText("本次未确认 Seller 在售状态 · Seller 返回的在售状态和商品资料不一致", { exact: true }).waitFor();
  assert.equal(await readback.getByText("Seller 列为在售", { exact: true }).count(), 0);
  assert.equal(readbackRequests, 3);
  await fs.writeFile(path.join(outputDir, "ozon-sale-browser.json"), JSON.stringify({
    release_id: sale.in_sale.release_id, old_sale_hidden_after_missing_identity: true,
    reviewing_displayed: true, in_sale_displayed: true, conflicting_signals_displayed: true,
    source_visible: true, horizontal_overflow: false, readback_requests: readbackRequests,
    source: "recorded isolated HTTPS Seller responses",
  }, null, 2) + "\n");
  console.log("Ozon moderation and sale state verified in the mobile browser.");
} finally {
  await browser.close();
}
