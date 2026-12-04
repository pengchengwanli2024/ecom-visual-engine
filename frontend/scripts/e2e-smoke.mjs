import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";

const baseUrl = process.env.E2E_BASE_URL ?? "http://127.0.0.1:55173";
const chromePath =
  process.env.CHROME_PATH ??
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const outputDir =
  process.env.E2E_OUTPUT_DIR ??
  path.resolve(process.cwd(), "..", ".local", "e2e");
const email = process.env.E2E_EMAIL ?? "owner@jaaz.local";
const password = process.env.E2E_PASSWORD ?? "e2e-admin-password";
const png =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2ZQAAAABJRU5ErkJggg==";

await fs.mkdir(outputDir, { recursive: true });

const browser = await chromium.launch({
  executablePath: chromePath,
  headless: true,
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: { width: 1680, height: 1050 },
  deviceScaleFactor: 1,
  ignoreHTTPSErrors: process.env.E2E_LOCAL_TLS === "1" && new URL(baseUrl).hostname === "localhost",
});
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));

try {
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.locator('input[type="email"]').fill(email);
  await page
    .locator('input[placeholder="输入登录密码（至少 6 位）"]')
    .fill(password);
  const loginResponsePromise = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/auth/login") &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: "登录 / 切换成员账号" }).click();
  const loginResponse = await loginResponsePromise;
  if (loginResponse.status() !== 200) {
    throw new Error(
      `Login failed: ${loginResponse.status()} ${await loginResponse.text()}`,
    );
  }
  await page
    .locator('input[placeholder="输入登录密码（至少 6 位）"]')
    .waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "节点画布" }).waitFor();

  const createResponse = await page.evaluate(async (sourceImage) => {
    const persisted = JSON.parse(
      localStorage.getItem("jaaz-studio-workbench-v1") ?? "{}",
    );
    const token = persisted?.state?.authToken ?? persisted?.authToken;
    const response = await fetch("/api/skus/batch", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        items: [
          {
            sku_code: "E2E-BROWSER",
            product_name: "E2E 浏览器验收商品",
            selling_points: ["真实浏览器", "交互验收"],
            source_image_url: sourceImage,
          },
        ],
      }),
    });
    return { status: response.status, body: await response.json() };
  }, png);
  if (createResponse.status !== 201) {
    throw new Error(`SKU creation failed: ${JSON.stringify(createResponse)}`);
  }

  await page.reload({ waitUntil: "networkidle" });
  await page.getByText("E2E 浏览器验收商品").first().waitFor();
  for (const slot of ["主图", "场景 1", "场景 4", "细节 3", "视频 2"]) {
    await page.getByText(slot, { exact: true }).first().waitFor();
  }
  await page.screenshot({
    path: path.join(outputDir, "matrix-desktop.png"),
    fullPage: true,
  });

  await page.getByRole("button", { name: "节点画布" }).click();
  await page.waitForTimeout(1500);
  await page.screenshot({
    path: path.join(outputDir, "canvas-debug.png"),
    fullPage: true,
  });
  await page.getByText("货源图", { exact: true }).waitFor();
  await page.locator(".react-flow__node-sourceNode").click();
  await page.getByText("货源与竞品素材").waitFor();
  await page.screenshot({
    path: path.join(outputDir, "canvas-desktop.png"),
    fullPage: true,
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "批量矩阵" }).click();
  await page.getByText("E2E 浏览器验收商品").first().waitFor();
  await page.screenshot({
    path: path.join(outputDir, "matrix-mobile.png"),
    fullPage: true,
  });

  if (pageErrors.length > 0) {
    throw new Error(`Browser page errors: ${pageErrors.join(" | ")}`);
  }
  console.log(
    `browser e2e: ok, screenshots=${outputDir}, url=${baseUrl}, sku=E2E-BROWSER`,
  );
} finally {
  await browser.close();
}
