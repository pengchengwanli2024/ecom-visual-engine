import path from "node:path";
import { chromium } from "playwright-core";
import { chromePath } from "./e2e-session.mjs";
import { captureMarketplaceDelivery } from "./marketplace-delivery-timing.mjs";

const [baseUrl, destination] = process.argv.slice(2);
if (!baseUrl || !destination) {
  console.error("用法 node scripts/record-marketplace-delivery.mjs <工作台 URL> <验收目录>");
  process.exitCode = 2;
} else {
  const outputDir = path.resolve(destination);
  const browser = await chromium.launch({ executablePath: chromePath, headless: false });
  try {
    const context = await browser.newContext({ acceptDownloads: true });
    const capture = await captureMarketplaceDelivery(context, baseUrl, outputDir, "field");
    const page = await context.newPage();
    await page.goto(baseUrl);
    console.log("请在打开的工作台登录，创建单个验收商品，完成生产和审校后分别下载三个平台的正式交付包。");
    const receipt = await capture.result;
    console.log(`三份下载已记录，耗时 ${receipt.elapsed_seconds} 秒。`);
    console.log(outputDir);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
}
