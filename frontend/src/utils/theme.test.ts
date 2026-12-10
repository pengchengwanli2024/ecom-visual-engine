// @vitest-environment jsdom

import { afterEach, describe, expect, it } from 'vitest';
import { applyTheme, getInitialTheme } from './theme';

describe('studio theme persistence', () => {
  afterEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.classList.remove('dark');
  });

  it('defaults to the airy light studio theme when unset', () => {
    expect(getInitialTheme()).toBe('light');
  });

  it('persists dark and light theme switches to DOM and localStorage', () => {
    applyTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(getInitialTheme()).toBe('dark');

    applyTheme('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    expect(getInitialTheme()).toBe('light');
  });
});
