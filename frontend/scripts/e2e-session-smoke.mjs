import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { PNG } from "pngjs";
import pixelmatch from "pixelmatch";
import { assertBrowserSession, chromePath } from "./e2e-session.mjs";

const baseUrl = process.env.E2E_BASE_URL ?? "http://127.0.0.1:5173";
const token = process.env.E2E_TOKEN;
const outputDir =
  process.env.E2E_OUTPUT_DIR ??
  path.resolve(process.cwd(), "..", ".local", "e2e-current");
const baselineDir =
  process.env.E2E_BASELINE_DIR ??
  path.resolve(process.cwd(), "..", ".local", "e2e-baseline");
const updateBaseline =
  process.env.E2E_UPDATE_BASELINE === "1" ||
  process.argv.includes("--update");
const skipBaseline = process.env.E2E_SKIP_BASELINE === "1";
const expectVirtualization = process.env.E2E_EXPECT_VIRTUALIZATION === "1";

if (!token) {
  throw new Error("E2E_TOKEN is required");
}

await fs.mkdir(outputDir, { recursive: true });
const browser = await chromium.launch({
  executablePath: chromePath,
  headless: true,
  args: ["--no-sandbox"],
});
const context = await browser.newContext({
  viewport: { width: 1680, height: 1050 },
  deviceScaleFactor: 1,
});
await context.addCookies([
  {
    name: "ecom_session",
    value: token,
    url: new URL("/", baseUrl).href,
    httpOnly: true,
    secure: new URL(baseUrl).protocol === "https:",
    sameSite: "Lax",
  },
]);

const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));

try {
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.addStyleTag({
    content:
      "*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }",
  });
  const mainNavigation = page.getByRole("navigation", { name: "主工作台视图" });
  await mainNavigation.getByRole("button", { name: "工作流", exact: true }).waitFor();
  await assertBrowserSession(page, baseUrl);
  await mainNavigation.getByRole("button", { name: "批量任务", exact: true }).click();
  await page.locator("table").getByText("主图", { exact: true }).first().waitFor();
  if (expectVirtualization) {
    const counts = await page.evaluate(() => ({
      total: Number(
        document.querySelector("table")?.getAttribute("aria-rowcount") ?? 0,
      ),
      rendered: document.querySelectorAll(
        'tbody tr[data-matrix-row="true"]',
      ).length,
    }));
    if (counts.total < 40 || counts.rendered >= counts.total) {
      throw new Error(
        `Matrix virtualization failed: total=${counts.total}, rendered=${counts.rendered}`,
      );
    }
    console.log(
      `matrix virtualization: total=${counts.total}, rendered=${counts.rendered}`,
    );
  }
  const canvasNavigation = mainNavigation.getByRole("button", {
    name: "工作流",
  });
  await canvasNavigation.focus();
  await canvasNavigation.press("Enter");
  const sourceNode = page.locator(".react-flow__node-sourceNode").first();
  await sourceNode.waitFor();
  const sourceNodeBody = sourceNode.locator('[role="group"]').first();
  await sourceNodeBody.focus();
  await page.keyboard.press("Enter");
  await page.getByText("货源与竞品素材").waitFor();
  await page.screenshot({
    path: path.join(outputDir, "canvas-current.png"),
    fullPage: true,
  });

  const assetsNavigation = mainNavigation.getByRole("button", {
    name: "调研与数据",
  });
  await assetsNavigation.focus();
  await assetsNavigation.press("Enter");
  await page.getByRole("tab", { name: /^产品目录/ }).waitFor();
  await page.screenshot({
    path: path.join(outputDir, "assets-current.png"),
    fullPage: true,
  });

  const studioNavigation = mainNavigation.getByRole("button", {
    name: "图像精修",
  });
  await studioNavigation.focus();
  await studioNavigation.press("Enter");
  await page
    .getByRole("combobox", { name: "切换当前 Konva 精修任务" })
    .waitFor();
  await page.getByTestId("studio-top-floating-pill").waitFor();
  await page.waitForFunction(() =>
    Array.from(document.querySelectorAll("canvas")).some(
      (canvas) => canvas.width >= 600 && canvas.height >= 600,
    ),
  );
  await page.waitForTimeout(500);
  await page.screenshot({
    path: path.join(outputDir, "studio-current.png"),
    fullPage: true,
  });

  const commerceNavigation = mainNavigation.getByRole("button", {
    name: "智能运营",
  });
  await commerceNavigation.focus();
  await commerceNavigation.press("Enter");
  await page.getByRole("tab", { name: "经营测算", exact: true }).click();
  await page.getByText("贡献毛利测算", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "上架发布", exact: true }).click();
  const overviewResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/commerce/overview" && response.ok()
  );
  await page.getByRole("tab", { name: "经营概览" }).click();
  const overview = await (await overviewResponse).json();
  if (overview.status === "HOLD") {
    await page.getByText("暂不生成经营结论", { exact: true }).waitFor();
    if (overview.missing.some((field) => field.endsWith("_snapshot_source_ref"))) {
      await page.getByRole("status").filter({ hasText: "来源编号" }).waitFor();
    }
  } else if (overview.status === "READY") {
    await page.getByText("净销售额", { exact: true }).waitFor();
  } else {
    throw new Error(`Unexpected operating overview status: ${overview.status}`);
  }
  await page.screenshot({ path: path.join(outputDir, "overview-current.png") });
  await page.getByRole("tab", { name: "经营测算", exact: true }).click();
  await page.getByRole("tab", { name: "补货测算" }).click();
  await page.getByText("库存覆盖与补货测算", { exact: true }).waitFor();
  const listingResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/commerce/listing" && response.ok()
  );
  await page.getByRole("tab", { name: "上架发布", exact: true }).click();
  await page.getByRole("tab", { name: "上架审批" }).click();
  await page.getByText("创建上架申请", { exact: true }).waitFor();
  await page.getByText("最近申请", { exact: true }).waitFor();
  const { publisher_mode: publisherMode } = await (await listingResponse).json();
  const publisherLabels = {
    simulated: /未接入 Ozon API · 仅本地预检|当前为本地模拟/,
    unavailable: /未接入平台网关 · 仅本地草稿|生产提交网关未配置/,
    ozon: /Ozon 直连|已配置 Ozon/,
    external: /上架网关|已配置上架网关/,
  };
  if (!Object.hasOwn(publisherLabels, publisherMode)) {
    throw new Error(`Unexpected listing publisher mode: ${publisherMode}`);
  }
  await page.getByText(publisherLabels[publisherMode]).waitFor();
  await page.getByLabel("上架售价").waitFor();
  await page.screenshot({
    path: path.join(outputDir, "commerce-current.png"),
    fullPage: true,
  });

  const unnamedControls = await page.evaluate(() => {
    const visible = (element) =>
      element instanceof HTMLElement &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility !== "hidden";
    const nameFor = (element) => {
      const labelledBy = element.getAttribute("aria-labelledby");
      const referenced = labelledBy
        ?.split(/\s+/)
        .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
        .join(" ")
        .trim();
      const label =
        element.getAttribute("aria-label") ||
        referenced ||
        element.getAttribute("title") ||
        element.textContent?.trim() ||
        (element instanceof HTMLInputElement ||
        element instanceof HTMLSelectElement ||
        element instanceof HTMLTextAreaElement
          ? element.labels?.[0]?.textContent?.trim()
          : "") ||
        element.getAttribute("placeholder");
      return label || "";
    };
    return Array.from(
      document.querySelectorAll("button, a, input, select, textarea"),
    )
      .filter(visible)
      .filter((element) => !nameFor(element))
      .slice(0, 20)
      .map((element) => ({
        tag: element.tagName,
        type: element.getAttribute("type"),
        className: element.className?.toString().slice(0, 120),
      }));
  });
  if (unnamedControls.length > 0) {
    throw new Error(
      `Visible controls without accessible names: ${JSON.stringify(unnamedControls)}`,
    );
  }

  await page.setViewportSize({ width: 390, height: 844 });
  const matrixNavigation = mainNavigation.getByRole("button", {
    name: "批量任务",
  });
  await matrixNavigation.focus();
  await matrixNavigation.press("Enter");
  await page.getByTestId("matrix-mobile-cards").getByText("主图", { exact: true }).first().waitFor();
  const horizontalOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth >
      document.documentElement.clientWidth + 1,
  );
  if (horizontalOverflow) {
    throw new Error("Mobile page has body-level horizontal overflow");
  }
  await page.screenshot({
    path: path.join(outputDir, "matrix-mobile-current.png"),
    fullPage: true,
  });

  const baselineFiles = [
    "assets-current.png",
    "studio-current.png",
    "matrix-mobile-current.png",
  ];
  if (skipBaseline) {
    // A deliberate stress fixture can change row counts without invalidating
    // the normal visual baseline.
  } else if (updateBaseline) {
    await fs.mkdir(baselineDir, { recursive: true });
    for (const file of baselineFiles) {
      await fs.copyFile(
        path.join(outputDir, file),
        path.join(baselineDir, file),
      );
    }
  } else {
    for (const file of baselineFiles) {
      const current = await fs.readFile(path.join(outputDir, file));
      let baselineBuffer;
      try {
        baselineBuffer = await fs.readFile(path.join(baselineDir, file));
      } catch {
        throw new Error(
          `Missing screenshot baseline ${file}; run E2E_UPDATE_BASELINE=1 once`,
        );
      }
      const currentImage = PNG.sync.read(current);
      const baselineImage = PNG.sync.read(baselineBuffer);
      if (
        currentImage.width !== baselineImage.width ||
        currentImage.height !== baselineImage.height
      ) {
        throw new Error(`Screenshot size changed: ${file}`);
      }
      const diff = new PNG({
        width: currentImage.width,
        height: currentImage.height,
      });
      const changed = pixelmatch(
        currentImage.data,
        baselineImage.data,
        diff.data,
        currentImage.width,
        currentImage.height,
        { threshold: 0.12, includeAA: false },
      );
      const ratio =
        changed / (currentImage.width * currentImage.height);
      if (ratio > 0.005) {
        await fs.writeFile(
          path.join(outputDir, file.replace(".png", ".diff.png")),
          PNG.sync.write(diff),
        );
        throw new Error(
          `Screenshot baseline changed: ${file}, diff=${(ratio * 100).toFixed(2)}%`,
        );
      }
    }
  }

  if (pageErrors.length > 0) {
    throw new Error(`Browser page errors: ${pageErrors.join(" | ")}`);
  }
  console.log(
    `current browser e2e: ok, screenshots=${outputDir}, baseline=${baselineDir}, base=${baseUrl}`,
  );
} finally {
  await browser.close();
}
