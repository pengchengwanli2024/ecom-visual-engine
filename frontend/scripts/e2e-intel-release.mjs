import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { assertBrowserSession, chromePath } from "./e2e-session.mjs";

const { E2E_BASE_URL: base, E2E_EMAIL: email, E2E_PASSWORD: password, E2E_OUTPUT_DIR: output } = process.env;
const fixture = JSON.parse(await fs.readFile(path.join(output, "intel-release-fixture.json"), "utf8"));
const browser = await chromium.launch({ executablePath: chromePath, headless: true, args: ["--no-sandbox"] });
const targets = [
  { kind: "listing", title: "上架结果待核对", tab: "上架审批", label: "上架待回读商品", api: "/api/commerce/listing" },
  { kind: "ozon_price", title: "改价结果待核对", tab: "改价审批", label: "INBOX-PRICE", api: "/api/commerce/ozon-prices" },
  { kind: "ozon_fbs", title: "FBS 备货结果待核对", tab: "FBS 发货", label: "90090101-0001-2", api: "/api/commerce/ozon-fbs" },
];

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const writes = [];
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    const pathname = new URL(request.url()).pathname;
    if (request.method() !== "GET" && (pathname.startsWith("/api/commerce/") || pathname.startsWith("/api/intel/"))) {
      writes.push(pathname);
    }
  });
  const login = await page.request.post(base + "/api/auth/login", { data: { email, password } });
  assert.equal(login.status(), 200);
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await assertBrowserSession(page, base);
  const nav = page.getByRole("navigation", { name: "主工作台视图" });
  const verified = [];

  for (const target of targets) {
    const id = fixture.targets[target.kind];
    const unscoped = await page.request.get(base + target.api);
    assert.equal(unscoped.status(), 200);
    assert.ok(!(await unscoped.json()).items.some(item => item.id === id));
    await nav.getByRole("button", { name: "智能运营", exact: true }).press("Enter");
    await page.getByRole("tab", { name: "运营风控", exact: true }).click();
    const card = page.getByRole("article").filter({ has: page.getByRole("heading", { name: target.title, exact: true }) });
    const button = card.getByRole("button", { name: new RegExp(`^查看申请 .*${id.slice(0, 8)}$`) });
    await button.waitFor();
    if (target.kind === "ozon_fbs") {
      assert.equal(await page.getByRole("button", { name: new RegExp(fixture.waiting_id.slice(0, 8)) }).count(), 0);
      await button.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(output, "intel-pending-release-390.png") });
    }
    const [response] = await Promise.all([
      page.waitForResponse(res => {
        const url = new URL(res.url());
        return url.pathname === target.api && url.searchParams.get("focus_id") === id;
      }),
      button.press("Enter"),
    ]);
    assert.equal(response.status(), 200);
    const ledger = await response.json();
    assert.equal(ledger.items.find(item => item.id === id)?.attempts, 1);
    const tab = page.getByRole("tab", { name: target.tab, exact: true });
    assert.equal(await tab.getAttribute("aria-selected"), "true");
    const selected = page.getByRole("button", { name: new RegExp(target.label), pressed: true });
    await selected.waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    verified.push({ operation_kind: target.kind, release_id: id, selected_from_history: true });
  }

  for (const id of [fixture.foreign_id, fixture.targets.ozon_fbs]) {
    const scoped = await page.request.get(`${base}/api/commerce/ozon-prices?focus_id=${id}`);
    assert.equal(scoped.status(), 200);
    assert.ok(!(await scoped.json()).items.some(item => item.id === id));
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  await fs.writeFile(path.join(output, "intel-release-browser.json"), JSON.stringify({
    verified, viewport: 390, active_submissions_excluded: true, other_operation_and_workspace_excluded: true, writes: 0,
  }, null, 2) + "\n");
  console.log("Operational brief opened listing, price and FBS records outside the default ledger page.");
} finally {
  await browser.close();
}
