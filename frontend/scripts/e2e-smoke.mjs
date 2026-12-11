import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createHash, randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { assertBrowserSession, chromePath } from "./e2e-session.mjs";
import { verifyExternalMedia } from "./e2e-external-media.mjs";
import { captureMarketplaceDelivery } from "./marketplace-delivery-timing.mjs";

const baseUrl = process.env.E2E_BASE_URL ?? "http://127.0.0.1:55173";
const outputDir =
  process.env.E2E_OUTPUT_DIR ??
  path.resolve(process.cwd(), "..", ".local", "e2e");
const email = process.env.E2E_EMAIL ?? "owner@jaaz.local";
const password = process.env.E2E_PASSWORD ?? "e2e-admin-password";
const workflowAcceptance = process.env.E2E_WORKFLOW_ACCEPTANCE === "1";
const skuCode = `E2E-${randomUUID().slice(0, 8)}`;
const productName = `便携手摇咖啡磨豆机 ${skuCode}`;
const photo = await fs.readFile(new URL("../src/assets/images/sku_grinder_source_1795855429829.jpg", import.meta.url));
const sourceImage = `data:image/jpeg;base64,${photo.toString("base64")}`;
const sourceSha = createHash("sha256").update(photo).digest("hex");
const sellingPoints = ["便携机身", "可调研磨"];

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
let page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(error.message));

function eventResponse(page, route, method) {
  return page.waitForResponse((response) =>
    new URL(response.url()).pathname === route && response.request().method() === method,
  );
}

async function assertStatus(response, expected, label) {
  if (response.status() !== expected) {
    throw new Error(`${label} returned HTTP ${response.status()} (expected ${expected})`);
  }
  return response.json();
}

async function waitFor(fetch, complete, description) {
  const deadline = Date.now() + 60_000;
  do {
    const result = await fetch();
    if (complete(result)) return result;
    await delay(400);
  } while (Date.now() < deadline);
  throw new Error(`Timed out waiting for ${description}`);
}

async function openSkuForm() {
  await page.getByRole("banner").getByRole("button", { name: /新建 SKU/ }).click();
  return page.getByRole("dialog", { name: "批量创建 SKU 视觉生产批次" });
}

async function confirmSku(form) {
  const created = eventResponse(page, "/api/skus/batch", "POST");
  await form.getByRole("button", { name: "确认创建批次", exact: true }).click();
  const response = await created;
  const { items } = response.request().postDataJSON();
  assert.equal(items.length, 1);
  const data = await assertStatus(response, 201, "SKU creation from form");
  assert.equal(data.created.length, 1);
  await form.waitFor({ state: "hidden" });
  return { sku: data.created[0].sku, submitted: items[0] };
}

async function checkStoredSource(sku) {
  assert.equal(sku.source_images.length, 1);
  assert.match(sku.source_images[0], /^\/(?:api\/media\/raw|media)\//);
  const source = await page.request.get(new URL(sku.source_images[0], baseUrl).href);
  assert.equal(source.status(), 200);
  assert.equal(createHash("sha256").update(await source.body()).digest("hex"), sourceSha);
}

async function createSkuFromUi() {
  await page.setViewportSize({ width: 390, height: 844 });
  const form = await openSkuForm();
  const submit = form.getByRole("button", { name: "确认创建批次", exact: true });
  const writes = [];
  const capture = (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/skus/batch") {
      writes.push(request);
    }
  };
  page.on("request", capture);
  await submit.click();
  const alert = form.getByRole("alert").getByText("请上传货源图，或选择示例磨豆机图。", { exact: true });
  await alert.waitFor();
  assert.equal(writes.length, 0);
  page.off("request", capture);
  const input = form.getByLabel("选择图片文件", { exact: true });
  assert.ok(await input.evaluate((field) => field === document.activeElement));
  assert.ok(await alert.evaluate((message) => {
    const bounds = message.getBoundingClientRect();
    const formBounds = message.closest("form").getBoundingClientRect();
    return bounds.top >= formBounds.top && bounds.bottom <= formBounds.bottom;
  }), "missing-source error is clipped by the scrollable form");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.screenshot({ path: path.join(outputDir, "sku-source-required-mobile.png") });

  const state = await assertStatus(await page.request.get(new URL("/api/state", baseUrl).href), 200, "seeded brands");
  const brand = state.brands[0]?.id;
  assert.ok(brand, "workflow acceptance requires seeded brand templates");
  await form.getByRole("button", { name: /^TikTok 商品视频/ }).click();
  await input.setInputFiles({ name: "acceptance-source.jpg", mimeType: "image/jpeg", buffer: photo });
  await form.getByText("acceptance-source.jpg", { exact: true }).waitFor();
  await form.getByLabel("SKU 编号前缀", { exact: true }).fill(skuCode);
  await form.getByLabel("绑定品牌基因包", { exact: true }).selectOption(brand);
  await form.getByLabel("商品名称", { exact: true }).fill(productName);
  await form.getByLabel(/^核心卖点（逗号分隔）/).fill(sellingPoints.join("，"));
  await form.getByRole("checkbox", { name: "创建后生成分镜并将图片加入渲染队列" }).uncheck();
  const { sku, submitted } = await confirmSku(form);
  assert.ok(submitted.source_image_url === sourceImage, "form used unexpected source bytes");
  assert.equal(sku.sku_code, skuCode);
  assert.equal(sku.product_name, productName);
  assert.equal(sku.brand_id, brand);
  assert.equal(sku.target_lang, "en");
  assert.equal(sku.production_mode, "image_and_video");
  assert.deepEqual(sku.selling_points, sellingPoints);
  await checkStoredSource(sku);
  await page.setViewportSize({ width: 1680, height: 1050 });
  return sku;
}

async function planSkuFromCanvas(sku) {
  await page.getByRole("navigation", { name: "主工作台视图" }).getByRole("button", { name: "工作流", exact: true }).click();
  await page.locator(".react-flow__node-plannerNode").click();
  const response = eventResponse(page, `/api/skus/${sku.id}/plan`, "POST");
  await page.getByRole("button", { name: "仅规划 10 格", exact: true }).click();
  const receipt = await response;
  assert.equal(receipt.request().postDataJSON().autoEnqueueImages, false);
  const planned = await assertStatus(receipt, 200, "canvas storyboard planning");
  assert.equal(planned.task_count, 10);
  const state = await assertStatus(await page.request.get(new URL(`/api/state?ids=${sku.id}`, baseUrl).href), 200, "persisted storyboard");
  await checkStoredSource(state.skus.find((row) => row.id === sku.id));
  const tasks = state.tasks.filter((task) => task.sku_id === sku.id).sort((left, right) => left.slot_index - right.slot_index);
  assert.deepEqual(tasks.map((task) => task.task_type), [
    "main", "scene", "scene", "scene", "scene", "detail", "detail", "detail", "video", "video",
  ]);
  assert.ok(tasks.every((task) => task.queue_generation === 0 && !task.output_url));
  assert.ok(tasks.filter((task) => task.task_type === "video").every((task) => task.status === "PAUSED_FOR_APPROVAL"));
  const clipSlot = tasks.find((task) => task.slot_index === 8);
  await assertStatus(await page.request.patch(new URL(`/api/tasks/${clipSlot.id}`, baseUrl).href, {
    data: { aspect_ratio: "9:16", video_duration: "8s" },
  }), 200, "the published video format");
  await page.getByRole("navigation", { name: "主工作台视图" }).getByRole("button", { name: "批量任务", exact: true }).click();
}

async function verifyExplicitExample() {
  const form = await openSkuForm();
  await form.getByRole("button", { name: "使用示例磨豆机图", pressed: false }).click();
  await form.getByRole("button", { name: "使用示例磨豆机图", pressed: true }).waitFor();
  await form.getByLabel("SKU 编号前缀", { exact: true }).fill(`${skuCode}-EXAMPLE`);
  await form.getByRole("checkbox", { name: "创建后生成分镜并将图片加入渲染队列" }).uncheck();
  const { sku, submitted } = await confirmSku(form);
  assert.equal(sku.product_name, "示例磨豆机");
  assert.deepEqual(submitted.selling_points, []);
  assert.deepEqual(submitted.variants, []);
  assert.ok(submitted.source_image_url === sourceImage, "example was not materialized from the selected file");
  await checkStoredSource(sku);
}

async function verifyWorkflow(sku) {
  const published = eventResponse(page, `/api/skus/${sku.id}/workflow/publish`, "POST");
  await page.getByRole("button", { name: "发布", exact: true }).click();
  const publishedWorkflow = await assertStatus(await published, 200, "workflow publication");
  assert.equal(publishedWorkflow.workflow_version, 1);
  await page.getByRole("button", { name: "关闭发布校验", exact: true }).click();

  const clientNodeWrites = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/workflow\/runs\/[^/]+\/nodes\//.test(request.url())) {
      clientNodeWrites.push(request.url());
    }
  });
  const runReceipt = eventResponse(page, `/api/skus/${sku.id}/workflow/runs`, "POST");
  await page.getByRole("button", { name: "运行发布版", exact: true }).click();
  const run = await assertStatus(await runReceipt, 201, "published workflow submission");
  assert.equal(run.execution_runner, "worker");
  assert.equal(run.execution_source, "published");
  assert.equal(run.workflow_version, 1);
  assert.equal(run.root_run_id, run.id);
  assert.match(run.input_sha256, /^[a-f0-9]{64}$/);
  await page.close();
  assert.deepEqual(clientNodeWrites, []);

  const completed = await waitFor(async () => {
    const current = await assertStatus(await context.request.get(new URL(`/api/workflow/runs/${run.id}`, baseUrl).href), 200, "workflow run");
    assert.notEqual(current.status, "FAILED", "Worker failed to run the published workflow");
    return current;
  }, (current) => current.status === "COMPLETED", "the published run to complete");
  assert.equal(completed.error_count, 0);
  assert.equal(completed.input_sha256, run.input_sha256);

  const tasks = await waitFor(async () => {
    const url = new URL(`/api/state?ids=${encodeURIComponent(sku.id)}`, baseUrl);
    const state = await assertStatus(await context.request.get(url.href), 200, "SKU render status");
    return state.tasks.filter((task) => task.sku_id === sku.id);
  }, (items) => items.length === 10 && items.filter((item) => item.task_type !== "video").every(
    (item) => item.status === "COMPLETED" || item.status === "FAILED",
  ), "image rendering to settle");
  const images = tasks.filter((task) => task.task_type !== "video");
  const videos = tasks.filter((task) => task.task_type === "video");
  assert.equal(images.length, 8);
  assert.equal(videos.length, 2);
  for (const task of images) {
    assert.equal(task.status, "COMPLETED");
    assert.equal(task.queue_generation, 1);
    assert.equal(task.image_check?.status, "PREVIEW");
    assert.equal(task.qa_score ?? null, null);
  }
  for (const task of videos) {
    assert.equal(task.status, "PAUSED_FOR_APPROVAL");
    assert.equal(task.queue_generation, 0);
    assert.equal(task.video_plan.run_id, run.id);
    assert.equal(task.video_plan.root_run_id, run.id);
    assert.equal(task.video_plan.input_sha256, run.input_sha256);
    assert.equal(task.video_plan.workflow_version, 1);
  }

  const response = await context.request.get(new URL(`/api/skus/${sku.id}/export?purpose=review`, baseUrl).href);
  assert.equal(response.status(), 200);
  assert.match(response.headers()["content-type"], /^application\/zip(?:$|;)/);
  await fs.writeFile(path.join(outputDir, "review.zip"), await response.body());
  const blocked = await context.request.get(new URL(`/api/skus/${sku.id}/export?purpose=delivery`, baseUrl).href);
  assert.equal(blocked.status(), 409, "offline previews are ineligible for formal delivery");
  page = await context.newPage();
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await assertBrowserSession(page, baseUrl);
  return {
    sku: sku.sku_code, workflow_version: run.workflow_version, execution_runner: run.execution_runner,
    input_sha256: run.input_sha256, run_status: completed.status, image_previews: images.length,
    paused_video_tasks: videos.length, formal_delivery_http: blocked.status(),
  };
}

try {
  await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill(password);
  const loginResponsePromise = eventResponse(page, "/api/auth/login", "POST");
  await page.getByRole("button", { name: "登录 / 切换成员账号" }).click();
  const loginResponse = await loginResponsePromise;
  if (loginResponse.status() !== 200) {
    throw new Error(
      `Login failed: ${loginResponse.status()} ${await loginResponse.text()}`,
    );
  }
  await page.locator("#login-password").waitFor({ state: "hidden" });
  await page.getByRole("navigation", { name: "主工作台视图" }).getByRole("button", { name: "工作流", exact: true }).waitFor();
  await assertBrowserSession(page, baseUrl);

  let sku;
  let deliveryTiming;
  if (workflowAcceptance) {
    if (process.env.E2E_MEDIA_FIXTURES) {
      const directory = await fs.mkdtemp(path.join(outputDir, "timed-delivery-"));
      deliveryTiming = {
        directory,
        ...await captureMarketplaceDelivery(context, baseUrl, directory, "rehearsal"),
      };
    }
    sku = await createSkuFromUi();
    await planSkuFromCanvas(sku);
  } else {
    const createResponse = await page.request.post(new URL("/api/skus/batch", baseUrl).href, {
      data: { items: [{
        sku_code: skuCode, product_name: productName, selling_points: sellingPoints, source_image_url: sourceImage,
      }] },
    });
    const { created } = await assertStatus(createResponse, 201, "SKU creation");
    sku = created[0].sku;
  }

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("navigation", { name: "主工作台视图" }).getByRole("button", { name: "批量任务", exact: true }).click();
  const matrixTable = page.locator("table");
  await matrixTable.getByText(productName, { exact: true }).first().waitFor();
  await assertBrowserSession(page, baseUrl);
  for (const slot of ["主图", "场景 1", "场景 4", "细节 3", "视频 2"]) {
    await matrixTable.getByText(slot, { exact: true }).first().waitFor();
  }
  await page.screenshot({
    path: path.join(outputDir, "matrix-desktop.png"),
    fullPage: true,
  });

  await page.getByRole("navigation", { name: "主工作台视图" }).getByRole("button", { name: "工作流", exact: true }).click();
  await page.getByText("货源图", { exact: true }).waitFor();
  await page.locator(".react-flow__node-sourceNode").click();
  await page.getByText("货源与竞品素材").waitFor();
  await page.screenshot({
    path: path.join(outputDir, "canvas-desktop.png"),
    fullPage: true,
  });
  const workflowResult = workflowAcceptance ? await verifyWorkflow(sku) : null;

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("navigation", { name: "主工作台视图" }).getByRole("button", { name: "批量任务", exact: true }).click();
  await page.getByTestId("matrix-mobile-cards").getByText(productName, { exact: true }).first().waitFor();
  if (workflowResult) {
    const stats = page.getByRole("group", { name: "图片质检统计" });
    await stats.getByText("本地预览 8", { exact: true }).waitFor();
    await stats.getByText("0", { exact: true }).waitFor();
    await page.getByRole("group", { name: "矩阵状态筛选" }).getByRole("button", { name: "已达标", exact: true }).press("Space");
    await page.getByRole("group", { name: "矩阵状态筛选" }).getByRole("button", { name: "已达标", exact: true, pressed: true }).waitFor();
    await page.getByText("暂无匹配批次", { exact: true }).waitFor();
    await page.getByRole("group", { name: "矩阵状态筛选" }).getByRole("button", { name: "全部", exact: true }).click();
    await page.getByTestId("matrix-mobile-cards").getByText(productName, { exact: true }).first().waitFor();
    workflowResult.matrix_vision_passed = 0;
    workflowResult.matrix_previews_excluded_from_passed_filter = true;
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.screenshot({
    path: path.join(outputDir, "matrix-mobile.png"),
    fullPage: true,
  });

  if (workflowResult && process.env.E2E_MEDIA_FIXTURES) {
    const fixtureDir = process.env.E2E_MEDIA_FIXTURES;
    await verifyExternalMedia({ browser, page, baseUrl, sku, outputDir, deliveryTiming, fixtures: {
      image: path.join(fixtureDir, "acceptance-image.png"),
      squareImage: path.join(fixtureDir, "acceptance-square.png"),
      video: path.join(fixtureDir, "acceptance-video.webm"),
    } });
  }
  if (workflowResult) {
    await verifyExplicitExample();
    workflowResult.sku_created_through_form = true;
    workflowResult.source_photo_sha256 = sourceSha;
    workflowResult.storyboard_planned_without_dispatch = 10;
    workflowResult.example_requires_selection = true;
  }

  if (pageErrors.length > 0) {
    throw new Error(`Browser page errors: ${pageErrors.join(" | ")}`);
  }
  if (workflowResult) {
    await fs.writeFile(path.join(outputDir, "workflow.json"), JSON.stringify(workflowResult, null, 2) + "\n");
  }
  console.log(
    `browser e2e: ok, screenshots=${outputDir}, url=${baseUrl}, sku=${skuCode}`,
  );
} catch (error) {
  if (!page.isClosed()) {
    await page.screenshot({ path: path.join(outputDir, "browser-failure.png") }).catch(() => {});
  }
  throw error;
} finally {
  await browser.close();
}
