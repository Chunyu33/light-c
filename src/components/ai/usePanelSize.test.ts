// ============================================================================
// 面板尺寸纯函数单测：夹紧区间与展开尺寸
// ============================================================================

import { describe, expect, it } from 'vitest';
import {
  PANEL_MIN_HEIGHT,
  PANEL_MIN_WIDTH,
  PANEL_VIEWPORT_GAP,
  clampPanelSize,
  maximizedPanelSize,
} from './usePanelSize';

describe('panel size helpers', () => {
  it('夹到最小尺寸与视口上限之间', () => {
    expect(clampPanelSize({ width: 100, height: 100 }, 1200, 800)).toEqual({
      width: PANEL_MIN_WIDTH,
      height: PANEL_MIN_HEIGHT,
    });
    expect(clampPanelSize({ width: 5000, height: 5000 }, 1200, 800)).toEqual({
      width: 1200 - PANEL_VIEWPORT_GAP * 2,
      height: 800 - PANEL_VIEWPORT_GAP * 2,
    });
    expect(clampPanelSize({ width: 600, height: 500 }, 1200, 800)).toEqual({
      width: 600,
      height: 500,
    });
  });

  it('展开尺寸铺满视口并保留四周间距', () => {
    expect(maximizedPanelSize(1440, 900)).toEqual({
      width: 1440 - PANEL_VIEWPORT_GAP * 2,
      height: 900 - PANEL_VIEWPORT_GAP * 2,
    });
  });
});
