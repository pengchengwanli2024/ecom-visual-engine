import { fileURLToPath } from "node:url";
import React from "react";
import { renderToString } from "react-dom/server";
import { createServer } from "vite";

const storage = new Map();
globalThis.localStorage = {
  getItem(key) {
    return storage.has(key) ? storage.get(key) : null;
  },
  setItem(key, value) {
    storage.set(key, String(value));
  },
  removeItem(key) {
    storage.delete(key);
  },
  clear() {
    storage.clear();
  },
};

const ssrKonvaStubPlugin = {
  name: "ssr-konva-stub",
  enforce: "pre",
  resolveId(id) {
    if (id === "konva") return "\0ssr-konva";
    if (id === "react-konva") return "\0ssr-react-konva";
    return null;
  },
  load(id) {
    if (id === "\0ssr-konva") {
      return "export default { Filters: { Brighten() {}, Contrast() {}, HSL() {} } };";
    }
    if (id === "\0ssr-react-konva") {
      return [
        "const Stub = () => null;",
        "export const Stage = Stub;",
        "export const Layer = Stub;",
        "export const Group = Stub;",
        "export const Image = Stub;",
        "export const Line = Stub;",
        "export const Rect = Stub;",
        "export const Text = Stub;",
        "export const Circle = Stub;",
        "export const Star = Stub;",
        "export const Transformer = Stub;",
      ].join("\n");
    }
    return null;
  },
};

const root = fileURLToPath(new URL("..", import.meta.url));
const server = await createServer({
  root,
  appType: "custom",
  plugins: [ssrKonvaStubPlugin],
  ssr: { noExternal: ["konva", "react-konva"] },
  server: { middlewareMode: true },
  optimizeDeps: { noDiscovery: true, include: [] },
});

const cases = [
  ["App", "/src/App.tsx", "default"],
  ["HomeView", "/src/components/HomeView.tsx", "HomeView"],
  ["SmartOpsView", "/src/components/SmartOpsView.tsx", "SmartOpsView"],
  ["WorkspaceHubView", "/src/components/WorkspaceHubView.tsx", "WorkspaceHubView"],
  ["MatrixBoardView", "/src/components/MatrixBoardView.tsx", "MatrixBoardView"],
  ["NodeCanvasView", "/src/components/NodeCanvasView.tsx", "NodeCanvasView"],
  ["UnifiedKonvaWorkbench", "/src/components/UnifiedKonvaWorkbench.tsx", "UnifiedKonvaWorkbench"],
  ["VideoDirectorView", "/src/components/VideoDirectorView.tsx", "VideoDirectorView"],
  ["MarketplaceView", "/src/components/MarketplaceView.tsx", "MarketplaceView"],
  ["AssetLibraryView", "/src/components/AssetLibraryView.tsx", "AssetLibraryView"],
  ["BrandLibraryView", "/src/components/BrandLibraryView.tsx", "BrandLibraryView"],
  ["SettingsAdminView", "/src/components/SettingsAdminView.tsx", "SettingsAdminView"],
  ["NewSkuModal", "/src/components/NewSkuModal.tsx", "NewSkuModal"],
  ["CollaborationDrawer", "/src/components/CollaborationDrawer.tsx", "CollaborationDrawer"],
  ["AuthAccountModal", "/src/components/AuthAccountModal.tsx", "AuthAccountModal"],
  ["CommandPaletteModal", "/src/components/CommandPaletteModal.tsx", "CommandPaletteModal"],
];

try {
  for (const [name, path, exportName] of cases) {
    const module = await server.ssrLoadModule(path);
    const component = module[exportName];
    if (typeof component !== "function") {
      throw new Error(`${name} export ${exportName} is not a React component`);
    }
    const props =
      name === "CommandPaletteModal"
        ? { open: false, onClose() {} }
        : {};
    const html = renderToString(React.createElement(component, props));
    if (typeof html !== "string") {
      throw new Error(`${name} did not render to a string`);
    }
    if (name === "App") {
      for (const navId of [
        "topbar-nav-home",
        "topbar-nav-smart-ops",
        "topbar-nav-workspace",
        "topbar-nav-marketplace",
        "topbar-nav-research",
      ]) {
        if (!html.includes(`data-testid="${navId}"`)) {
          throw new Error(`App SSR missing expected top-level nav ${navId}`);
        }
      }
      for (const forbidden of [
        "topbar-nav-workflow",
        "topbar-nav-studio",
        "topbar-nav-video",
        "video-director-submenu",
      ]) {
        if (html.includes(forbidden)) {
          throw new Error(`App SSR rendered removed TopBar item ${forbidden}`);
        }
      }
    }
    if (name === "WorkspaceHubView") {
      if (html.includes("工作空间-工作台")) {
        throw new Error("WorkspaceHubView SSR still contains redundant header text");
      }
      for (const tabId of [
        "workspace-subtab-batch",
        "workspace-subtab-brands",
        "workspace-subtab-workflow",
        "workspace-subtab-studio",
        "workspace-subtab-video",
      ]) {
        if (!html.includes(`data-testid="${tabId}"`)) {
          throw new Error(`WorkspaceHubView SSR missing sub-tab ${tabId}`);
        }
      }
    }
    console.log(`SSR ${name}: OK (${html.length} chars)`);
  }
} finally {
  await server.close();
}
