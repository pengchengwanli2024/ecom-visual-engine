import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const listing = "/api/commerce/listing";
const changed = "归档图片或上架证据已变化，请重新核对、冻结和审批";
const digest = (text) => createHash("sha256").update(text).digest("hex");

function fixtureFor(sku, artifactId, suffix) {
  const offerId = `${sku.sku_code}-${suffix}`;
  const title = `Ручная кофемолка ${suffix}`;
  const description = "Ручная кофемолка для кухни.";
  const fields = [
    ["title", title, `手摇磨豆机 ${suffix}`],
    ["description", description, "厨房手摇磨豆机"],
    ["selling_points.0", description, "厨房手摇磨豆机"],
  ];
  const source = (id) => ({
    source_id: id, source_ref: `fixture://listing-acceptance/${id}`,
    source_version: "1", content_sha256: digest(`synthetic fixture ${id}`), observed_at: "2026-12-09T00:00:00Z",
  });
  return {
    platform: "ozon", store_ref: "acceptance-ozon", market: "RU",
    draft: {
      sku: sku.sku_code, offer_id: offerId, title, name: title, description, selling_points: [description], target_language: "ru",
      description_category_id: 101, type_id: 202, price: "1299.00", currency: "RUB", vat: "0.20",
      dimensions: { depth: 140, width: 95, height: 160, unit: "mm" }, weight: 350, weight_unit: "g",
      images: [], images_manual: true,
    },
    preparation: {
      schema: "ecomflow-listing-prep-v1", candidate: { sku_id: sku.id, candidate_sku: sku.sku_code }, offer_id: offerId,
      evidence: [
        { ...source("goods"), id: "goods", statement: "隔离验收商品资料" },
        { ...source("rights"), id: "rights", statement: "隔离验收图片资料" },
      ],
      supplier_quotes: [
        { ...source("quote-a"), id: "quote-a", supplier_ref: "fixture-a", currency: "CNY", unit_price: "28.00" },
        { ...source("quote-b"), id: "quote-b", supplier_ref: "fixture-b", currency: "CNY", unit_price: "32.00" },
      ],
      translations: fields.map(([id, text, sourceText]) => ({
        ...source(`translation-${id}`), id, target_lang: "ru",
        text, source_text: sourceText, source_text_sha256: digest(sourceText),
      })),
      lineage: {
        facts: [{ id: "fact", statement: "手摇研磨", evidence_ids: ["goods"] }],
        claims: [{ id: "claim", statement: "手摇磨豆机", fact_ids: ["fact"] }],
        fields: fields.map(([id, text]) => ({ id, text, claim_ids: ["claim"], translation_ids: [id] })),
      },
      verification: {
        rights: { status: "verified", evidence_ids: ["rights"] },
        physical_goods: { status: "verified", evidence_ids: ["goods"] },
      },
      artifact_ids: [artifactId],
    },
  };
}

async function json(response, status = 200) {
  const body = await response.json();
  assert.equal(response.status(), status, JSON.stringify(body.detail ?? body.error ?? {}));
  return body;
}

async function selectListing(page, release) {
  await page.getByRole("navigation", { name: "主工作台视图" }).getByRole("button", { name: "智能运营", exact: true }).click();
  await page.getByRole("tab", { name: "上架发布", exact: true }).click();
  await page.getByRole("tab", { name: "上架审批", exact: true }).click();
  await page.getByRole("button", { name: `${release.frozen.sku} · ${release.frozen.title}` }).click();
}

async function clickListingAction(page, release, action, button, expectedStatus) {
  const control = page.getByRole("button", { name: button, exact: true });
  await control.waitFor({ state: "visible" });
  const [reply] = await Promise.all([
    page.waitForResponse((response) =>
      new URL(response.url()).pathname === `${listing}/${release.id}/${action}` && response.request().method() === "POST"),
    control.click(),
  ]);
  return json(reply, expectedStatus);
}

export async function verifyListingPreparation({ page, reviewerPage, baseUrl, sku, artifact, square, reviewedMedia, changeMediaReview, outputDir }) {
  const url = (route) => new URL(route, baseUrl).href;
  const post = async (request, route, body, status = 200) => json(await request.post(url(route), { data: body }), status);
  const getRelease = async (id) => json(await page.request.get(url(`${listing}/${id}`)));
  const mode = await json(await page.request.get(url(listing)));
  assert.equal(mode.publisher_mode, "simulated");
  assert.equal(mode.external_execution_allowed, false);
  const invalidFormat = `artifact_ozon_format_invalid:${square.id}`;
  const manualSquare = fixtureFor(sku, square.id, "SQUARE-MANUAL");
  const linkedSquare = fixtureFor(sku, square.id, "SQUARE-LINKED");
  Object.assign(linkedSquare.draft, { images_manual: false, images: [square.url] });
  assert.ok(square.url);
  for (const fixture of [manualSquare, linkedSquare]) {
    const result = await post(page.request, `${listing}/preparation`, fixture);
    assert.equal(result.status, "HOLD");
    assert.deepEqual(result.issues, [invalidFormat]);
    const blocked = await post(page.request, `${listing}/freeze`, {
      ...fixture, idempotency_key: `freeze-${fixture.draft.offer_id}`,
    }, 409);
    assert.deepEqual(blocked.detail, { code: "listing_preparation_hold", issues: [invalidFormat] });
  }
  const fixtures = {
    early: fixtureFor(sku, artifact.id, "EARLY"),
    late: fixtureFor(sku, artifact.id, "LATE"),
  };
  for (const fixture of Object.values(fixtures)) {
    const result = await post(page.request, `${listing}/preflight`, {
      platform: fixture.platform, market: fixture.market, store_ref: fixture.store_ref, draft: fixture.draft,
    });
    assert.deepEqual(result.errors, []);
    const preflight = await post(page.request, `${listing}/preparation`, fixture);
    assert.equal(preflight.status, "READY_FOR_REVIEW");
    assert.equal(preflight.media[0].content_sha256, reviewedMedia.sha256);
    assert.equal(preflight.media[0].review_id, reviewedMedia.review_id);
  }
  const freeze = (fixture, key) => post(page.request, `${listing}/freeze`, { ...fixture, idempotency_key: key });
  const early = await freeze(fixtures.early, "freeze-early");
  const late = await freeze(fixtures.late, "freeze-late");
  const originalViewport = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  await selectListing(page, early);
  await page.getByRole("button", { name: "载入到创建表单", exact: true }).click();
  const preparationField = page.getByRole("textbox", { name: /^准备包 JSON/ });
  if (!(await preparationField.isVisible())) {
    await page.getByText("商品准备包", { exact: true }).click();
  }
  const checkPreparation = async (artifactId) => {
    await preparationField.fill(JSON.stringify({ ...fixtures.early.preparation, artifact_ids: [artifactId] }));
    const checked = page.waitForResponse((response) =>
      new URL(response.url()).pathname === `${listing}/preparation` && response.request().method() === "POST",
    );
    await page.getByRole("button", { name: "核对准备包", exact: true }).click();
    return json(await checked);
  };
  assert.deepEqual((await checkPreparation(square.id)).issues, [invalidFormat]);
  const formatWarning = page.getByText(/Ozon 配图需为 3:4 的 JPEG 或 PNG/);
  await formatWarning.scrollIntoViewIfNeeded();
  const freezeButton = page.getByRole("button", { name: "冻结上架草稿", exact: true });
  assert.equal(await freezeButton.isDisabled(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  await page.screenshot({ path: path.join(outputDir, "listing-image-format-mobile.png") });
  assert.equal((await checkPreparation(artifact.id)).status, "READY_FOR_REVIEW");
  await page.getByText("待独立审核 · 已核对 1 张归档图", { exact: true }).waitFor();
  await formatWarning.waitFor({ state: "hidden" });
  assert.equal(await freezeButton.isEnabled(), true);
  await page.setViewportSize(originalViewport);

  const approve = (release, key, status = 200) => post(reviewerPage.request, `${listing}/${release.id}/approve`, {
    expected_sha: release.preview_sha256, idempotency_key: key, reviewed_preparation: true,
  }, status);
  await selectListing(page, late);
  const ownerSubmit = page.getByRole("button", { name: "提交冻结内容", exact: true });
  assert.equal(await ownerSubmit.isVisible(), false);
  const draftPrice = page.getByRole("spinbutton", { name: "上架售价", exact: true });
  await draftPrice.fill("1399.50");
  await selectListing(reviewerPage, late);
  await reviewerPage.getByRole("checkbox", { name: "我已核对素材权利、实物和最终上架文案的出处" }).check();
  assert.equal((await clickListingAction(reviewerPage, late, "approve", "独立批准", 200)).status, "APPROVED");
  await ownerSubmit.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await draftPrice.inputValue(), "1399.50");
  await ownerSubmit.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(outputDir, "listing-approved-live.png") });

  const revoked = await changeMediaReview("REJECTED");
  assert.equal(revoked.status, "REJECTED");
  assert.equal((await page.request.get(url(`/api/skus/${sku.id}/export?purpose=delivery&profile=ozon_images`))).status(), 409);
  const held = await post(page.request, `${listing}/preparation`, fixtures.early);
  assert.equal(held.status, "HOLD");
  assert.ok(held.issues.includes(`artifact_review_required:${artifact.id}`));

  await reviewerPage.setViewportSize({ width: 390, height: 844 });
  await selectListing(reviewerPage, early);
  await reviewerPage.getByRole("checkbox", { name: "我已核对素材权利、实物和最终上架文案的出处" }).check();
  const blockedApproval = await clickListingAction(reviewerPage, early, "approve", "独立批准", 409);
  assert.equal(blockedApproval.detail, "listing_preparation_changed");
  const warning = reviewerPage.getByRole("alert").getByText(changed, { exact: true });
  await warning.scrollIntoViewIfNeeded();
  assert.equal(await reviewerPage.evaluate(() => document.documentElement.scrollWidth), 390);
  await reviewerPage.screenshot({ path: path.join(outputDir, "listing-stale-approval-mobile.png") });
  await selectListing(page, late);
  const blockedSubmit = await clickListingAction(page, late, "submit", "提交冻结内容", 409);
  assert.equal(blockedSubmit.detail, "listing_preparation_changed");
  await page.getByRole("alert").getByText(changed, { exact: true }).waitFor();
  assert.equal((await getRelease(early.id)).status, "FROZEN");
  const stale = await getRelease(late.id);
  assert.equal(stale.status, "APPROVED");
  assert.equal(stale.attempts, 0);

  const reapproved = await changeMediaReview("APPROVED");
  assert.equal(reapproved.status, "APPROVED");
  assert.notEqual(reapproved.id, reviewedMedia.review_id);
  assert.equal(reapproved.output_sha256, reviewedMedia.sha256);
  assert.equal((await approve(early, "approve-stale-after-reapproval", 409)).detail, "listing_preparation_changed");
  const renewed = await freeze(fixtures.early, "freeze-renewed");
  assert.notEqual(renewed.id, early.id);
  assert.equal(renewed.preparation.media[0].review_id, reapproved.id);
  assert.equal((await approve(renewed, "approve-renewed")).status, "APPROVED");
  const submit = () => post(page.request, `${listing}/${renewed.id}/submit`, {
    expected_sha: renewed.preview_sha256, payload: renewed.frozen, idempotency_key: "submit-renewed",
  });
  const simulated = await submit();
  assert.equal(simulated.status, "SIMULATED");
  assert.equal(simulated.marketplace_writes, false);
  assert.equal((await submit()).attempts, 1);
  await fs.writeFile(path.join(outputDir, "listing-preparation.json"), JSON.stringify({
    sku: sku.sku_code, media_sha256: reviewedMedia.sha256,
    square_image_reviewed: true, square_manual_freeze_http: 409, square_linked_freeze_http: 409,
    approval_visible_without_reload: true, unsaved_draft_price_preserved: true,
    blocked_approval_http: 409, blocked_submission_http: 409, stale_submission_attempts: stale.attempts,
    original_review_id: reviewedMedia.review_id, renewed_review_id: reapproved.id,
    renewed_release_id: renewed.id,
    renewed_status: simulated.status, marketplace_writes: simulated.marketplace_writes,
  }, null, 2) + "\n");
}
