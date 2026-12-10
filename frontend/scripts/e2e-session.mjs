export const chromePath = process.env.CHROME_PATH ?? {
  darwin: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  win32: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
}[process.platform] ?? "/usr/bin/google-chrome";

const sessionCookie = "ecom_session";

export async function assertBrowserSession(page, baseUrl) {
  const origin = new URL(baseUrl);
  const cookies = await page.context().cookies(origin.href);
  const session = cookies.find((cookie) => cookie.name === sessionCookie);
  if (!session?.httpOnly || (origin.protocol === "https:" && !session.secure)) {
    throw new Error("The browser did not establish a protected session cookie");
  }

  const response = await page.request.get(new URL("/api/auth/me", origin).href);
  if (!response.ok() || !(await response.json()).user) {
    throw new Error(`Session cookie did not authenticate /api/auth/me (HTTP ${response.status()})`);
  }

  const persistedCredential = await page.evaluate(() => {
    const raw = localStorage.getItem("jaaz-studio-workbench-v1");
    if (!raw) return false;
    const persisted = JSON.parse(raw);
    return Object.hasOwn(persisted, "authToken") || Object.hasOwn(persisted.state ?? {}, "authToken");
  });
  if (persistedCredential) {
    throw new Error("The workbench persisted an auth token in localStorage");
  }
}
