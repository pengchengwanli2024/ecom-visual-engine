import { createHash } from "node:crypto";
import { createReadStream, constants } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

export const marketplaceProfiles = ["amazon_images", "ozon_images", "tiktok_video"];

export async function captureMarketplaceDelivery(context, baseUrl, outputDir, runMode) {
  const origin = new URL(baseUrl).origin;
  await mkdir(outputDir, { recursive: true });
  const completed = {};
  const ready = new Set();
  const pending = new Set();
  const pages = new Set();
  let startedAt;
  let startedMonotonic;
  let sku;
  let settled = false;
  let resolve;
  let reject;
  const result = new Promise((success, failure) => { resolve = success; reject = failure; });
  result.catch(() => {});

  function onRequest(request) {
    const url = new URL(request.url());
    if (url.origin === origin && url.pathname === "/api/skus/batch" && request.method() === "POST" && !startedAt) {
      startedMonotonic = performance.now();
      startedAt = new Date().toISOString();
    }
  }

  async function onResponse(response) {
    const url = new URL(response.url());
    if (url.origin !== origin || !startedAt) return;
    if (url.pathname === "/api/skus/batch" && response.request().method() === "POST" && response.status() === 201) {
      const { created } = await response.json();
      if (created?.length !== 1) throw new Error("计时验收需要单独创建一个商品。");
      if (sku) throw new Error("同一轮计时只能关联一个商品。");
      sku = created[0].sku;
      if (!sku?.id || !sku.sku_code) throw new Error("建档响应缺少商品编号。");
    }
    const profile = url.searchParams.get("profile");
    if (sku && url.pathname === `/api/skus/${encodeURIComponent(sku.id)}/export`
        && response.request().method() === "GET" && response.status() === 200
        && url.searchParams.get("purpose") === "delivery" && marketplaceProfiles.includes(profile)) {
      ready.add(profile);
    }
  }

  async function onDownload(download) {
    const profile = marketplaceProfiles.find(item => download.suggestedFilename().endsWith(`-${item}.zip`));
    if (!profile || !ready.has(profile) || pending.has(profile) || completed[profile] || settled) return;
    ready.delete(profile);
    pending.add(profile);
    try {
      const received = await download.path();
      const elapsed = Math.round(performance.now() - startedMonotonic) / 1000;
      const file = path.join(outputDir, `${profile}.zip`);
      await copyFile(received, file, constants.COPYFILE_EXCL);
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(file)) hash.update(chunk);
      completed[profile] = { completed_after_seconds: elapsed, zip_sha256: hash.digest("hex") };
      if (!settled && marketplaceProfiles.every(item => completed[item])) {
        settled = true;
        detach();
        const receipt = {
          schema: "ecomflow-browser-delivery-v1",
          run_mode: runMode,
          sku_id: sku.id,
          sku_code: sku.sku_code,
          started_at: startedAt,
          elapsed_seconds: Math.max(...Object.values(completed).map(item => item.completed_after_seconds)),
          downloads: completed,
        };
        await writeFile(path.join(outputDir, "browser-delivery-timing.json"),
          JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" });
        resolve(receipt);
      }
    } finally {
      pending.delete(profile);
    }
  }

  const handleResponse = response => void onResponse(response).catch(stop);
  const handleDownload = download => void onDownload(download).catch(stop);
  function watch(page) {
    pages.add(page);
    page.on("download", handleDownload);
  }
  function detach() {
    context.off("request", onRequest);
    context.off("response", handleResponse);
    context.off("page", watch);
    context.off("close", onClose);
    for (const page of pages) page.off("download", handleDownload);
  }
  function stop(error) {
    settled = true;
    detach();
    reject(error);
  }
  function onClose() {
    stop(new Error("浏览器在三份交付包下载完成前关闭。"));
  }
  context.on("request", onRequest);
  context.on("response", handleResponse);
  context.on("page", watch);
  context.on("close", onClose);
  for (const page of context.pages()) watch(page);
  return { result };
}
