import { createRoot } from "react-dom/client";
import "@xyflow/react/dist/style.css";
import App from "./App";
import "./index.css";

const root = document.getElementById("root");
if (!root) throw new Error("缺少 #root");
createRoot(root).render(<App />);
