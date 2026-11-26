/**
 * 知识图谱（T14③）：reactflow 渲染条目关联图。
 *   数据源 GET /api/business/knowledge/graph（节点=可见条目，边=两端可见的 relations）。
 *   节点点击 → onOpenItem(id)；「添加关联」选目标条目 + 关系类型 → POST relations。
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  type Edge,
  type Node,
} from 'reactflow';
import 'reactflow/dist/style.css';
import { Loader2, Plus, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

interface GraphNode {
  id: string;
  title: string;
  type: string;
  permission_scope: string;
}
interface GraphEdge {
  id: string;
  source: string;
  target: string;
}

const RELATION_TYPES = ['引用', '依赖', '相关', '对比'] as const;

export function KnowledgeGraph({ onOpenItem }: { onOpenItem?: (id: string) => void }) {
  const [loading, setLoading] = useState(true);
  const [nodes, setNodes] = useState<GraphNode[]>([]);
  const [edges, setEdges] = useState<GraphEdge[]>([]);
  const [reloadKey, setReloadKey] = useState(0);

  // 添加关联弹层
  const [addOpen, setAddOpen] = useState(false);
  const [sourceId, setSourceId] = useState<string>('');
  const [targetId, setTargetId] = useState<string>('');
  const [relationLabel, setRelationLabel] = useState<string>('相关');
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    void (async () => {
      setLoading(true);
      try {
        const res = await fetch('/api/business/knowledge/graph', {
          headers: { accept: 'application/json' },
        });
        const body = (await res.json()) as { nodes?: GraphNode[]; edges?: GraphEdge[] };
        setNodes(body.nodes ?? []);
        setEdges(body.edges ?? []);
      } catch {
        toast.error('图谱加载失败');
      } finally {
        setLoading(false);
      }
    })();
  }, [reloadKey]);

  const rfNodes: Node[] = useMemo(
    () =>
      nodes.map((n, i) => ({
        id: n.id,
        position: {
          // 简易环状布点（避免全部叠在原点）；reactflow 支持拖拽调整
          x: 320 * Math.cos((2 * Math.PI * i) / Math.max(1, nodes.length)),
          y: 240 * Math.sin((2 * Math.PI * i) / Math.max(1, nodes.length)),
        },
        data: { label: n.title.slice(0, 24) + (n.title.length > 24 ? '…' : '') },
        style: {
          fontSize: 12,
          padding: 8,
          borderRadius: 10,
          border: '1px solid #d1d5db',
          background: '#fff',
          width: 180,
        },
      })),
    [nodes],
  );

  const rfEdges: Edge[] = useMemo(
    () =>
      edges.map((e) => ({
        id: e.id,
        source: e.source,
        target: e.target,
        animated: false,
        style: { stroke: '#94a3b8' },
      })),
    [edges],
  );

  const addRelation = useCallback(async () => {
    if (!sourceId || !targetId || sourceId === targetId) {
      toast.error('请选择两个不同的条目');
      return;
    }
    setAdding(true);
    try {
      const res = await fetch(`/api/business/knowledge/${sourceId}/relations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ object_type: 'knowledge_item', object_id: targetId, relation_label: relationLabel }),
      });
      const body = (await res.json()) as { error?: string };
      if (!res.ok) {
        toast.error(body.error ?? '添加失败');
        return;
      }
      toast.success(`已建立关联（${relationLabel}）`);
      setAddOpen(false);
      setTargetId('');
      setReloadKey((k) => k + 1);
    } catch {
      toast.error('添加失败');
    } finally {
      setAdding(false);
    }
  }, [sourceId, targetId, relationLabel]);

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> 图谱加载中…
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => setReloadKey((k) => k + 1)}>
          <RefreshCw className="h-4 w-4" /> 刷新
        </Button>
        <Button size="sm" onClick={() => setAddOpen(true)} disabled={nodes.length < 2}>
          <Plus className="h-4 w-4" /> 添加关联
        </Button>
        <span className="text-xs text-muted-foreground">
          {nodes.length} 个条目 · {edges.length} 条关联（仅显示你有权限看到的内容）
        </span>
      </div>
      {nodes.length === 0 ? (
        <div className="rounded-xl border border-border bg-card py-10 text-center text-xs text-muted-foreground">
          暂无可见知识条目
        </div>
      ) : (
        <div className="h-[420px] overflow-hidden rounded-xl border border-border bg-card">
          <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            fitView
            minZoom={0.2}
            nodesDraggable
            nodesConnectable={false}
            onNodeClick={(_, node) => onOpenItem?.(node.id)}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={18} />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable className="!hidden sm:!block" />
          </ReactFlow>
        </div>
      )}

      <Dialog open={addOpen} onOpenChange={setAddOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-base">添加知识关联</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <p className="mb-1 text-xs text-muted-foreground">源条目</p>
              <Select value={sourceId} onValueChange={setSourceId}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="选择源条目" />
                </SelectTrigger>
                <SelectContent className="max-h-60">
                  {nodes.map((n) => (
                    <SelectItem key={n.id} value={n.id}>
                      {n.title.slice(0, 40)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <p className="mb-1 text-xs text-muted-foreground">关系类型</p>
              <Select value={relationLabel} onValueChange={setRelationLabel}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {RELATION_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>
                      {t}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <p className="mb-1 text-xs text-muted-foreground">目标条目</p>
              <Select value={targetId} onValueChange={setTargetId}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="选择目标条目" />
                </SelectTrigger>
                <SelectContent className="max-h-60">
                  {nodes.filter((n) => n.id !== sourceId).map((n) => (
                    <SelectItem key={n.id} value={n.id}>
                      {n.title.slice(0, 40)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button className="w-full" disabled={adding || !sourceId || !targetId} onClick={() => void addRelation()}>
              {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : '建立关联'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
