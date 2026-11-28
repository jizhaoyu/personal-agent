export interface AlignmentCanvasOptions {
  brandTitle?: string;
  brandSub: string;
  bodyText: string;
  footerText: string;
  sourceElement?: HTMLElement | null;
  width?: number;
  scale?: number;
}

const DEFAULT_FONT = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif';

/**
 * Wrap multiline text to fit maxWidth, handling CJK characters, space-separated
 * words, and unbroken long tokens cleanly without html2canvas DOM rasterization.
 */
export function wrapCanvasLines(
  measureWidth: (text: string) => number,
  text: string,
  maxWidth: number,
): string[] {
  const safeMax = Math.max(80, maxWidth);
  const paragraphs = text.replace(/\r\n/g, '\n').split('\n');
  const lines: string[] = [];

  for (const paragraph of paragraphs) {
    if (!paragraph) {
      lines.push('');
      continue;
    }

    let current = '';
    const tokens = paragraph.match(/(\s+|\S)/g) || [paragraph];

    for (const token of tokens) {
      const candidate = current + token;
      if (current && measureWidth(candidate) > safeMax) {
        lines.push(current.trimEnd());
        current = token.trimStart();
      } else {
        current = candidate;
      }
    }

    if (current || paragraph.trim() === '') {
      lines.push(current.trimEnd());
    }
  }

  return lines.length > 0 ? lines : [''];
}

function readPalette(sourceElement?: HTMLElement | null) {
  const fallback = {
    background: '#FFFEFA',
    border: '#D7DFD5',
    rule: '#B5CCC1',
    inkPrimary: '#1C2A22',
    inkMuted: '#55645A',
    accent: '#12624F',
    fontSans: DEFAULT_FONT,
  };

  if (!sourceElement || typeof window === 'undefined' || typeof window.getComputedStyle !== 'function') {
    return fallback;
  }

  const styles = window.getComputedStyle(sourceElement);
  const cssVar = (name: string, defaultVal: string) => styles.getPropertyValue(name).trim() || defaultVal;

  return {
    background: cssVar('--surface-card', fallback.background),
    border: cssVar('--line-hairline', fallback.border),
    rule: cssVar('--accent-border', fallback.rule),
    inkPrimary: cssVar('--ink-primary', fallback.inkPrimary),
    inkMuted: cssVar('--ink-muted', fallback.inkMuted),
    accent: cssVar('--accent-primary', fallback.accent),
    fontSans: cssVar('--font-sans', fallback.fontSans),
  };
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/**
 * Render the alignment paper card onto a HiDPI native 2D canvas and return a PNG data URL.
 */
export async function renderAlignmentCardPng(options: AlignmentCanvasOptions): Promise<string> {
  if (typeof document === 'undefined') {
    throw new Error('Preview unavailable');
  }

  const width = options.width ?? 600;
  const scale = options.scale ?? 2;
  const padX = 28;
  const padY = 26;
  const contentWidth = width - padX * 2;
  const brandTitle = options.brandTitle ?? 'LOOMA';
  const palette = readPalette(options.sourceElement);

  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');
  if (!measureCtx) {
    throw new Error('Canvas 2D context unavailable');
  }

  const bodyFont = `400 13.5px ${palette.fontSans}`;
  measureCtx.font = bodyFont;
  const wrappedBody = wrapCanvasLines(
    line => measureCtx.measureText(line).width,
    options.bodyText,
    contentWidth,
  );

  const headerHeight = 24;
  const ruleTopGap = 12;
  const ruleHeight = 2;
  const bodyTopGap = 20;
  const bodyLineHeight = 25;
  const footerTopGap = 22;
  const footerHeight = 24;
  const bodyHeight = Math.max(bodyLineHeight, wrappedBody.length * bodyLineHeight);
  const totalHeight = Math.ceil(
    padY + headerHeight + ruleTopGap + ruleHeight + bodyTopGap + bodyHeight + footerTopGap + footerHeight + padY,
  );

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(totalHeight * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable');
  }

  ctx.scale(scale, scale);

  // Solid paper backdrop avoids transparent PNG corners in gallery viewers.
  ctx.fillStyle = palette.background;
  ctx.fillRect(0, 0, width, totalHeight);

  drawRoundedRect(ctx, 0.5, 0.5, width - 1, totalHeight - 1, 8);
  ctx.fillStyle = palette.background;
  ctx.fill();
  ctx.strokeStyle = palette.border;
  ctx.lineWidth = 1;
  ctx.stroke();

  let cursorY = padY;
  ctx.textBaseline = 'top';

  ctx.font = `700 13px ${palette.fontSans}`;
  ctx.fillStyle = palette.accent;
  ctx.fillText(brandTitle, padX, cursorY + 2);
  const brandWidth = ctx.measureText(brandTitle).width;

  ctx.font = `500 12px ${palette.fontSans}`;
  ctx.fillStyle = palette.inkMuted;
  ctx.fillText(options.brandSub, padX + brandWidth + 10, cursorY + 3);

  cursorY += headerHeight + ruleTopGap;
  ctx.fillStyle = palette.rule;
  ctx.fillRect(padX, cursorY, contentWidth, ruleHeight);

  cursorY += ruleHeight + bodyTopGap;
  ctx.font = bodyFont;
  ctx.fillStyle = palette.inkPrimary;
  for (const line of wrappedBody) {
    if (line) {
      ctx.fillText(line, padX, cursorY);
    }
    cursorY += bodyLineHeight;
  }

  cursorY += footerTopGap;
  ctx.fillStyle = palette.border;
  ctx.fillRect(padX, cursorY - 10, contentWidth, 1);

  ctx.font = `500 11.5px ${palette.fontSans}`;
  ctx.fillStyle = palette.inkMuted;
  ctx.fillText(options.footerText, padX, cursorY);

  return canvas.toDataURL('image/png');
}
