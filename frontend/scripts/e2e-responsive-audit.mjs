import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { assertBrowserSession, chromePath } from "./e2e-session.mjs";

const execFileAsync = promisify(execFile);
const repoRoot = path.resolve(process.cwd(), "..");
const outputDir =
  process.env.E2E_OUTPUT_DIR ?? path.join(repoRoot, ".local", "e2e-audit");

const VIEWPORTS = [
  { name: "1440x900", width: 1440, height: 900 },
  { name: "1280x800", width: 1280, height: 800 },
  { name: "390x844", width: 390, height: 844 },
];

const THEMES = ["light", "dark"];

const ALL_VIEWS = [
  { id: "home", navLabel: "首页" },
  { id: "smart-ops", navLabel: "智能运营" },
  { id: "batch", navLabel: "批量任务" },
  { id: "brands", navLabel: "品牌套件" },
  { id: "workflow", navLabel: "工作流" },
  { id: "studio", navLabel: "图像精修" },
  { id: "video", navLabel: "视频导演" },
  { id: "marketplace", navLabel: "应用市场" },
  { id: "research", navLabel: "调研与数据" },
  { id: "settings", navLabel: null },
];

const SETTINGS_TABS = [
  "members",
  "nodes",
  "skills",
  "memory",
  "engine",
  "workflows",
  "oauth",
  "connectors",
];

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      server.close(() => resolve(addr.port));
    });
  });
}

async function waitForHttp(url, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await delay(300);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function startIsolatedServers() {
  const nativeDir = path.join(repoRoot, ".local", "native");
  const pgPassPath = path.join(nativeDir, "postgres.password");
  const redisPassPath = path.join(nativeDir, "redis.password");
  const pgPassword = (await fs.readFile(pgPassPath, "utf8")).trim();
  const redisPassword = (await fs.readFile(redisPassPath, "utf8")).trim();

  const pgBin = "/opt/homebrew/opt/postgresql@18/bin";
  const dbName = `ecom_audit_${randomUUID().slice(0, 8)}`;
  const pgPort = 55433;
  const redisPort = 56380;
  const apiPort = await getFreePort();
  const vitePort = await getFreePort();

  const pgEnv = { ...process.env, PGPASSWORD: pgPassword };
  await execFileAsync(
    path.join(pgBin, "createdb"),
    ["-h", "127.0.0.1", "-p", String(pgPort), "-U", "ecomflow", dbName],
    { env: pgEnv }
  );

  const backendDir = path.join(repoRoot, "backend");
  const databaseUrl = `postgresql+asyncpg://ecomflow:${pgPassword}@127.0.0.1:${pgPort}/${dbName}`;
  const redisUrl = `redis://:${redisPassword}@127.0.0.1:${redisPort}/0`;
  const backendEnv = {
    ...process.env,
    APP_ENV: "development",
    DATABASE_URL: databaseUrl,
    REDIS_URL: redisUrl,
    VLM_PROVIDER: "offline",
    LOCAL_VLM_QA_ENABLED: "false",
    COMFYUI_MODE: "offline",
    COMFYUI_VIDEO_MODE: "offline",
    S3_ENDPOINT_URL: "",
    S3_PUBLIC_BASE_URL: "",
    CORS_ORIGINS: `http://127.0.0.1:${vitePort},http://localhost:${vitePort}`,
  };

  await execFileAsync(path.join(backendDir, ".venv/bin/alembic"), ["upgrade", "head"], {
    cwd: backendDir,
    env: backendEnv,
  });
  await execFileAsync(
    path.join(backendDir, ".venv/bin/python"),
    ["-m", "scripts.seed_defaults", "--if-empty"],
    { cwd: backendDir, env: backendEnv }
  );

  const apiLogs = [];
  const apiProc = spawn(
    path.join(backendDir, ".venv/bin/uvicorn"),
    ["app.main:app", "--host", "127.0.0.1", "--port", String(apiPort), "--no-proxy-headers"],
    { cwd: backendDir, env: backendEnv, stdio: ["ignore", "pipe", "pipe"] }
  );
  apiProc.stdout.on("data", (d) => apiLogs.push(d.toString()));
  apiProc.stderr.on("data", (d) => apiLogs.push(d.toString()));

  const viteLogs = [];
  const viteProc = spawn(
    process.execPath,
    [
      path.join(process.cwd(), "node_modules/vite/bin/vite.js"),
      "--host",
      "127.0.0.1",
      "--port",
      String(vitePort),
      "--strictPort",
    ],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        VITE_API_TARGET: `http://127.0.0.1:${apiPort}`,
        VITE_PORT: String(vitePort),
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  viteProc.stdout.on("data", (d) => viteLogs.push(d.toString()));
  viteProc.stderr.on("data", (d) => viteLogs.push(d.toString()));

  try {
    await waitForHttp(`http://127.0.0.1:${apiPort}/api/ready`, 45_000);
    await waitForHttp(`http://127.0.0.1:${vitePort}/`, 45_000);
  } catch (err) {
    console.error("API logs:\n", apiLogs.join(""));
    console.error("Vite logs:\n", viteLogs.join(""));
    throw err;
  }

  return {
    baseUrl: `http://127.0.0.1:${vitePort}`,
    needClaimAdmin: true,
    cleanup: async () => {
      for (const proc of [viteProc, apiProc]) {
        if (proc && !proc.killed) {
          proc.kill("SIGTERM");
        }
      }
      await delay(500);
      for (const proc of [viteProc, apiProc]) {
        if (proc && proc.exitCode === null) {
          proc.kill("SIGKILL");
        }
      }
      await execFileAsync(
        path.join(pgBin, "dropdb"),
        ["--if-exists", "--force", "-h", "127.0.0.1", "-p", String(pgPort), "-U", "ecomflow", dbName],
        { env: pgEnv }
      ).catch(() => {});
    },
  };
}

async function assertLayoutAndTokens(page, label) {
  const result = await page.evaluate(() => {
    const docWidth = document.documentElement.scrollWidth;
    const winWidth = window.innerWidth;
    const bannedRgb = new Set([
      "rgb(245, 158, 11)", // #F59E0B
      "rgb(217, 119, 6)",  // #D97706
      "rgb(249, 115, 22)", // #F97316
    ]);
    const bannedHits = [];
    const controls = document.querySelectorAll(
      'button, a, [role="tab"], [role="switch"], input:not([type="color"]), select, [class*="Badge"]'
    );
    for (const el of controls) {
      if (!(el instanceof HTMLElement)) continue;
      if (el.closest('[data-testid="intel-severity-medium"]')) continue;
      if (el.getAttribute("data-testid") === "intel-severity-medium") continue;
      const rects = el.getClientRects();
      if (rects.length === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      for (const prop of ["backgroundColor", "color", "borderColor", "outlineColor"]) {
        const val = style[prop];
        if (bannedRgb.has(val)) {
          bannedHits.push({
            tag: el.tagName,
            text: (el.textContent || "").trim().slice(0, 40),
            prop,
            val,
          });
        }
      }
    }
    return { docWidth, winWidth, bannedHits };
  });

  assert.ok(
    result.docWidth <= result.winWidth,
    `Horizontal overflow at ${label}: scrollWidth=${result.docWidth} > innerWidth=${result.winWidth}`
  );
  assert.deepEqual(
    result.bannedHits,
    [],
    `Banned warm accent found at ${label}: ${JSON.stringify(result.bannedHits)}`
  );
}

async function setTheme(page, targetTheme) {
  const current = await page.evaluate(() => document.documentElement.dataset.theme || "light");
  if (current === targetTheme) return;
  const toggleLabel =
    current === "light" ? "切换到深色模式" : "切换到浅色模式";
  await page.getByRole("button", { name: toggleLabel, exact: true }).click();
  await page.waitForFunction(
    (expected) => document.documentElement.dataset.theme === expected,
    targetTheme
  );
}

async function openCommandPalette(page) {
  const triggerBtn = page.getByRole("button", { name: "打开快捷命令面板", exact: true });
  const palette = page.getByRole("dialog", { name: "全局快捷命令面板" });
  if (await triggerBtn.isVisible()) {
    await triggerBtn.click();
    await palette.waitFor();
    return palette;
  }
  await page.keyboard.press(process.platform === "darwin" ? "Meta+k" : "Control+k");
  try {
    await palette.waitFor({ timeout: 2000 });
  } catch {
    await page.keyboard.press(process.platform === "darwin" ? "Control+k" : "Meta+k");
    await palette.waitFor();
  }
  return palette;
}

async function openView(page, view) {
  if (view.id === "settings") {
    await page.getByRole("button", { name: "系统设置", exact: true }).click();
  } else {
    await page
      .getByRole("navigation", { name: "主工作台视图" })
      .getByRole("button", { name: view.navLabel, exact: true })
      .click();
  }
  await delay(150);
}

await fs.mkdir(outputDir, { recursive: true });

let serverHandle = null;
let baseUrl = process.env.E2E_BASE_URL ?? "";
let email = process.env.E2E_EMAIL ?? "audit-admin@ecomflow.local";
let password = process.env.E2E_PASSWORD ?? `AuditPass-${randomUUID().slice(0, 12)}`;

if (!baseUrl) {
  serverHandle = await startIsolatedServers();
  baseUrl = serverHandle.baseUrl;
}

const browser = await chromium.launch({
  executablePath: chromePath,
  headless: true,
  args: ["--no-sandbox"],
});

const pageErrors = [];
const consoleErrors = [];
const serverErrors = [];

try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();

  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  const httpFailures = [];
  page.on("response", (res) => {
    if (res.status() >= 400) {
      httpFailures.push(`${res.request().method()} ${new URL(res.url()).pathname} -> ${res.status()}`);
    }
    if (res.status() >= 500) {
      serverErrors.push(`${res.request().method()} ${new URL(res.url()).pathname} -> ${res.status()}`);
    }
  });

  // Authenticate (claim admin on fresh isolated DB before initial page load)
  if (serverHandle?.needClaimAdmin) {
    const claimResp = await page.request.post(new URL("/api/auth/claim-admin", baseUrl).href, {
      data: { email, password, name: "审计管理员" },
    });
    assert.ok(claimResp.ok(), `claim-admin failed: ${claimResp.status()}`);
  }

  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });

  const meCheck = await page.request.get(new URL("/api/auth/me", baseUrl).href);
  const meData = await meCheck.json();
  if (!meData.user) {
    await page.locator("#login-email").fill(email);
    await page.locator("#login-password").fill(password);
    await page.getByRole("button", { name: "登录 / 切换成员账号" }).click();
    await page.locator("#login-password").waitFor({ state: "hidden" });
  }
  await assertBrowserSession(page, baseUrl);

  // Seed 1 SKU via NewSkuModal UI (also tests NewSkuModal creation)
  await page.getByRole("banner").getByRole("button", { name: /新建 SKU/ }).click();
  const skuDialog = page.getByRole("dialog", { name: "批量创建 SKU 视觉生产批次" });
  await skuDialog.waitFor();
  await skuDialog.getByRole("button", { name: "使用示例磨豆机图" }).click();
  const skuCode = `AUDIT-${randomUUID().slice(0, 6)}`;
  await skuDialog.getByLabel("SKU 编号前缀", { exact: true }).fill(skuCode);
  await skuDialog.getByRole("checkbox", { name: "创建后生成分镜并将图片加入渲染队列" }).uncheck();
  const createRespPromise = page.waitForResponse(
    (res) => new URL(res.url()).pathname === "/api/skus/batch" && res.request().method() === "POST"
  );
  await skuDialog.getByRole("button", { name: "确认创建批次", exact: true }).click();
  const createResp = await createRespPromise;
  assert.equal(createResp.status(), 201);
  const createdJson = await createResp.json();
  const skuId = createdJson.created[0].sku.id;
  await skuDialog.waitFor({ state: "hidden" });

  // Upload 1 external artifact so MediaReviewDialog can open & inspect real media
  const photo = await fs.readFile(
    new URL("../src/assets/images/sku_grinder_source_1795855429829.jpg", import.meta.url)
  );
  const uploadRes = await page.request.post(
    new URL(`/api/skus/${skuId}/artifacts/external`, baseUrl).href,
    {
      multipart: {
        provider: "imagegen",
        file: { name: "audit-ext.jpg", mimeType: "image/jpeg", buffer: photo },
      },
    }
  );
  assert.equal(uploadRes.status(), 200);
  await page.reload({ waitUntil: "domcontentloaded" });

  const auditReport = [];

  for (const theme of THEMES) {
    await setTheme(page, theme);

    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await delay(100);

      // 1. Audit all 10 views
      for (const view of ALL_VIEWS) {
        await openView(page, view);
        await assertLayoutAndTokens(page, `${theme}/${vp.name}/${view.id}`);

        if (view.id === "smart-ops") {
          for (const subTabTestId of [
            "smartops-tab-autonomous",
            "smartops-tab-global-suite",
            "smartops-tab-ops",
            "smartops-tab-economics",
            "smartops-tab-release",
            "smartops-tab-growth-skills",
          ]) {
            await page.getByTestId(subTabTestId).click();
            await delay(100);
            await assertLayoutAndTokens(page, `${theme}/${vp.name}/smart-ops/${subTabTestId}`);
          }
        }

        if (view.id === "batch") {
          if (vp.width < 768) {
            await page.getByTestId("matrix-mobile-cards").waitFor();
          } else {
            const zipBtn = page.getByRole("button", { name: "ZIP 交付与清单导出", exact: true });
            await zipBtn.click();
            await page.getByRole("dialog", { name: "交付导出选项" }).waitFor();
            await assertLayoutAndTokens(page, `${theme}/${vp.name}/batch/zip-menu`);
            await page.getByRole("button", { name: "关闭导出选项", exact: true }).click();
          }
        }

        if (view.id === "marketplace") {
          await page.getByTestId("marketplace-kind-skill").click();
          await assertLayoutAndTokens(page, `${theme}/${vp.name}/marketplace/filtered`);
          await page.getByTestId("marketplace-kind-all").click();
        }

        if (view.id === "research") {
          for (const tabTestId of [
            "research-tab-folders",
            "research-tab-research",
            "research-tab-library",
            "research-tab-extractor",
          ]) {
            await page.getByTestId(tabTestId).click();
            await delay(100);
            if (tabTestId === "research-tab-library") {
              await page.getByRole("tab", { name: "抠图", exact: true }).click();
            }
            await assertLayoutAndTokens(page, `${theme}/${vp.name}/research/${tabTestId}`);
          }
        }

        if (view.id === "settings") {
          for (const sTab of SETTINGS_TABS) {
            if (vp.width < 1024) {
              await page.getByTestId(`settings-tab-${sTab}`).click();
            } else {
              const sidebarLabels = {
                members: "成员与权限",
                nodes: "节点模块",
                skills: "技能插件",
                memory: "记忆进化",
                engine: "引擎模型",
                workflows: "ComfyUI",
                oauth: "OAuth",
                connectors: "连接器",
              };
              await page
                .getByRole("navigation", { name: "系统设置分类" })
                .getByRole("button", { name: new RegExp(sidebarLabels[sTab]) })
                .click();
            }
            await delay(100);
            await assertLayoutAndTokens(page, `${theme}/${vp.name}/settings/${sTab}`);
          }
        }
      }

      // 2. Audit all 7 global overlays at desktop (1440) and mobile (390)
      if (vp.width === 1440 || vp.width === 390) {
        // 2a. GlobalCopilotDrawer
        await page.getByRole("button", { name: "打开 AI 助手", exact: true }).click();
        const copilot = page.getByRole("complementary", { name: "EcomFlow AI 副驾驶" });
        await copilot.waitFor();
        await copilot.getByText("28 项融合技能").waitFor();
        await assertLayoutAndTokens(page, `${theme}/${vp.name}/overlay/copilot`);
        await page.getByRole("button", { name: "关闭 AI 副驾驶", exact: true }).click();
        await copilot.waitFor({ state: "hidden" });

        // 2b. NewSkuModal
        await page.getByRole("banner").getByRole("button", { name: /新建 SKU/ }).click();
        const newSku = page.getByRole("dialog", { name: "批量创建 SKU 视觉生产批次" });
        await newSku.waitFor();
        await assertLayoutAndTokens(page, `${theme}/${vp.name}/overlay/new-sku`);
        await page.getByRole("button", { name: "关闭弹窗", exact: true }).click();
        await newSku.waitFor({ state: "hidden" });

        // 2c. CommandPaletteModal (via button or Meta+K / Ctrl+K)
        const palette = await openCommandPalette(page);
        await assertLayoutAndTokens(page, `${theme}/${vp.name}/overlay/command-palette`);
        await page.getByRole("button", { name: "关闭命令面板", exact: true }).click();
        await palette.waitFor({ state: "hidden" });

        // 2d. CollaborationDrawer (via TopBar on desktop, CommandPalette on mobile)
        if (vp.width >= 1280) {
          await page.getByRole("button", { name: "团队协作", exact: true }).click();
        } else {
          const p2 = await openCommandPalette(page);
          await p2.locator("input").fill("团队协作与批注");
          await p2.locator("button", { hasText: "团队协作与批注" }).first().click();
        }
        const collab = page.getByRole("complementary", { name: "团队协作" });
        await collab.waitFor();
        await assertLayoutAndTokens(page, `${theme}/${vp.name}/overlay/collab`);
        await page.getByRole("button", { name: "关闭协作面板", exact: true }).click();
        await collab.waitFor({ state: "hidden" });

        // 2e. AuthAccountModal
        await page.getByRole("button", { name: "账号与权限", exact: true }).click();
        const authModal = page.getByRole("dialog", { name: "账号与会话" });
        await authModal.waitFor();
        await assertLayoutAndTokens(page, `${theme}/${vp.name}/overlay/auth`);
        await authModal.getByRole("button", { name: "关闭", exact: true }).click();
        await authModal.waitFor({ state: "hidden" });

        // 2f. ListingReleaseModal (via TopBar on desktop, CommandPalette on mobile)
        if (vp.width >= 1280) {
          await page.getByRole("button", { name: "上架发布", exact: true }).click();
        } else {
          const p3 = await openCommandPalette(page);
          await p3.locator("input").fill("上架发布");
          await p3.locator("button", { hasText: "上架发布" }).first().click();
        }
        const listingModal = page.getByRole("dialog", { name: "上架发布" });
        await listingModal.waitFor();
        await listingModal.getByTestId("listing-platform-amazon").click();
        await assertLayoutAndTokens(page, `${theme}/${vp.name}/overlay/listing-release`);
        await listingModal.getByRole("button", { name: "关闭", exact: true }).click();
        await listingModal.waitFor({ state: "hidden" });

        // 2g. MediaReviewDialog (from Research -> ProductFoldersPanel)
        await openView(page, { id: "research", navLabel: "调研与数据" });
        await page.getByTestId("research-tab-folders").click();
        const reviewBtn = page.getByRole("button", { name: "审校", exact: true }).first();
        await reviewBtn.waitFor();
        await reviewBtn.click();
        const reviewDialog = page.getByRole("dialog", { name: "商品素材审校" });
        await reviewDialog.waitFor();
        await reviewDialog.getByRole("group", { name: "视觉一致性核对项" }).waitFor();
        await assertLayoutAndTokens(page, `${theme}/${vp.name}/overlay/media-review`);
        await reviewDialog.getByRole("button", { name: "关闭素材审校", exact: true }).click();
        await reviewDialog.waitFor({ state: "hidden" });
      }

      auditReport.push({ theme, viewport: vp.name, views: ALL_VIEWS.length, status: "PASS" });
    }
  }

  assert.deepEqual(pageErrors, [], `Uncaught pageerrors: ${pageErrors.join(" | ")}`);
  assert.deepEqual(
    consoleErrors,
    [],
    `Console errors: ${consoleErrors.join(" | ")} (http>=400: ${httpFailures.join(" | ")})`
  );
  assert.deepEqual(serverErrors, [], `HTTP 5xx responses: ${serverErrors.join(" | ")}`);

  await fs.writeFile(
    path.join(outputDir, "responsive-audit.json"),
    JSON.stringify({ ok: true, themes: THEMES, viewports: VIEWPORTS.map((v) => v.name), auditReport }, null, 2) + "\n"
  );
  console.log(
    `responsive audit: ok, themes=${THEMES.join(",")}, viewports=${VIEWPORTS.map((v) => v.name).join(",")}, views=10, overlays=7, report=${path.join(outputDir, "responsive-audit.json")}`
  );
} finally {
  await browser.close();
  if (serverHandle) {
    await serverHandle.cleanup();
  }
}
