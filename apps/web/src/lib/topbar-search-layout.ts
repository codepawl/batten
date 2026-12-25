export interface CenteredSearchLayoutInput {
  headerWidth: number;
  leftControlsRight: number;
  rightControlsLeft: number;
  centerPaneLeft: number;
  centerPaneWidth: number;
  maxWidth?: number;
  minPreferredWidth?: number;
  controlGap?: number;
  paneInset?: number;
}

export interface CenteredSearchLayout {
  left: number;
  width: number;
}

export function computeCenteredSearchLayout(
  input: CenteredSearchLayoutInput,
): CenteredSearchLayout | null {
  const maxWidth = input.maxWidth ?? 470;
  const minPreferredWidth = input.minPreferredWidth ?? 280;
  const controlGap = input.controlGap ?? 16;
  const paneInset = input.paneInset ?? 16;

  const safeLeft = Math.max(0, input.leftControlsRight + controlGap);
  const safeRight = Math.min(input.headerWidth, input.rightControlsLeft - controlGap);
  const safeWidth = Math.floor(safeRight - safeLeft);

  if (safeWidth < 120 || input.centerPaneWidth <= 0) {
    return null;
  }

  const idealCenterX = input.centerPaneLeft + input.centerPaneWidth / 2;
  const paneMaxWidth = Math.max(160, Math.floor(input.centerPaneWidth - paneInset * 2));
  const targetMaxWidth = Math.min(maxWidth, paneMaxWidth, safeWidth);
  const symmetricMaxWidth = Math.floor(
    2 * Math.min(idealCenterX - safeLeft, safeRight - idealCenterX),
  );

  if (symmetricMaxWidth >= Math.min(minPreferredWidth, targetMaxWidth)) {
    const width = Math.max(120, Math.min(targetMaxWidth, symmetricMaxWidth));
    const left = Math.round(idealCenterX - width / 2);
    return { left, width };
  }

  const width = Math.max(
    120,
    Math.min(targetMaxWidth, Math.max(minPreferredWidth, symmetricMaxWidth)),
  );
  const clampedWidth = Math.min(width, safeWidth);
  const rawLeft = idealCenterX - clampedWidth / 2;
  const left = Math.round(Math.max(safeLeft, Math.min(safeRight - clampedWidth, rawLeft)));
  return { left, width: clampedWidth };
}
