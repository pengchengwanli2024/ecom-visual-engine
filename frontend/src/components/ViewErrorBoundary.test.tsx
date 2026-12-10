// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewErrorBoundary } from './ViewErrorBoundary';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.restoreAllMocks();
});

describe('ViewErrorBoundary', () => {
  it('catches render errors and resets cleanly when returning home', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let shouldCrash = true;
    const onReturnHome = vi.fn(() => {
      shouldCrash = false;
    });

    function Child() {
      if (shouldCrash) {
        throw new Error('boom-view-crash');
      }
      return <div data-testid="recovered-child">Recovered OK</div>;
    }

    act(() => {
      root.render(
        <ViewErrorBoundary onReturnHome={onReturnHome}>
          <Child />
        </ViewErrorBoundary>
      );
    });

    expect(container.textContent).toContain('当前视图未能完成渲染');
    expect(container.textContent).toContain('boom-view-crash');

    const homeBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('返回批量矩阵')
    );
    expect(homeBtn).toBeTruthy();

    act(() => {
      homeBtn!.click();
    });

    expect(onReturnHome).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="recovered-child"]')?.textContent).toBe(
      'Recovered OK'
    );
  });
});
