import { UnifiedKonvaWorkbench } from './UnifiedKonvaWorkbench';

/**
 * 精修排版工作台入口：统一使用 Lovart 式一体化无损 Konva 画布，
 * 移除原先冗余的单/双视图切换，将图文直编、装饰元素库、调色与局部重绘整合于同一视口。
 */
export function StudioComposerView() {
  return <UnifiedKonvaWorkbench />;
}
