import type { GridFootprint, PhysicalPallet } from "./types";
import type { BayId } from "./types";

//adjust gird size for each bay based on real-world dimensions and layout
export const CELL_WIDTH = 70;
export const CELL_HEIGHT = 60;
const OVERLAP_EPSILON = 1e-9;

export interface GridDimensions {
  columns: number;
  rows: number;
}

//adjust bay sizes based on real-world dimensions and layout
export const BAY_GRID_SIZES: Record<BayId, GridDimensions> = {
  bay1: { columns: 30, rows: 35 },
  bay2: { columns: 30, rows: 35 },
  bay3: { columns: 30, rows: 35 },
  bay4: { columns: 30, rows: 35 },
  bay5: { columns: 30, rows: 35 },
};

export function getBayGridSize(bayId: BayId) {
  return BAY_GRID_SIZES[bayId];
}

export interface CanvasSize {
  width: number;
  height: number;
}

export interface ShelfCellPosition {
  id: string;
  level: number;
  cellColumn: number;
  cellRow: number;
}

export function mapShelfContentsToFootprint(
  contents: readonly Pick<PhysicalPallet, "id" | "level" | "cellColumn" | "cellRow">[],
  oldWidth: number,
  oldHeight: number,
  newWidth: number,
  newHeight: number,
  quarterTurns = 0,
): ShelfCellPosition[] | null {
  if (
    ![oldWidth, oldHeight, newWidth, newHeight].every(Number.isInteger) ||
    oldWidth < 1 || oldHeight < 1 || newWidth < 1 || newHeight < 1
  ) return null;

  const turns = ((quarterTurns % 4) + 4) % 4;
  const occupiedByLevel = new Map<number, Set<string>>();
  const positions: ShelfCellPosition[] = [];

  const orderedContents = [...contents].sort((a, b) =>
    (a.level ?? 1) - (b.level ?? 1) ||
    (a.cellRow ?? 0) - (b.cellRow ?? 0) ||
    (a.cellColumn ?? 0) - (b.cellColumn ?? 0) ||
    a.id.localeCompare(b.id)
  );

  for (const pallet of orderedContents) {
    const oldColumn = pallet.cellColumn;
    const oldRow = pallet.cellRow;
    if (
      typeof oldColumn !== "number" || typeof oldRow !== "number" ||
      !Number.isInteger(oldColumn) || !Number.isInteger(oldRow) ||
      oldColumn < 0 || oldColumn >= oldWidth ||
      oldRow < 0 || oldRow >= oldHeight
    ) return null;

    let column = oldColumn;
    let row = oldRow;
    if (turns === 1) {
      column = oldHeight - 1 - oldRow;
      row = oldColumn;
    } else if (turns === 2) {
      column = oldWidth - 1 - oldColumn;
      row = oldHeight - 1 - oldRow;
    } else if (turns === 3) {
      column = oldRow;
      row = oldWidth - 1 - oldColumn;
    }

    column = Math.min(newWidth - 1, column);
    row = Math.min(newHeight - 1, row);
    const level = pallet.level ?? 1;
    let levelCells = occupiedByLevel.get(level);
    if (!levelCells) {
      levelCells = new Set();
      occupiedByLevel.set(level, levelCells);
    }

    if (levelCells.has(`${column},${row}`)) {
      let nearest: { column: number; row: number; distance: number } | null = null;
      for (let candidateRow = 0; candidateRow < newHeight; candidateRow += 1) {
        for (let candidateColumn = 0; candidateColumn < newWidth; candidateColumn += 1) {
          if (levelCells.has(`${candidateColumn},${candidateRow}`)) continue;
          const distance = (candidateColumn - column) ** 2 + (candidateRow - row) ** 2;
          if (!nearest || distance < nearest.distance) {
            nearest = { column: candidateColumn, row: candidateRow, distance };
          }
        }
      }
      if (!nearest) return null;
      column = nearest.column;
      row = nearest.row;
    }

    levelCells.add(`${column},${row}`);
    positions.push({ id: pallet.id, level, cellColumn: column, cellRow: row });
  }

  return positions;
}

export function getGridMetrics({ width, height }: CanvasSize, bayId: BayId) {
  if (width <= 0 || height <= 0) return null;

  const { columns, rows } = getBayGridSize(bayId);

  return {
    columns,
    rows,
    cellWidth: width / columns,
    cellHeight: height / rows,
  };
}

export function getPositionForFootprint(
  slots: PhysicalPallet[],
  bayId: BayId,
  footprint: GridFootprint,
  excludedSlotId?: string,
): { xPos: number; yPos: number } | null {
  const { columns, rows } = getBayGridSize(bayId);
  const { column, row, widthCells, heightCells } = footprint;
  if (
    !Number.isInteger(column) || !Number.isInteger(row) ||
    !Number.isInteger(widthCells) || !Number.isInteger(heightCells) ||
    widthCells < 1 || heightCells < 1 || column < 0 || row < 0 ||
    column + widthCells > columns || row + heightCells > rows
  ) return null;

  const centerColumn = column + widthCells / 2;
  const centerRow = row + heightCells / 2;
  const overlapsSlot = slots.some((slot) => {
    if (slot.id === excludedSlotId || slot.itemType === "wall") return false;
    const slotCenterColumn = (slot.xPos / 100) * columns;
    const slotCenterRow = (slot.yPos / 100) * rows;
    return Math.abs(centerColumn - slotCenterColumn) < (widthCells + slot.widthCells) / 2 - OVERLAP_EPSILON &&
      Math.abs(centerRow - slotCenterRow) < (heightCells + slot.heightCells) / 2 - OVERLAP_EPSILON;
  });
  if (overlapsSlot) return null;

  return {
    xPos: (centerColumn / columns) * 100,
    yPos: (centerRow / rows) * 100,
  };
}

export function getWallPositionForFootprint(
  bayId: BayId,
  footprint: GridFootprint,
): { xPos: number; yPos: number } | null {
  const { columns, rows } = getBayGridSize(bayId);
  const { column, row, widthCells, heightCells } = footprint;
  if (
    !Number.isInteger(column) || !Number.isInteger(row) ||
    !Number.isInteger(widthCells) || !Number.isInteger(heightCells) ||
    widthCells < 1 || heightCells < 1 || column < 0 || row < 0 ||
    column + widthCells > columns || row + heightCells > rows
  ) return null;

  const isHorizontal = footprint.wallOrientation
    ? footprint.wallOrientation === "horizontal"
    : widthCells > heightCells;
  return isHorizontal
    ? {
        xPos: ((column + widthCells / 2) / columns) * 100,
        yPos: (row / rows) * 100,
      }
    : {
        xPos: (column / columns) * 100,
        yPos: ((row + heightCells / 2) / rows) * 100,
      };
}

export function findNearestOpenPosition(
  slots: PhysicalPallet[],
  canvasSize: CanvasSize,
  bayId: BayId,
  requestedX: number,
  requestedY: number,
  excludedSlotId?: string,
  footprint: Pick<PhysicalPallet, "widthCells" | "heightCells"> = { widthCells: 1, heightCells: 1 }
) {
  const grid = getGridMetrics(canvasSize, bayId);
  if (!grid) return null;

  const requestedXPx = (requestedX / 100) * canvasSize.width;
  const requestedYPx = (requestedY / 100) * canvasSize.height;
  let nearestPosition: { xPos: number; yPos: number } | null = null;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (let row = 0; row <= grid.rows - footprint.heightCells; row += 1) {
    for (let column = 0; column <= grid.columns - footprint.widthCells; column += 1) {
      const centerColumn = column + footprint.widthCells / 2;
      const centerRow = row + footprint.heightCells / 2;
      const x = centerColumn * grid.cellWidth;
      const y = centerRow * grid.cellHeight;
      const overlapsSlot = slots.some((slot) => {
        if (slot.id === excludedSlotId || slot.itemType === "wall") return false;

        const slotX = (slot.xPos / 100) * grid.columns;
        const slotY = (slot.yPos / 100) * grid.rows;
        return Math.abs(centerColumn - slotX) < (footprint.widthCells + slot.widthCells) / 2 - OVERLAP_EPSILON &&
          Math.abs(centerRow - slotY) < (footprint.heightCells + slot.heightCells) / 2 - OVERLAP_EPSILON;
      });

      if (overlapsSlot) continue;

      const distance = (x - requestedXPx) ** 2 + (y - requestedYPx) ** 2;
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearestPosition = {
          xPos: (x / canvasSize.width) * 100,
          yPos: (y / canvasSize.height) * 100,
        };
      }
    }
  }

  return nearestPosition;
}

export function findNearestWallPosition(
  canvasSize: CanvasSize,
  bayId: BayId,
  requestedX: number,
  requestedY: number,
  footprint: Pick<PhysicalPallet, "widthCells" | "heightCells" | "wallOrientation">,
) {
  const grid = getGridMetrics(canvasSize, bayId);
  if (!grid) return null;

  const isHorizontal = footprint.wallOrientation
    ? footprint.wallOrientation === "horizontal"
    : footprint.widthCells > footprint.heightCells;
  if (isHorizontal) {
    const row = Math.max(0, Math.min(grid.rows, Math.round(requestedY / 100 * grid.rows)));
    const column = Math.max(
      0,
      Math.min(
        grid.columns - footprint.widthCells,
        Math.round(requestedX / 100 * grid.columns - footprint.widthCells / 2),
      ),
    );
    return {
      xPos: ((column + footprint.widthCells / 2) / grid.columns) * 100,
      yPos: (row / grid.rows) * 100,
    };
  }

  const column = Math.max(0, Math.min(grid.columns, Math.round(requestedX / 100 * grid.columns)));
  const row = Math.max(
    0,
    Math.min(
      grid.rows - footprint.heightCells,
      Math.round(requestedY / 100 * grid.rows - footprint.heightCells / 2),
    ),
  );
  return {
    xPos: (column / grid.columns) * 100,
    yPos: ((row + footprint.heightCells / 2) / grid.rows) * 100,
  };
}

export function wallsOverlapCollinearly(
  first: Pick<PhysicalPallet, "xPos" | "yPos" | "widthCells" | "heightCells" | "wallOrientation">,
  second: Pick<PhysicalPallet, "xPos" | "yPos" | "widthCells" | "heightCells" | "wallOrientation">,
  bayId: BayId,
) {
  const { columns, rows } = getBayGridSize(bayId);
  const firstHorizontal = first.wallOrientation
    ? first.wallOrientation === "horizontal"
    : first.widthCells > first.heightCells;
  const secondHorizontal = second.wallOrientation
    ? second.wallOrientation === "horizontal"
    : second.widthCells > second.heightCells;

  const firstX = first.xPos / 100 * columns;
  const firstY = first.yPos / 100 * rows;
  const secondX = second.xPos / 100 * columns;
  const secondY = second.yPos / 100 * rows;

  if (firstHorizontal !== secondHorizontal) return false;

  if (firstHorizontal) {
    const firstStart = firstX - first.widthCells / 2;
    const firstEnd = firstX + first.widthCells / 2;
    const secondStart = secondX - second.widthCells / 2;
    const secondEnd = secondX + second.widthCells / 2;
    return Math.abs(firstY - secondY) < OVERLAP_EPSILON &&
      Math.max(firstStart, secondStart) < Math.min(firstEnd, secondEnd) - OVERLAP_EPSILON;
  }

  const firstStart = firstY - first.heightCells / 2;
  const firstEnd = firstY + first.heightCells / 2;
  const secondStart = secondY - second.heightCells / 2;
  const secondEnd = secondY + second.heightCells / 2;
  return Math.abs(firstX - secondX) < OVERLAP_EPSILON &&
    Math.max(firstStart, secondStart) < Math.min(firstEnd, secondEnd) - OVERLAP_EPSILON;
}

export function stopWallAtCollision(
  startColumn: number,
  startRow: number,
  targetColumn: number,
  targetRow: number,
  orientation: "horizontal" | "vertical",
  walls: PhysicalPallet[],
  bayId: BayId,
) {
  const { columns, rows } = getBayGridSize(bayId);
  const direction = orientation === "horizontal"
    ? Math.sign(targetColumn - startColumn)
    : Math.sign(targetRow - startRow);
  const distance = orientation === "horizontal"
    ? Math.abs(targetColumn - startColumn)
    : Math.abs(targetRow - startRow);

  let lastColumn = startColumn;
  let lastRow = startRow;
  for (let step = 1; step <= distance; step += 1) {
    const column = orientation === "horizontal" ? startColumn + direction * step : startColumn;
    const row = orientation === "vertical" ? startRow + direction * step : startRow;
    const widthCells = orientation === "horizontal" ? step + 1 : 1;
    const heightCells = orientation === "vertical" ? step + 1 : 1;
    const xPos = orientation === "horizontal"
      ? ((startColumn + column + 1) / 2 / columns) * 100
      : (column / columns) * 100;
    const yPos = orientation === "horizontal"
      ? (row / rows) * 100
      : ((startRow + row + 1) / 2 / rows) * 100;
    const candidate = {
      xPos,
      yPos,
      widthCells,
      heightCells,
      wallOrientation: orientation,
    };
    const collides = walls.some((wall) =>
      wall.itemType === "wall" && wallsOverlapCollinearly(candidate, wall, bayId)
    );
    if (collides) break;
    lastColumn = column;
    lastRow = row;
  }

  return {
    column: orientation === "horizontal" ? Math.min(startColumn, lastColumn) : startColumn,
    row: orientation === "vertical" ? Math.min(startRow, lastRow) : startRow,
    widthCells: orientation === "horizontal" ? Math.abs(lastColumn - startColumn) + 1 : 1,
    heightCells: orientation === "vertical" ? Math.abs(lastRow - startRow) + 1 : 1,
    wallOrientation: orientation,
  };
}