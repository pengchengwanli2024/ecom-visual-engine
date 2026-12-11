import { useEffect, useState } from 'react';
import {
  Circle,
  Group,
  Image as KonvaImage,
  Line,
  Rect,
  Star,
  Text,
} from 'react-konva';
import type Konva from 'konva';
import type { DesignElement } from '../../types/workbench';

interface DesignElementNodeProps {
  element: DesignElement;
  interactive: boolean;
  registerRef: (id: string, node: Konva.Node | null) => void;
  onSelect: (id: string) => void;
  onDoubleClick?: (element: DesignElement) => void;
  onDragStart?: () => void;
  onDragEnd: (id: string, x: number, y: number) => void;
  onTransformStart?: () => void;
  onTransformEnd: (
    id: string,
    patch: Partial<Pick<DesignElement, 'x' | 'y' | 'width' | 'height' | 'rotation'>>
  ) => void;
}

function useLoadedImage(url?: string): HTMLImageElement | null {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  useEffect(() => {
    if (!url) {
      setImg(null);
      return;
    }
    let cancelled = false;
    const el = new window.Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => {
      if (!cancelled) setImg(el);
    };
    el.onerror = () => {
      if (!cancelled) setImg(null);
    };
    el.src = url;
    return () => {
      cancelled = true;
    };
  }, [url]);
  return img;
}

export function DesignElementNode({
  element,
  interactive,
  registerRef,
  onSelect,
  onDoubleClick,
  onDragStart,
  onDragEnd,
  onTransformStart,
  onTransformEnd,
}: DesignElementNodeProps) {
  const stickerImage = useLoadedImage(
    element.kind === 'sticker' ? element.image_url : undefined
  );

  if (!element.visible) return null;

  const width = Math.max(24, element.width);
  const height = Math.max(4, element.height);
  const draggable = interactive && !element.locked;

  const commonGroupProps = {
    x: element.x,
    y: element.y,
    rotation: element.rotation || 0,
    opacity: element.opacity ?? 1,
    draggable,
    listening: interactive,
    onClick: () => onSelect(element.id),
    onTap: () => onSelect(element.id),
    onDblClick: () => onDoubleClick?.(element),
    onDblTap: () => onDoubleClick?.(element),
    onDragStart: () => onDragStart?.(),
    onTransformStart: () => onTransformStart?.(),
    onDragEnd: (event: Konva.KonvaEventObject<DragEvent>) => {
      onDragEnd(element.id, event.target.x(), event.target.y());
    },
    onTransformEnd: (event: Konva.KonvaEventObject<Event>) => {
      const node = event.target;
      const scaleX = node.scaleX();
      const scaleY = node.scaleY();
      node.scaleX(1);
      node.scaleY(1);
      onTransformEnd(element.id, {
        x: node.x(),
        y: node.y(),
        rotation: node.rotation(),
        width: Math.max(24, Math.round(width * scaleX)),
        height: Math.max(
          element.shape_variant === 'line' ? 2 : 18,
          Math.round(height * scaleY)
        ),
      });
    },
  };

  if (element.kind === 'sticker') {
    return (
      <Group
        ref={(node) => registerRef(element.id, node)}
        {...commonGroupProps}
        width={width}
        height={height}
      >
        {stickerImage ? (
          <KonvaImage image={stickerImage} width={width} height={height} />
        ) : (
          <Rect
            width={width}
            height={height}
            fill="rgba(148, 163, 184, 0.25)"
            stroke="#94A3B8"
            dash={[4, 4]}
            cornerRadius={8}
          />
        )}
      </Group>
    );
  }

  if (element.kind === 'badge') {
    const fontSize = element.font_size || 15;
    return (
      <Group
        ref={(node) => registerRef(element.id, node)}
        {...commonGroupProps}
        width={width}
        height={height}
      >
        <Rect
          width={width}
          height={height}
          fill={element.fill || '#111315'}
          stroke={element.stroke && element.stroke !== 'transparent' ? element.stroke : undefined}
          strokeWidth={element.stroke_width || 0}
          cornerRadius={element.corner_radius ?? 18}
          shadowColor="rgba(0,0,0,0.32)"
          shadowBlur={8}
          shadowOffsetY={3}
        />
        <Text
          x={8}
          y={0}
          width={Math.max(16, width - 16)}
          height={height}
          text={element.text || '热卖标签'}
          fontSize={fontSize}
          fontFamily={element.font_family || '"PingFang SC", "Inter", sans-serif'}
          fontStyle={(element.font_weight ?? 700) >= 600 ? 'bold' : 'normal'}
          fill={element.text_color || (element.fill ? '#111315' : '#FFFFFF')}
          align="center"
          verticalAlign="middle"
        />
      </Group>
    );
  }

  if (element.kind === 'price_tag') {
    const currency = element.currency ?? '¥';
    const priceText = element.text || '99';
    const showTrailingCurrency = currency === '₽';
    const formattedPrice = showTrailingCurrency
      ? `${priceText} ${currency}`
      : `${currency}${priceText}`;
    const originalPrice = element.original_price || '';
    const subTag = element.sub_text || '限时特惠';

    return (
      <Group
        ref={(node) => registerRef(element.id, node)}
        {...commonGroupProps}
        width={width}
        height={height}
      >
        <Rect
          width={width}
          height={height}
          fill={element.fill || '#DC2626'}
          stroke={element.stroke && element.stroke !== 'transparent' ? element.stroke : undefined}
          strokeWidth={element.stroke_width || 1.5}
          cornerRadius={element.corner_radius ?? 14}
          shadowColor="rgba(0,0,0,0.38)"
          shadowBlur={12}
          shadowOffsetY={4}
        />
        {/* Top promotional ribbon pill */}
        <Rect
          x={10}
          y={8}
          width={Math.max(56, width - 20)}
          height={20}
          fill={element.fill_secondary || '#EFF6FF'}
          cornerRadius={6}
        />
        <Text
          x={10}
          y={8}
          width={Math.max(56, width - 20)}
          height={20}
          text={subTag}
          fontSize={11}
          fontStyle="bold"
          fill="#111827"
          align="center"
          verticalAlign="middle"
        />
        {/* Main price */}
        <Text
          x={10}
          y={31}
          width={Math.max(56, width - 20)}
          height={Math.max(24, height - (originalPrice ? 48 : 36))}
          text={formattedPrice}
          fontSize={element.font_size || 28}
          fontFamily={element.font_family || '"Arial Black", "PingFang SC", sans-serif'}
          fontStyle="bold"
          fill={element.text_color || '#FFFFFF'}
          align="center"
          verticalAlign="middle"
        />
        {/* Crossed-out original price */}
        {originalPrice && (
          <Text
            x={10}
            y={height - 20}
            width={Math.max(56, width - 20)}
            height={16}
            text={originalPrice}
            fontSize={11}
            fill="rgba(255,255,255,0.78)"
            textDecoration="line-through"
            align="center"
            verticalAlign="middle"
          />
        )}
      </Group>
    );
  }

  if (element.kind === 'callout') {
    const dir = element.callout_direction || 'right';
    const accent = element.stroke || '#2563EB';
    const pillWidth = Math.max(90, width - 48);
    const pillHeight = Math.max(28, height - 8);
    const midY = height / 2;
    const isRight = dir === 'right';
    const dotX = isRight ? 8 : width - 8;
    const lineEndX = isRight ? 44 : width - 44;
    const pillX = isRight ? 44 : 4;

    return (
      <Group
        ref={(node) => registerRef(element.id, node)}
        {...commonGroupProps}
        width={width}
        height={height}
      >
        <Line
          points={[dotX, midY, lineEndX, midY]}
          stroke={accent}
          strokeWidth={element.stroke_width || 2}
          lineCap="round"
        />
        <Circle x={dotX} y={midY} radius={7} fill={accent} opacity={0.28} />
        <Circle x={dotX} y={midY} radius={3.5} fill={accent} />
        <Rect
          x={pillX}
          y={(height - pillHeight) / 2}
          width={pillWidth}
          height={pillHeight}
          fill={element.fill || 'rgba(15, 23, 42, 0.88)'}
          stroke={accent}
          strokeWidth={1.2}
          cornerRadius={element.corner_radius ?? 16}
          shadowColor="rgba(0,0,0,0.3)"
          shadowBlur={8}
        />
        <Text
          x={pillX + 10}
          y={(height - pillHeight) / 2}
          width={Math.max(40, pillWidth - 20)}
          height={pillHeight}
          text={element.text || '卖点说明'}
          fontSize={element.font_size || 13}
          fontFamily={element.font_family || '"PingFang SC", "Inter", sans-serif'}
          fontStyle={(element.font_weight ?? 600) >= 600 ? 'bold' : 'normal'}
          fill={element.text_color || '#F8FAFC'}
          align="center"
          verticalAlign="middle"
        />
      </Group>
    );
  }

  // --- Shapes & Decorative Overlays ---
  const variant = element.shape_variant || 'rect';

  if (variant === 'gradient_bar') {
    const baseHex = element.fill || '#090A0D';
    return (
      <Group
        ref={(node) => registerRef(element.id, node)}
        {...commonGroupProps}
        width={width}
        height={height}
      >
        <Rect
          width={width}
          height={height}
          fillLinearGradientStartPoint={{ x: 0, y: 0 }}
          fillLinearGradientEndPoint={{ x: 0, y: height }}
          fillLinearGradientColorStops={[0, 'rgba(9,10,13,0)', 0.45, `${baseHex}BB`, 1, baseHex]}
          cornerRadius={element.corner_radius ?? 0}
        />
      </Group>
    );
  }

  if (variant === 'starburst') {
    const outerRadius = Math.min(width, height) / 2;
    return (
      <Group
        ref={(node) => registerRef(element.id, node)}
        {...commonGroupProps}
        width={width}
        height={height}
      >
        <Star
          x={width / 2}
          y={height / 2}
          numPoints={12}
          innerRadius={outerRadius * 0.72}
          outerRadius={outerRadius}
          fill={element.fill || '#2563EB'}
          stroke={element.stroke && element.stroke !== 'transparent' ? element.stroke : undefined}
          strokeWidth={element.stroke_width || 1.5}
          shadowColor="rgba(0,0,0,0.32)"
          shadowBlur={8}
        />
        {element.text && (
          <Text
            x={8}
            y={8}
            width={Math.max(16, width - 16)}
            height={Math.max(16, height - 16)}
            text={element.text}
            fontSize={element.font_size || 16}
            fontStyle="bold"
            fill={element.text_color || '#FFFFFF'}
            align="center"
            verticalAlign="middle"
          />
        )}
      </Group>
    );
  }

  if (variant === 'circle') {
    const radius = Math.min(width, height) / 2;
    return (
      <Group
        ref={(node) => registerRef(element.id, node)}
        {...commonGroupProps}
        width={width}
        height={height}
      >
        <Circle
          x={width / 2}
          y={height / 2}
          radius={radius}
          fill={element.fill || '#0EA5E9'}
          stroke={element.stroke && element.stroke !== 'transparent' ? element.stroke : undefined}
          strokeWidth={element.stroke_width || 1.5}
          shadowColor="rgba(0,0,0,0.28)"
          shadowBlur={8}
        />
        {element.text && (
          <Text
            x={8}
            y={8}
            width={Math.max(16, width - 16)}
            height={Math.max(16, height - 16)}
            text={element.text}
            fontSize={element.font_size || 15}
            fontStyle="bold"
            fill={element.text_color || '#FFFFFF'}
            align="center"
            verticalAlign="middle"
          />
        )}
      </Group>
    );
  }

  return (
    <Group
      ref={(node) => registerRef(element.id, node)}
      {...commonGroupProps}
      width={width}
      height={height}
    >
      <Rect
        width={width}
        height={height}
        fill={element.fill || '#0F172A'}
        stroke={element.stroke && element.stroke !== 'transparent' ? element.stroke : undefined}
        strokeWidth={element.stroke_width || 0}
        cornerRadius={
          variant === 'pill' ? height / 2 : element.corner_radius ?? 12
        }
      />
      {element.text && variant !== 'line' && (
        <Text
          x={10}
          y={6}
          width={Math.max(16, width - 20)}
          height={Math.max(16, height - 12)}
          text={element.text}
          fontSize={element.font_size || 14}
          fontStyle={(element.font_weight ?? 600) >= 600 ? 'bold' : 'normal'}
          fill={element.text_color || '#F8FAFC'}
          align="center"
          verticalAlign="middle"
        />
      )}
    </Group>
  );
}
