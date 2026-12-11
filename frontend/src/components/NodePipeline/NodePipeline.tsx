import { useEffect, useMemo, useRef } from "react";
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  addEdge,
  useEdgesState,
  useNodesState,
  type Connection,
  type Edge,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { saveCanvas } from "../../api/client";
import { useStudioStore } from "../../store/useStudioStore";
import type { PortKind } from "../../types/domain";
import { isValidTypedConnection } from "../../utils/connectionGuard";
import { nodeTypes } from "./nodes";

function handleKind(handle: string | null | undefined): PortKind | null {
  if (!handle) return null;
  const kind = handle.includes(":") ? handle.split(":")[1] : handle;
  if (kind === "image" || kind === "brand" || kind === "plan" || kind === "video") return kind;
  return null;
}

export function NodePipeline() {
  const sku = useStudioStore((state) => state.skus.find((item) => item.id === state.selectedSkuId) ?? null);
  const setNotice = useStudioStore((state) => state.setNotice);
  const setActiveView = useStudioStore((state) => state.setActiveView);
  const initialNodes = useMemo<Node[]>(() => {
    return (sku?.canvas_json.nodes ?? []).map((node) => ({
      id: node.id,
      type: node.type,
      position: node.position,
      data: { refId: node.ref_id ?? null },
    }));
  }, [sku]);
  const initialEdges = useMemo<Edge[]>(() => {
    return (sku?.canvas_json.edges ?? []).map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: `out:${edge.sourceHandle}`,
      targetHandle: `in:${edge.targetHandle}`,
    }));
  }, [sku]);
  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const timer = useRef<number | undefined>(undefined);
  nodesRef.current = nodes;
  edgesRef.current = edges;

  useEffect(() => {
    setNodes(initialNodes);
    setEdges(initialEdges);
  }, [initialNodes, initialEdges, setNodes, setEdges]);

  const scheduleSave = () => {
    if (!sku) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const topology = {
        nodes: nodesRef.current.map((node) => ({
          id: node.id,
          type: node.type,
          position: { x: node.position.x, y: node.position.y },
          ref_id: (node.data as { refId?: string | null }).refId ?? null,
        })),
        edges: edgesRef.current.flatMap((edge) => {
          const sourceHandle = handleKind(edge.sourceHandle);
          const targetHandle = handleKind(edge.targetHandle);
          if (!sourceHandle || !targetHandle) return [];
          return [
            {
              id: edge.id,
              source: edge.source,
              target: edge.target,
              sourceHandle,
              targetHandle,
            },
          ];
        }),
      };
      void saveCanvas(sku.id, topology, sku.canvas_revision ?? 0).catch((error: Error) =>
        setNotice(error.message)
      );
    }, 500);
  };

  const onConnect = (connection: Connection) => {
    setEdges((current) => {
      const next = addEdge({ ...connection, id: `e-${connection.source}-${connection.target}-${connection.sourceHandle}` }, current);
      edgesRef.current = next;
      return next;
    });
    scheduleSave();
  };

  if (!sku) {
    return (
      <div className="rounded-2xl border border-white/10 p-10 text-sm text-slate-400">
        先在矩阵里打开一个 SKU。
        <button type="button" className="ml-3 font-medium text-[var(--ef-accent)] hover:underline" onClick={() => setActiveView("matrix")}>
          返回矩阵
        </button>
      </div>
    );
  }

  return (
    <div className="h-[calc(100vh-8.5rem)] overflow-hidden rounded-2xl border border-white/10">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onNodeDragStop={scheduleSave}
        isValidConnection={isValidTypedConnection}
        nodeTypes={nodeTypes}
        fitView
        proOptions={{ hideAttribution: true }}
        colorMode="dark"
      >
        <Background />
        <Controls />
        <MiniMap />
      </ReactFlow>
    </div>
  );
}
