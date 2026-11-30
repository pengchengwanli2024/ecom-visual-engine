import { describe, expect, it } from 'vitest';
import type { WorkflowRun } from '../types/workbench';
import {
  formatWorkflowDuration,
  formatWorkflowTimestamp,
  workflowLastNodeId,
  workflowRunDurationMs,
  workflowRunStatusLabel,
  workflowTraceFromRun,
} from './workflowRun';

function run(overrides: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id: 'run-1',
    sku_id: 'sku-1',
    workflow_version: 3,
    status: 'COMPLETED',
    node_count: 2,
    success_count: 1,
    error_count: 1,
    skipped_count: 0,
    trace: [],
    started_at: '2026-11-30T01:00:00.000Z',
    finished_at: '2026-11-30T01:00:02.250Z',
    ...overrides,
  };
}

describe('workflow run history', () => {
  it('normalizes persisted snake_case trace fields', () => {
    expect(
      workflowTraceFromRun(
        run({
          trace: [
            {
              node_id: 'source-1',
              label: '货源',
              node_type: 'sourceNode',
              status: 'error',
              started_at: 42,
              duration_ms: 320,
              error: '缺少图片',
            },
            {
              nodeId: 'render-1',
              status: 'unexpected',
            },
          ],
        })
      )
    ).toEqual([
      {
        nodeId: 'source-1',
        label: '货源',
        nodeType: 'sourceNode',
        status: 'error',
        startedAt: 42,
        durationMs: 320,
        summary: undefined,
        error: '缺少图片',
      },
      {
        nodeId: 'render-1',
        label: 'render-1',
        nodeType: '',
        status: 'pending',
        startedAt: 0,
        durationMs: undefined,
        summary: undefined,
        error: undefined,
      },
    ]);
  });

  it('computes duration and keeps running records explicit', () => {
    expect(workflowRunDurationMs(run())).toBe(2250);
    expect(formatWorkflowDuration(2250)).toBe('2.3s');
    expect(
      workflowRunDurationMs(run({ status: 'RUNNING', finished_at: null }))
    ).toBeNull();
    expect(formatWorkflowDuration(null)).toBe('进行中');
    expect(formatWorkflowTimestamp(null)).toBe('未结束');
  });

  it('formats terminal states and finds the last executed node', () => {
    expect(workflowRunStatusLabel('TIMED_OUT')).toBe('已超时');
    expect(
      workflowLastNodeId([
        {
          nodeId: 'source',
          label: 'Source',
          nodeType: 'sourceNode',
          status: 'ok',
          startedAt: 1,
        },
        {
          nodeId: 'planner',
          label: 'Planner',
          nodeType: 'plannerNode',
          status: 'error',
          startedAt: 2,
        },
        {
          nodeId: 'render',
          label: 'Render',
          nodeType: 'renderNode',
          status: 'skipped',
          startedAt: 3,
        },
      ])
    ).toBe('planner');
  });
});
