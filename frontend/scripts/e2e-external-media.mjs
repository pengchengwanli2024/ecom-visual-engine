import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { assertBrowserSession } from "./e2e-session.mjs";
import { verifyListingPreparation } from "./e2e-listing-preparation.mjs";
import { marketplaceProfiles } from "./marketplace-delivery-timing.mjs";

const docker = promisify(execFile);

async function openProductFolder(page) {
  await page.getByRole("button", { name: "调研与数据", exact: true }).click();
  await page.getByRole("tab", { name: /^产品目录/ }).click();
}

function reviewResponse(page, route, method, side = null, timeout = 30_000) {
  return page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === route && response.request().method() === method
      && url.searchParams.get("side") === side;
  }, { timeout });
}

async function reviewDialog(page, route, open) {
  const response = reviewResponse(page, route, "GET");
  await open();
  const inspected = await response;
  assert.equal(inspected.status(), 200, inspected.ok() ? undefined : `Media inspection failed for ${route}: ${await inspected.text()}`);
  return { dialog: page.getByRole("dialog", { name: "商品素材审校" }), detail: await inspected.json() };
}

async function verifyStorageRecovery({ page, dialog, detail, route, deliveryUrl, outputDir }) {
  const container = process.env.E2E_MINIO_CONTAINER;
  const project = process.env.E2E_COMPOSE_PROJECT;
  assert.match(container, /^[a-f0-9]{64}$/);
  assert.match(project ?? "", /^ecomflow-browser-[a-z0-9]+$/);
  const { stdout } = await docker("docker", [
    "inspect", "--format", '{{index .Config.Labels "com.docker.compose.project"}}:{{index .Config.Labels "com.docker.compose.service"}}',
    container,
  ]);
  assert.equal(stdout.trim(), `${project}:minio`, "the fault rehearsal requires this run's isolated MinIO");
  const approval = dialog.getByRole("button", { name: "通过审校", exact: true });
  const reject = dialog.getByRole("button", { name: "退回", exact: true });
  const retry = dialog.getByRole("button", { name: "重新读取素材", exact: true });
  const note = dialog.getByLabel("审校备注");
  const noteText = "核对商品轮廓和手柄，恢复后重新提交。";
  await note.fill(noteText);

  let approvalFailure, readFailure, exportFailure;
  // Pause the storage process without restarting it or changing the persisted files.
  await docker("docker", ["pause", container]);
  try {
    const decision = reviewResponse(page, route, "POST", null, 60_000);
    const exportDuringOutage = page.request.get(deliveryUrl, { timeout: 60_000 });
    await approval.press("Enter");
    [approvalFailure, exportFailure] = await Promise.all([decision, exportDuringOutage]);
    for (const response of [approvalFailure, exportFailure]) {
      assert.equal(response.status(), 503, await response.text());
      assert.equal(response.headers()["retry-after"], "1");
      assert.equal(response.headers()["cache-control"], "no-store");
    }
    await dialog.getByRole("alert").getByText("素材存储暂时不可用，请稍后重新读取。").waitFor();
    assert.equal(await note.inputValue(), noteText);
    assert.ok(await approval.isDisabled());
    assert.ok(await reject.isDisabled());
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await dialog.screenshot({ path: path.join(outputDir, "storage-recovery-390.png") });

    const retryDuringOutage = reviewResponse(page, route, "GET", null, 60_000);
    await retry.press("Enter");
    readFailure = await retryDuringOutage;
    assert.equal(readFailure.status(), 503, await readFailure.text());
    await retry.waitFor();
  } finally {
    await docker("docker", ["unpause", container]);
  }
  const [inspection, source, output] = await Promise.all([
    reviewResponse(page, route, "GET"),
    reviewResponse(page, route, "GET", "source"),
    reviewResponse(page, route, "GET", "output"),
    retry.press("Enter"),
  ]);
  assert.equal(inspection.status(), 200, inspection.ok() ? undefined : await inspection.text());
  assert.equal(inspection.headers()["cache-control"], "private, no-store");
  const fresh = await inspection.json();
  assert.equal(fresh.review_id, null, "the failed approval must not have persisted a review");
  assert.equal(fresh.source_sha256, detail.source_sha256);
  assert.equal(fresh.output_sha256, detail.output_sha256);
  assert.notEqual(fresh.source_url, detail.source_url);
  assert.notEqual(fresh.output_url, detail.output_url);
  for (const [response, digest] of [[source, fresh.source_sha256], [output, fresh.output_sha256]]) {
    assert.equal(response.status(), 200, response.ok() ? undefined : await response.text());
    assert.equal(createHash("sha256").update(await response.body()).digest("hex"), digest);
  }
  await approval.click({ trial: true });
  assert.equal(await note.inputValue(), noteText);
  const recoveredDelivery = await page.request.get(deliveryUrl);
  assert.equal(recoveredDelivery.status(), 200, recoveredDelivery.ok() ? undefined : await recoveredDelivery.text());
  await fs.writeFile(path.join(outputDir, "tiktok_video.zip"), await recoveredDelivery.body());
  return {
    noteText,
    proof: {
      approval_during_outage: approvalFailure.status(),
      tiktok_export_during_outage: exportFailure.status(),
      tiktok_export_after_recovery: recoveredDelivery.status(),
      read_during_outage: readFailure.status(),
      read_after_recovery: inspection.status(),
      source_sha256: fresh.source_sha256,
      output_sha256: fresh.output_sha256,
    },
  };
}

export async function verifyExternalMedia({ browser, page, baseUrl, sku, fixtures, outputDir, deliveryTiming }) {
  const skuRoute = `/api/skus/${sku.id}`;
  const url = (route) => new URL(route, baseUrl).href;
  const request = page.request;
  const reviewer = await browser.newContext({ viewport: { width: 1680, height: 1050 } });
  const errors = [];
  const identity = {
    email: `${sku.sku_code.toLowerCase()}-reviewer@local.test`,
    password: randomBytes(18).toString("hex"),
  };
  const credentials = await request.post(url("/api/users"), {
    data: { ...identity, role: "reviewer", name: "素材验收审校" },
  });
  assert.equal(credentials.status(), 201);
  const member = await credentials.json();
  assert.equal((await reviewer.request.post(url("/api/auth/login"), { data: identity })).status(), 200);

  const state = await request.get(url(`/api/state?ids=${sku.id}`));
  assert.equal(state.status(), 200);
  const video = (await state.json()).tasks.find((task) => task.sku_id === sku.id && task.slot_index === 8);
  assert.equal(video?.status, "PAUSED_FOR_APPROVAL");
  const videoTitle = "验收竖版素材";
  assert.equal((await request.patch(url(`/api/tasks/${video.id}`), {
    data: { title: videoTitle, aspect_ratio: "16:9", video_duration: "10s" },
  })).status(), 200);
  await page.setViewportSize({ width: 1680, height: 1050 });
  await page.reload({ waitUntil: "domcontentloaded" });
  const taskReview = `${skuRoute}/media-review/task/${video.id}`;
  const importRoute = `/api/tasks/${video.id}/external-video`;
  const videoImport = reviewResponse(page, importRoute, "POST");
  await page.getByRole("button", { name: `导入 ${videoTitle} 成片`, exact: true }).click();
  const videoDialog = page.getByRole("dialog", { name: "导入外部成片" });
  await videoDialog.getByText(/发布版 v1 · 9:16 · 8 秒/).waitFor();
  await videoDialog.getByLabel("成片来源").selectOption("lovart");
  await videoDialog.getByLabel("视频文件").setInputFiles(fixtures.video);
  await videoDialog.getByRole("button", { name: "导入成片", exact: true }).click();
  const imported = await videoImport;
  assert.equal(imported.status(), 200, imported.ok() ? undefined : await imported.text());
  const attached = await imported.json();
  assert.equal(attached.video_check.status, "DECODED");
  assert.equal(attached.video_check.provider, "lovart");
  assert.deepEqual(attached.video_check.task_spec, { aspect_ratio: "9:16", video_duration: "8s" });
  assert.deepEqual(attached.video_plan, video.video_plan);
  assert.equal(attached.prompt_payload.aspect_ratio, "16:9");
  assert.equal(attached.queue_generation, 0);
  await videoDialog.waitFor({ state: "hidden" });
  const openTask = (target) => target.getByRole("row").filter({ hasText: sku.sku_code })
    .getByRole("button", { name: "素材审校", exact: true }).click();

  async function assertSelfApprovalDenied(route, open) {
    const { dialog, detail } = await reviewDialog(page, route, open);
    assert.equal(detail.can_approve, false);
    await dialog.getByText("请由另一位成员通过这份素材的审校。", { exact: false }).waitFor();
    assert.equal(await dialog.getByRole("button", { name: "通过审校" }).count(), 0);
    const rejected = await request.post(url(route), {
      data: {
        decision: "APPROVED", source_sha256: detail.source_sha256,
        output_sha256: detail.output_sha256, previous_review_id: detail.review_id,
      },
    });
    assert.equal(rejected.status(), 403);
    await dialog.getByRole("button", { name: "关闭素材审校" }).click();
  }

  await assertSelfApprovalDenied(taskReview, () => openTask(page));
  await openProductFolder(page);
  await page.getByLabel("素材入库目录").selectOption("external");
  await page.getByLabel("外部素材来源").selectOption("imagegen");
  async function importImage(fixture) {
    const imageImport = reviewResponse(page, `${skuRoute}/artifacts/external`, "POST");
    await page.locator('input[type="file"][accept*="video/webm"]').setInputFiles(fixture);
    const archived = await imageImport;
    assert.equal(archived.status(), 200);
    return archived.json();
  }
  const image = await importImage(fixtures.image);
  const square = await importImage(fixtures.squareImage);
  assert.equal(image.metadata.provider, "imagegen");
  const imageReview = `${skuRoute}/media-review/artifact/${image.id}`;
  const openArchived = (target, artifact) => target.getByText(artifact.label, { exact: true }).locator("../..")
    .getByRole("button", { name: "审校", exact: true }).click();
  const openImage = (target) => openArchived(target, image);
  await assertSelfApprovalDenied(imageReview, () => openImage(page));

  const profiles = [{
    id: "tiktok_video", route: taskReview, open: openTask, fixture: fixtures.video,
    submittedBy: attached.video_check.uploaded_by,
  }, {
    id: "ozon_images", route: imageReview, open: openImage, fixture: fixtures.image,
    submittedBy: image.metadata.submitted_by,
  }];
  const reviewerPage = await reviewer.newPage();
  reviewerPage.on("pageerror", (error) => errors.push(error.message));
  await reviewerPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
  await assertBrowserSession(reviewerPage, baseUrl);
  const proof = {};
  for (const profile of profiles) {
    const exportUrl = url(`${skuRoute}/export?purpose=delivery&profile=${profile.id}`);
    assert.equal((await request.get(exportUrl)).status(), 409);
    const exerciseRecovery = profile.id === "ozon_images" && process.env.E2E_MINIO_CONTAINER;
    if (exerciseRecovery) await reviewerPage.setViewportSize({ width: 390, height: 844 });
    if (profile.id === "ozon_images") {
      await openProductFolder(reviewerPage);
    } else {
      await reviewerPage.getByRole("navigation", { name: "主工作台视图" }).getByRole("button", { name: "批量任务", exact: true }).click();
    }
    const { dialog, detail } = await reviewDialog(reviewerPage, profile.route, () => profile.open(reviewerPage));
    const sha256 = createHash("sha256").update(await fs.readFile(profile.fixture)).digest("hex");
    assert.equal(detail.output_sha256, sha256);
    assert.equal(detail.can_approve, true);
    const approve = dialog.getByRole("button", { name: "通过审校", exact: true });
    await approve.click({ trial: true });
    await dialog.screenshot({ path: path.join(outputDir, `${profile.id}-review.png`) });
    const recovery = exerciseRecovery ? await verifyStorageRecovery({
      page: reviewerPage, dialog, detail, route: profile.route, outputDir,
      deliveryUrl: url(`${skuRoute}/export?purpose=delivery&profile=tiktok_video`),
    }) : null;
    const decision = reviewResponse(reviewerPage, profile.route, "POST");
    await approve.press("Enter");
    const approved = await decision;
    assert.equal(approved.status(), 200, approved.ok() ? undefined : await approved.text());
    const { review } = await approved.json();
    assert.equal(review.status, "APPROVED");
    assert.equal(review.reviewed_by, member.id);
    assert.equal(review.output_sha256, sha256);
    await dialog.waitFor({ state: "hidden" });
    const zip = await request.get(exportUrl);
    assert.equal(zip.status(), 200, zip.ok() ? undefined : await zip.text());
    await fs.writeFile(path.join(outputDir, `${profile.id}.zip`), await zip.body());
    if (recovery) {
      assert.equal(review.note, recovery.noteText);
      await fs.writeFile(path.join(outputDir, "storage-recovery.json"), JSON.stringify({
        ...recovery.proof, approval_after_recovery: approved.status(), ozon_export_after_recovery: zip.status(),
        approval_id: review.id, note_preserved: true,
      }, null, 2) + "\n");
      await reviewerPage.setViewportSize({ width: 1680, height: 1050 });
    }
    assert.notEqual(profile.submittedBy, member.id);
    proof[profile.id] = {
      sha256, review_id: review.id, reviewed_by: member.id,
      submitted_by: profile.submittedBy, self_approval_http: 403,
    };
  }
  const squareRoute = `${skuRoute}/media-review/artifact/${square.id}`;
  const { dialog: squareReview } = await reviewDialog(reviewerPage, squareRoute, () => openArchived(reviewerPage, square));
  const squareApproval = reviewResponse(reviewerPage, squareRoute, "POST");
  await squareReview.getByRole("button", { name: "通过审校", exact: true }).click();
  const squareDecision = await squareApproval;
  assert.equal(squareDecision.status(), 200);
  assert.equal((await squareDecision.json()).review.status, "APPROVED");
  await squareReview.waitFor({ state: "hidden" });
  const updatedOzonZip = await request.get(url(`${skuRoute}/export?purpose=delivery&profile=ozon_images`));
  assert.equal(updatedOzonZip.status(), 200);
  await fs.writeFile(path.join(outputDir, "ozon_images.zip"), await updatedOzonZip.body());
  await openProductFolder(page);
  for (const profileId of marketplaceProfiles) {
    await page.getByLabel("交付规格").selectOption(profileId);
    const [response] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === `${skuRoute}/export`
        && new URL(response.url()).searchParams.get("profile") === profileId),
      page.waitForEvent("download"),
      page.getByRole("button", { name: "导出", exact: true }).click(),
    ]);
    assert.equal(response.status(), 200);
  }
  const timing = await deliveryTiming.result;
  assert.equal(timing.sku_id, sku.id);
  assert.equal(timing.run_mode, "rehearsal");
  for (const file of [...marketplaceProfiles.map(profileId => `${profileId}.zip`), "browser-delivery-timing.json"]) {
    await fs.copyFile(path.join(deliveryTiming.directory, file), path.join(outputDir, file));
  }

  async function changeMediaReview(decision) {
    await openProductFolder(reviewerPage);
    const { dialog } = await reviewDialog(reviewerPage, imageReview, () => openImage(reviewerPage));
    const reply = reviewResponse(reviewerPage, imageReview, "POST");
    if (decision === "REJECTED") {
      await dialog.getByLabel("审校备注").fill("隔离验收，退回后重新核对冻结证据。");
    }
    await dialog.getByRole("button", { name: decision === "REJECTED" ? "退回" : "通过审校", exact: true }).click();
    const response = await reply;
    assert.equal(response.status(), 200);
    const { review } = await response.json();
    await dialog.waitFor({ state: "hidden" });
    return review;
  }
  await verifyListingPreparation({
    page, reviewerPage, baseUrl, sku, artifact: image, square,
    reviewedMedia: proof.ozon_images, changeMediaReview, outputDir,
  });
  assert.deepEqual(errors, []);
  await reviewer.close();
  await fs.writeFile(path.join(outputDir, "external-media.json"), JSON.stringify(proof, null, 2) + "\n");
}
