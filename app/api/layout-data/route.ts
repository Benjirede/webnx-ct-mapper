export const dynamic = "force-dynamic";

import { cookies } from "next/headers";
import { verifySession } from "@/app/lib/auth";
import { NextResponse } from "next/server";
import db from "@/app/lib/db";
import {
  getBayGridSize,
  mapShelfContentsToFootprint,
  type ShelfCellPosition,
} from "@/app/components/floor-grid/layoutPositions";
import {
  DEFAULT_LEVEL,
  LEVEL_OPTIONS,
  hasLevels,
  isPalletStatus,
  isBayId,
  isFloorItemType,
  MAX_ITEM_ID_LENGTH,
  MAX_NOTES_LENGTH,
  MAX_PROJECT_NAME_LENGTH,
} from "@/app/components/floor-grid/types";

/**
 * Shelf support: adds the columns below to existing databases the first time this route loads.
 *   levels                       -> shelves/racks: how many levels they have
 *   parent_id/level/cell_column/cell_row -> stored pallets: which shelf, level and cell they sit in
 */
function ensureShelfColumns() {
  try {
    const existing = new Set(
      (db.prepare("PRAGMA table_info(pallet_slots)").all() as { name: string }[]).map((column) => column.name)
    );
    const wanted: [string, string][] = [
      ["levels", "INTEGER"],
      ["parent_id", "TEXT"],
      ["level", "INTEGER"],
      ["cell_column", "INTEGER"],
      ["cell_row", "INTEGER"],
      ["status", "TEXT NOT NULL DEFAULT 'empty'"],
    ];
    for (const [name, type] of wanted) {
      if (!existing.has(name)) db.exec(`ALTER TABLE pallet_slots ADD COLUMN ${name} ${type}`);
    }
  } catch (error) {
    console.error("Unable to add shelf columns", error);
  }
}
ensureShelfColumns();

const isPercent = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;

/**
 * FETCH STATE CONTRACT ENGINE
 */
export async function GET() {
  try {
    const slots = db.prepare('SELECT * FROM pallet_slots ORDER BY id ASC').all() as any[];
    const formattedSlots = slots.map((slot) => ({
      id: slot.id,
      bayId: slot.bay_id || "bay1",
      itemType: slot.item_type || "pallet",
      isOccupied: slot.is_occupied === 1,
      projectId: slot.project_id || "",
      notes: slot.notes || "",
      status: slot.status || "empty",
      xPos: slot.x_pos,
      yPos: slot.y_pos,
      widthCells: slot.width_cells ?? 1,
      heightCells: slot.height_cells ?? 1,
      ...(slot.wall_orientation ? { wallOrientation: slot.wall_orientation } : {}),
      version: slot.version,
      occupiedSince: slot.occupied_since,
      updatedAt: slot.updated_at,
      ...(slot.levels != null ? { levels: slot.levels } : {}),
      ...(slot.parent_id
        ? {
            parentId: slot.parent_id,
            level: slot.level ?? 1,
            cellColumn: slot.cell_column ?? 0,
            cellRow: slot.cell_row ?? 0,
          }
        : {}),
    }));
    return NextResponse.json(formattedSlots);
  } catch (error) {
    return NextResponse.json({ error: "Read operations fault" }, { status: 500 });
  }
}

/**
 * MASTER MUTATION ENTRY POINT
 */
export async function POST(request: Request) {
  try {
    const body = await request.json();
    const systemTime = new Date().toISOString();
    const cookieStore = await cookies();
    const token = cookieStore.get("webnx_session")?.value;
    const session = await verifySession(token);
    const actor = session?.username || request.headers.get("x-user-name") || "system";

    // ------------------------------------------------------------------------
    // SUB-ROUTING INTENT A: ATOMIC SINGLE-TRANSACTION PALLET MOVEMENT
    // ------------------------------------------------------------------------
    if (body.action === "move_pallet") {
      if (
        typeof body.sourceId !== "string" ||
        typeof body.targetId !== "string" ||
        body.sourceId.trim().length > MAX_ITEM_ID_LENGTH ||
        body.targetId.trim().length > MAX_ITEM_ID_LENGTH
      ) {
        return NextResponse.json({ error: "Source and target IDs must be 10 characters or fewer" }, { status: 400 });
      }
      const sourceId = body.sourceId.trim().toUpperCase();
      const targetId = body.targetId.trim().toUpperCase();

      if (!sourceId || !targetId) {
        return NextResponse.json({ error: "Source and Target fields are required" }, { status: 400 });
      }

      // Step 1: Record lookup validation checks synchronously OUTSIDE the transaction wrapper
      const source = db.prepare('SELECT * FROM pallet_slots WHERE id = ?').get(sourceId) as any;
      const target = db.prepare('SELECT * FROM pallet_slots WHERE id = ?').get(targetId) as any;

      if (!source || !target) {
        return NextResponse.json({ error: "One or both layout location target bounds missing" }, { status: 404 });
      }
      if (source.is_occupied === 0 || source.is_occupied === false) {
        return NextResponse.json({ error: "Origin empty" }, { status: 400 });
      }
      if (target.is_occupied === 1 || target.is_occupied === true) {
        return NextResponse.json({ error: "Destination blocked" }, { status: 400 });
      }
      const sourceStatus = source.status || "empty";

      // Safeguard fallback layer for unseeded item types
      const sourceItem = source.itemType || source.item_type || "pallet";
      const targetItem = target.itemType || target.item_type || "pallet";

      if (sourceItem !== "pallet" || targetItem !== "pallet") {
        return NextResponse.json({ error: "Inventory can only move between pallet items" }, { status: 400 });
      }

      // Step 2: Execute database mutations against the exact snake_case database table structures
      try {
        db.transaction(() => {
          // Clear source slot parameters using exact database snake_case columns
          db.prepare("UPDATE pallet_slots SET is_occupied = 0, project_id = '', notes = '', status = 'empty', occupied_since = NULL, version = version + 1, updated_at = ? WHERE id = ?")
            .run(systemTime, sourceId);
            
          // Populate target slot parameters with source history data using exact database snake_case columns
          db.prepare('UPDATE pallet_slots SET is_occupied = 1, project_id = ?, notes = ?, status = ?, occupied_since = ?, version = version + 1, updated_at = ? WHERE id = ?')
            .run(source.project_id, source.notes, sourceStatus, source.occupied_since || systemTime, systemTime, targetId);
            
          // FIXED: Wrapped the SQL query in double-quotes so internal text values use standard single-quotes
          db.prepare("INSERT INTO audit_log (pallet_id, action_type, old_value, new_value, username, timestamp) VALUES (?, 'MOVED_PALLET', ?, ?, ?, ?)")
            .run(
              sourceId, 
              JSON.stringify({ projectId: source.project_id, notes: source.notes }), 
              JSON.stringify({ movedTo: targetId }), 
              actor,
              systemTime
            );

        })();

        return NextResponse.json({
          success: true,
          sourceVersion: (source.version ?? 0) + 1,
          targetVersion: (target.version ?? 0) + 1,
        });
      } catch (txError: any) {
        return NextResponse.json({ error: txError.message }, { status: 500 });
      }
    }

    // ------------------------------------------------------------------------
    // CONCURRENCY & AUTH SECURITY PRE-FLIGHT VERIFICATIONS
    // ------------------------------------------------------------------------
    if (typeof body.id !== "string") {
      return NextResponse.json({ error: "A valid item ID is required" }, { status: 400 });
    }
    const targetId = body.id.trim().toUpperCase();
    if (!targetId) return NextResponse.json({ error: "Missing identity context code: 'id'" }, { status: 400 });
    if (
      (body.action === "create" || body.action === "rename") &&
      targetId.length > MAX_ITEM_ID_LENGTH
    ) {
      return NextResponse.json({ error: "Item IDs must be 10 characters or fewer" }, { status: 400 });
    }

    const oldRow = db.prepare('SELECT * FROM pallet_slots WHERE id = ?').get(targetId) as any;

    if (body.action === "create" && oldRow) {
      return NextResponse.json({ error: "Zone identifier active" }, { status: 409 });
    }

    if (body.action !== "create" && oldRow && typeof body.version === "number") {
      if (oldRow.version !== body.version) {
        return NextResponse.json({ error: "Conflict: Outdated layout cache tracker state", currentVersion: oldRow.version }, { status: 409 });
      }
    }

    // ------------------------------------------------------------------------
    // SUB-ROUTING INTENT B: BLUEPRINT CREATION / RENAME (GUARDED)
    // ------------------------------------------------------------------------
    if (body.action === "create" || body.action === "rename") {
      const x = body.xPos ?? 50.0;
      const y = body.yPos ?? 50.0;
      const assignedBay = body.bayId || "bay1";
      const itemType = body.itemType || "pallet";
      const widthCells = body.widthCells ?? 1;
      const heightCells = body.heightCells ?? 1;
      const wallOrientation = body.wallOrientation;
      if (
        itemType === "wall" &&
        wallOrientation !== "horizontal" &&
        wallOrientation !== "vertical"
      ) {
        return NextResponse.json({ error: "A wall orientation is required" }, { status: 400 });
      }
      if (itemType === "wall" && widthCells > 1 && heightCells > 1) {
        return NextResponse.json({ error: "Walls must be one grid cell thick" }, { status: 400 });
      }
      if (!isBayId(assignedBay)) return NextResponse.json({ error: "Invalid bay" }, { status: 400 });
      if (!isFloorItemType(itemType)) return NextResponse.json({ error: "Invalid floor item type" }, { status: 400 });
      const bayGridSize = getBayGridSize(assignedBay);
      if (itemType === "wall" && isPercent(x) && isPercent(y)) {
        const existingWalls = db.prepare(
          'SELECT x_pos, y_pos, width_cells, height_cells, wall_orientation FROM pallet_slots WHERE bay_id = ? AND item_type = ?'
        ).all(assignedBay, "wall") as Array<{
          x_pos: number;
          y_pos: number;
          width_cells: number;
          height_cells: number;
          wall_orientation: "horizontal" | "vertical" | null;
        }>;
        const wallColumn = x / 100 * bayGridSize.columns;
        const wallRow = y / 100 * bayGridSize.rows;
        const isHorizontal = wallOrientation === "horizontal";
        const overlapsWall = existingWalls.some((wall) => {
          const wallX = wall.x_pos / 100 * bayGridSize.columns;
          const wallY = wall.y_pos / 100 * bayGridSize.rows;
          const wallHorizontal = wall.wall_orientation
            ? wall.wall_orientation === "horizontal"
            : wall.width_cells > wall.height_cells;
          if (isHorizontal !== wallHorizontal) return false;
          if (isHorizontal) {
            return Math.abs(wallRow - wallY) < 1e-9 &&
              Math.max(wallColumn - widthCells / 2, wallX - wall.width_cells / 2) <
                Math.min(wallColumn + widthCells / 2, wallX + wall.width_cells / 2) - 1e-9;
          }
          return Math.abs(wallColumn - wallX) < 1e-9 &&
            Math.max(wallRow - heightCells / 2, wallY - wall.height_cells / 2) <
              Math.min(wallRow + heightCells / 2, wallY + wall.height_cells / 2) - 1e-9;
        });
        if (overlapsWall) {
          return NextResponse.json({ error: "Walls cannot overlap another wall" }, { status: 409 });
        }
      }
      if (
        !Number.isInteger(widthCells) || !Number.isInteger(heightCells) ||
        widthCells < 1 || widthCells > bayGridSize.columns ||
        heightCells < 1 || heightCells > bayGridSize.rows
      ) {
        return NextResponse.json({ error: "Invalid pallet footprint" }, { status: 400 });
      }

      if (body.oldId) {
        const oldZoneId = body.oldId.trim().toUpperCase();
        const renameResult = db.transaction(() => {
          const originalRecord = db.prepare('SELECT * FROM pallet_slots WHERE id = ?').get(oldZoneId) as any;
          if (!originalRecord) return { status: 404, error: "Original slot layout definition missing" };

          if (oldZoneId !== targetId) {
            const blockCheck = db.prepare('SELECT 1 FROM pallet_slots WHERE id = ?').get(targetId);
            if (blockCheck) return { status: 409, error: "Identifier tag collision encountered" };
          }

          db.prepare('DELETE FROM pallet_slots WHERE id = ?').run(oldZoneId);
          db.prepare('INSERT INTO pallet_slots (id, bay_id, item_type, is_occupied, project_id, notes, status, x_pos, y_pos, version, width_cells, height_cells, occupied_since, updated_at, levels, parent_id, level, cell_column, cell_row, wall_orientation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .run(
              targetId, originalRecord.bay_id, originalRecord.item_type || "pallet", originalRecord.is_occupied,
              originalRecord.project_id || "", originalRecord.notes || "", originalRecord.status || "empty", x, y, (originalRecord.version || 1) + 1,
              originalRecord.width_cells || 1, originalRecord.height_cells || 1, originalRecord.occupied_since, systemTime,
              originalRecord.levels ?? null, originalRecord.parent_id ?? null, originalRecord.level ?? null,
              originalRecord.cell_column ?? null, originalRecord.cell_row ?? null, originalRecord.wall_orientation ?? null
            );

          // A renamed shelf keeps its stored pallets.
          if (oldZoneId !== targetId) {
            db.prepare('UPDATE pallet_slots SET parent_id = ? WHERE parent_id = ?').run(targetId, oldZoneId);
          }

          db.prepare("INSERT INTO audit_log (pallet_id, action_type, old_value, new_value, username, timestamp) VALUES (?, 'RENAMED', ?, ?, ?, ?)")
            .run(targetId, JSON.stringify({ id: oldZoneId }), JSON.stringify({ id: targetId }), actor, systemTime);

          return { status: 200 };
        })();

        if (renameResult.status !== 200) return NextResponse.json({ error: renameResult.error }, { status: renameResult.status });
        return NextResponse.json({ success: true });
      }

      let levels: number | null = null;
      if (hasLevels(itemType)) {
        const requestedLevels = body.levels ?? DEFAULT_LEVEL;
        if (!(LEVEL_OPTIONS as readonly number[]).includes(requestedLevels)) {
          return NextResponse.json({ error: "Invalid number of shelf levels" }, { status: 400 });
        }
        levels = requestedLevels;
      }
      let parentId: string | null = null;
      let shelfLevel: number | null = null;
      let cellColumn: number | null = null;
      let cellRow: number | null = null;
      if (body.parentId !== undefined) {
        if (itemType !== "pallet" || widthCells !== 1 || heightCells !== 1) {
          return NextResponse.json({ error: "A shelf pallet must occupy one shelf slot" }, { status: 400 });
        }
        if (typeof body.parentId !== "string") {
          return NextResponse.json({ error: "Invalid shelf reference" }, { status: 400 });
        }
        const shelfId = body.parentId.trim().toUpperCase();
        const shelf = db.prepare('SELECT * FROM pallet_slots WHERE id = ?').get(shelfId) as any;
        if (!shelf || !hasLevels(shelf.item_type) || shelf.parent_id) {
          return NextResponse.json({ error: "Shelf not found" }, { status: 404 });
        }
        if (shelf.bay_id !== assignedBay) {
          return NextResponse.json({ error: "Pallet and shelf must be in the same bay" }, { status: 400 });
        }
        if (
          !Number.isInteger(body.level) || !Number.isInteger(body.cellColumn) || !Number.isInteger(body.cellRow) ||
          body.level < 1 || body.level > (shelf.levels ?? DEFAULT_LEVEL) ||
          body.cellColumn < 0 || body.cellColumn >= (shelf.width_cells ?? 1) ||
          body.cellRow < 0 || body.cellRow >= (shelf.height_cells ?? 1)
        ) {
          return NextResponse.json({ error: "That position is outside the shelf" }, { status: 400 });
        }
        parentId = shelfId;
        shelfLevel = body.level;
        cellColumn = body.cellColumn;
        cellRow = body.cellRow;
      }
      const status = itemType === "pallet" && isPalletStatus(body.status)
        ? body.status
        : "empty";
      if (itemType === "pallet" && body.status !== undefined && !isPalletStatus(body.status)) {
        return NextResponse.json({ error: "Invalid pallet status" }, { status: 400 });
      }

      try {
        db.transaction(() => {
          if (parentId) {
            const taken = db.prepare(
              'SELECT 1 FROM pallet_slots WHERE parent_id = ? AND level = ? AND cell_column = ? AND cell_row = ?'
            ).get(parentId, shelfLevel, cellColumn, cellRow);
            if (taken) throw new Error("That shelf slot already holds a pallet");
          }
          db.prepare(`
            INSERT INTO pallet_slots (
              id, bay_id, item_type, is_occupied, project_id, notes,
              status, x_pos, y_pos, version, width_cells, height_cells, updated_at, levels,
              parent_id, level, cell_column, cell_row, wall_orientation
            ) VALUES (?, ?, ?, ?, '', '', ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            targetId, assignedBay, itemType, parentId ? 1 : 0, status, x, y,
            widthCells, heightCells, systemTime, levels, parentId, shelfLevel, cellColumn, cellRow,
            itemType === "wall" ? wallOrientation : null
          );

          db.prepare(
            "INSERT INTO audit_log (pallet_id, action_type, old_value, new_value, username, timestamp) VALUES (?, 'CREATED', NULL, ?, ?, ?)"
          ).run(
            targetId,
            JSON.stringify({
              id: targetId,
              bayId: assignedBay,
              itemType,
              x,
              y,
              widthCells,
              heightCells,
              levels,
              shelf: parentId,
              level: shelfLevel,
              cellColumn,
              cellRow,
            }),
            actor,
            systemTime
          );
        })();
        return NextResponse.json({ success: true });
      } catch (e) {
        if (e instanceof Error && e.message === "That shelf slot already holds a pallet") {
          return NextResponse.json({ error: e.message }, { status: 409 });
        }
        console.error("Failed to create floor item", e);
        return NextResponse.json({ error: "Unable to persist floor item" }, { status: 500 });
      }
    }

    // ------------------------------------------------------------------------
    // SUB-ROUTING INTENT C: STANDARD INLINE DATA VALUE MUTATIONS
    // ------------------------------------------------------------------------
    if (!oldRow) return NextResponse.json({ error: "Node unmapped" }, { status: 404 });

    if (
      body.projectId !== undefined &&
      (typeof body.projectId !== "string" || body.projectId.length > MAX_PROJECT_NAME_LENGTH)
    ) {
      return NextResponse.json({ error: "Names must be 36 characters or fewer" }, { status: 400 });
    }
    if (
      body.notes !== undefined &&
      (typeof body.notes !== "string" || body.notes.length > MAX_NOTES_LENGTH)
    ) {
      return NextResponse.json({ error: "Notes must be 4000 characters or fewer" }, { status: 400 });
    }
    if (body.status !== undefined && !isPalletStatus(body.status)) {
      return NextResponse.json({ error: "Invalid pallet status" }, { status: 400 });
    }

    if (body.bayId !== undefined && !isBayId(body.bayId)) {
      return NextResponse.json({ error: "Invalid bay" }, { status: 400 });
    }

    const updatedBayId = body.bayId ?? oldRow.bay_id;
    const isMovingBay = updatedBayId !== oldRow.bay_id;
    if (isMovingBay) {
      if (oldRow.parent_id && body.parentId !== null) {
        return NextResponse.json({ error: "A pallet must leave its shelf before changing bays" }, { status: 400 });
      }
      const bayGridSize = getBayGridSize(updatedBayId);
      if (
        oldRow.width_cells > bayGridSize.columns ||
        oldRow.height_cells > bayGridSize.rows ||
        !isPercent(body.xPos) || !isPercent(body.yPos)
      ) {
        return NextResponse.json({ error: "Item does not fit in the destination bay" }, { status: 400 });
      }
      const centerColumn = body.xPos / 100 * bayGridSize.columns;
      const centerRow = body.yPos / 100 * bayGridSize.rows;
      if (
        centerColumn < oldRow.width_cells / 2 ||
        centerColumn > bayGridSize.columns - oldRow.width_cells / 2 ||
        centerRow < oldRow.height_cells / 2 ||
        centerRow > bayGridSize.rows - oldRow.height_cells / 2
      ) {
        return NextResponse.json({ error: "Item position is outside the destination bay" }, { status: 400 });
      }
    }

    const updatedOccupied = typeof body.isOccupied === "boolean" ? (body.isOccupied ? 1 : 0) : oldRow.is_occupied;
    const updatedProjectId = typeof body.projectId === "string" ? body.projectId : oldRow.project_id;
    const updatedNotes = typeof body.notes === "string" ? body.notes : oldRow.notes;
    const updatedStatus = isPalletStatus(body.status) ? body.status : (oldRow.status || "empty");
    const updatedWidthCells = body.widthCells ?? oldRow.width_cells;
    const updatedHeightCells = body.heightCells ?? oldRow.height_cells;
    const updatedWallOrientation = body.wallOrientation ??
      oldRow.wall_orientation ??
      (oldRow.item_type === "wall" && oldRow.width_cells > oldRow.height_cells ? "horizontal" : "vertical");
    if (
      oldRow.item_type === "wall" &&
      updatedWallOrientation !== "horizontal" &&
      updatedWallOrientation !== "vertical"
    ) {
      return NextResponse.json({ error: "A wall orientation is required" }, { status: 400 });
    }
    const bayGridSize = getBayGridSize(updatedBayId);
    if (
      !Number.isInteger(updatedWidthCells) ||
      !Number.isInteger(updatedHeightCells) ||
      updatedWidthCells < 1 ||
      updatedHeightCells < 1 ||
      updatedWidthCells > bayGridSize.columns ||
      updatedHeightCells > bayGridSize.rows
    ) {
      return NextResponse.json({ error: "Invalid item footprint" }, { status: 400 });
    }
    if (
      oldRow.item_type === "wall" &&
      updatedWidthCells > 1 &&
      updatedHeightCells > 1
    ) {
      return NextResponse.json({ error: "Walls must be one grid cell thick" }, { status: 400 });
    }
    if (oldRow.item_type === "wall" && isPercent(body.xPos) && isPercent(body.yPos)) {
      const wallOverlap = db.prepare(
        'SELECT x_pos, y_pos, width_cells, height_cells, wall_orientation FROM pallet_slots WHERE bay_id = ? AND item_type = ? AND id != ?'
      ).all(updatedBayId, "wall", targetId) as Array<{
        x_pos: number;
        y_pos: number;
        width_cells: number;
        height_cells: number;
        wall_orientation: "horizontal" | "vertical" | null;
      }>;
      const isHorizontal = updatedWallOrientation === "horizontal";
      const wallColumn = body.xPos / 100 * bayGridSize.columns;
      const wallRow = body.yPos / 100 * bayGridSize.rows;
      const overlapsWall = wallOverlap.some((wall) => {
        const wallX = wall.x_pos / 100 * bayGridSize.columns;
        const wallY = wall.y_pos / 100 * bayGridSize.rows;
        const wallHorizontal = wall.wall_orientation
          ? wall.wall_orientation === "horizontal"
          : wall.width_cells > wall.height_cells;
        if (isHorizontal !== wallHorizontal) return false;
        if (isHorizontal) {
          return Math.abs(wallRow - wallY) < 1e-9 &&
            Math.max(wallColumn - updatedWidthCells / 2, wallX - wall.width_cells / 2) <
              Math.min(wallColumn + updatedWidthCells / 2, wallX + wall.width_cells / 2) - 1e-9;
        }
        return Math.abs(wallColumn - wallX) < 1e-9 &&
          Math.max(wallRow - updatedHeightCells / 2, wallY - wall.height_cells / 2) <
            Math.min(wallRow + updatedHeightCells / 2, wallY + wall.height_cells / 2) - 1e-9;
      });
      if (overlapsWall) {
        return NextResponse.json({ error: "Walls cannot overlap another wall" }, { status: 409 });
      }
    }
    if (
      (body.action === "redraw" ||
        body.action === "resize_item" ||
        body.action === "reshape_shelf") &&
      oldRow.item_type !== "wall"
    ) {
      if (oldRow.parent_id || (body.action === "redraw" && oldRow.item_type === "pallet")) {
        return NextResponse.json({ error: "Only floor objects can be redrawn" }, { status: 400 });
      }
      if (body.action === "reshape_shelf" && !hasLevels(oldRow.item_type)) {
        return NextResponse.json({ error: "Only shelves can be reshaped this way" }, { status: 400 });
      }
      if (!isPercent(body.xPos) || !isPercent(body.yPos)) {
        return NextResponse.json({ error: "A floor position is required to redraw an item" }, { status: 400 });
      }
      const overlappingItem = db.prepare(
        'SELECT id, item_type, x_pos, y_pos, width_cells, height_cells FROM pallet_slots WHERE bay_id = ? AND parent_id IS NULL AND id != ?'
      ).all(updatedBayId, targetId) as Array<{
        id: string;
        item_type: string;
        x_pos: number;
        y_pos: number;
        width_cells: number;
        height_cells: number;
      }>;
      const centerColumn = body.xPos / 100 * bayGridSize.columns;
      const centerRow = body.yPos / 100 * bayGridSize.rows;
      const overlaps = overlappingItem.some((item) => {
        if (item.item_type === "wall") return false;
        const itemCenterColumn = item.x_pos / 100 * bayGridSize.columns;
        const itemCenterRow = item.y_pos / 100 * bayGridSize.rows;
        return Math.abs(centerColumn - itemCenterColumn) <
          (updatedWidthCells + (item.width_cells ?? 1)) / 2 &&
          Math.abs(centerRow - itemCenterRow) <
          (updatedHeightCells + (item.height_cells ?? 1)) / 2;
      });
      if (overlaps) {
        return NextResponse.json({ error: "The redraw footprint overlaps another item" }, { status: 409 });
      }
      if (hasLevels(oldRow.item_type)) {
        const storedCount = db.prepare(
          'SELECT COUNT(*) AS count FROM pallet_slots WHERE parent_id = ?'
        ).get(targetId) as { count: number };
        const capacity = updatedWidthCells * updatedHeightCells *
          (oldRow.levels ?? DEFAULT_LEVEL);
        if (storedCount.count > capacity) {
          return NextResponse.json({
            error: `The redraw footprint is too small for ${storedCount.count} stored pallets`,
          }, { status: 400 });
        }
      }
    }
    if (
      body.action === "reshape_shelf" &&
      (!Number.isInteger(body.rotationQuarterTurns) ||
        body.rotationQuarterTurns < 0 ||
        body.rotationQuarterTurns > 3)
    ) {
      return NextResponse.json({ error: "Invalid shelf rotation" }, { status: 400 });
    }
    let shelfChildUpdates: Array<ShelfCellPosition & { version: number }> = [];
    if (
      hasLevels(oldRow.item_type) &&
      (body.action === "redraw" ||
        body.action === "resize_item" ||
        body.action === "reshape_shelf")
    ) {
      const children = db.prepare(
        "SELECT id, level, cell_column AS cellColumn, cell_row AS cellRow, version FROM pallet_slots WHERE parent_id = ? ORDER BY level, cell_row, cell_column, id"
      ).all(targetId) as Array<ShelfCellPosition & { version: number }>;
      const mappedChildren = mapShelfContentsToFootprint(
        children,
        oldRow.width_cells ?? 1,
        oldRow.height_cells ?? 1,
        updatedWidthCells,
        updatedHeightCells,
        body.action === "reshape_shelf" ? body.rotationQuarterTurns : 0,
      );
      if (!mappedChildren) {
        return NextResponse.json({
          error: "The new shelf footprint cannot fit its stored pallets",
        }, { status: 400 });
      }
      shelfChildUpdates = mappedChildren.map((child) => ({
        ...child,
        version: (children.find((current) => current.id === child.id)?.version ?? 0) + 1,
      }));
    }
    const positionX = isPercent(body.xPos) ? body.xPos : oldRow.x_pos;
    const positionY = isPercent(body.yPos) ? body.yPos : oldRow.y_pos;
    const isShelfPlacement = body.parentId === undefined
      ? Boolean(oldRow.parent_id)
      : typeof body.parentId === "string";
    if (
      !isShelfPlacement &&
      oldRow.item_type !== "wall" &&
      (
        positionX / 100 * bayGridSize.columns < updatedWidthCells / 2 ||
        positionX / 100 * bayGridSize.columns > bayGridSize.columns - updatedWidthCells / 2 ||
        positionY / 100 * bayGridSize.rows < updatedHeightCells / 2 ||
        positionY / 100 * bayGridSize.rows > bayGridSize.rows - updatedHeightCells / 2
      )
    ) {
      return NextResponse.json({ error: "Item position is outside the bay" }, { status: 400 });
    }
    if (!isShelfPlacement && oldRow.item_type === "wall" && isPercent(body.xPos) && isPercent(body.yPos)) {
      const wallColumn = body.xPos / 100 * bayGridSize.columns;
      const wallRow = body.yPos / 100 * bayGridSize.rows;
      const isHorizontal = updatedWallOrientation === "horizontal";
      const isOutsideWallBoundary = isHorizontal
        ? wallRow < 0 || wallRow > bayGridSize.rows ||
          wallColumn < updatedWidthCells / 2 ||
          wallColumn > bayGridSize.columns - updatedWidthCells / 2
        : wallColumn < 0 || wallColumn > bayGridSize.columns ||
          wallRow < updatedHeightCells / 2 ||
          wallRow > bayGridSize.rows - updatedHeightCells / 2;
      if (isOutsideWallBoundary) {
        return NextResponse.json({ error: "Wall position is outside the bay" }, { status: 400 });
      }
    }

    let occupiedSinceTimestamp = oldRow.occupied_since;
    if (oldRow.is_occupied === 0 && updatedOccupied === 1) occupiedSinceTimestamp = systemTime;
    else if (updatedOccupied === 0) occupiedSinceTimestamp = null;

    const updateResult = db.transaction(() => {
      let parentId: string | null = oldRow.parent_id ?? null;
      let shelfLevel: number | null = oldRow.level ?? null;
      let cellColumn: number | null = oldRow.cell_column ?? null;
      let cellRow: number | null = oldRow.cell_row ?? null;
      let xPos: number = oldRow.x_pos;
      let yPos: number = oldRow.y_pos;

      // Shelf placement changes only when the client sends "parentId" (null = back on the floor).
      if (Object.prototype.hasOwnProperty.call(body, "parentId")) {
        if (body.parentId === null) {
          if (!isPercent(body.xPos) || !isPercent(body.yPos)) {
            return { status: 400, error: "A floor position is required to take a pallet off a shelf" };
          }
          parentId = shelfLevel = cellColumn = cellRow = null;
          xPos = body.xPos;
          yPos = body.yPos;
        } else if (typeof body.parentId === "string") {
          const shelfId = body.parentId.trim().toUpperCase();
          const shelf = db.prepare('SELECT * FROM pallet_slots WHERE id = ?').get(shelfId) as any;
          if (oldRow.item_type !== "pallet" || updatedOccupied !== 1) {
            return { status: 400, error: "Only occupied pallets can be stored on a shelf" };
          }
          if (!shelf || !hasLevels(shelf.item_type) || shelf.parent_id) {
            return { status: 404, error: "Shelf not found" };
          }
          if (shelf.bay_id !== oldRow.bay_id) return { status: 400, error: "Pallet and shelf must be in the same bay" };

          const { level, cellColumn: column, cellRow: row } = body;
          if (
            !Number.isInteger(level) || !Number.isInteger(column) || !Number.isInteger(row) ||
            level < 1 || level > (shelf.levels ?? DEFAULT_LEVEL) ||
            column < 0 || column >= (shelf.width_cells ?? 1) ||
            row < 0 || row >= (shelf.height_cells ?? 1)
          ) {
            return { status: 400, error: "That position is outside the shelf" };
          }

          const taken = db.prepare(
            'SELECT 1 FROM pallet_slots WHERE parent_id = ? AND level = ? AND cell_column = ? AND cell_row = ? AND id != ?'
          ).get(shelfId, level, column, row, targetId);
          if (taken) return { status: 409, error: "That shelf slot already holds a pallet" };

          parentId = shelfId;
          shelfLevel = level;
          cellColumn = column;
          cellRow = row;
        } else {
          return { status: 400, error: "Invalid shelf reference" };
        }
      } else if (!parentId && isPercent(body.xPos) && isPercent(body.yPos)) {
        // Floor items keep the position the client last placed them at.
        xPos = body.xPos;
        yPos = body.yPos;
      }

      db.prepare('UPDATE pallet_slots SET bay_id = ?, is_occupied = ?, project_id = ?, notes = ?, status = ?, occupied_since = ?, x_pos = ?, y_pos = ?, width_cells = ?, height_cells = ?, wall_orientation = ?, parent_id = ?, level = ?, cell_column = ?, cell_row = ?, version = version + 1, updated_at = ? WHERE id = ?')
        .run(updatedBayId, updatedOccupied, updatedProjectId, updatedNotes, updatedStatus, occupiedSinceTimestamp, xPos, yPos, updatedWidthCells, updatedHeightCells, updatedWallOrientation, parentId, shelfLevel, cellColumn, cellRow, systemTime, targetId);
      for (const child of shelfChildUpdates) {
        db.prepare(
          "UPDATE pallet_slots SET cell_column = ?, cell_row = ?, version = version + 1, updated_at = ? WHERE id = ? AND parent_id = ?"
        ).run(child.cellColumn, child.cellRow, systemTime, child.id, targetId);
      }
      if (isMovingBay && !oldRow.parent_id) {
        db.prepare('UPDATE pallet_slots SET bay_id = ?, version = version + 1, updated_at = ? WHERE parent_id = ?')
          .run(updatedBayId, systemTime, targetId);
      }

      let computedAction = body.action === "redraw"
        ? "REDRAWN"
        : body.action === "reshape_shelf" ? "SHELF_LAYOUT_CHANGED"
        : body.action === "resize_item" ? "RESIZED"
        : isMovingBay ? "MOVED_BETWEEN_BAYS" : "UPDATED_DETAILS";
      if (!oldRow.parent_id && parentId) computedAction = "STORED_ON_SHELF";
      else if (oldRow.parent_id && !parentId) computedAction = "REMOVED_FROM_SHELF";
      else if (oldRow.parent_id && parentId && (oldRow.parent_id !== parentId || oldRow.level !== shelfLevel || oldRow.cell_column !== cellColumn || oldRow.cell_row !== cellRow)) computedAction = "MOVED_ON_SHELF";
      else if (oldRow.is_occupied === 0 && updatedOccupied === 1) computedAction = "PLACED_PALLET";
      else if (oldRow.is_occupied === 1 && updatedOccupied === 0) computedAction = "CLEARED_PALLET";

      db.prepare('INSERT INTO audit_log (pallet_id, action_type, old_value, new_value, username, timestamp) VALUES (?, ?, ?, ?, ?, ?)')
        .run(
          targetId,
          computedAction,
          JSON.stringify({ project: oldRow.project_id, occupied: oldRow.is_occupied === 1, status: oldRow.status || "empty", shelf: oldRow.parent_id ?? null, bayId: oldRow.bay_id }),
          JSON.stringify({ project: updatedProjectId, occupied: updatedOccupied === 1, status: updatedStatus, shelf: parentId, bayId: updatedBayId }),
          actor,
          systemTime
        );

      return { status: 200, children: shelfChildUpdates };
    })();

    if (updateResult.status !== 200) {
      return NextResponse.json({ error: updateResult.error }, { status: updateResult.status });
    }
    return NextResponse.json({
      success: true,
      version: oldRow.version + 1,
      ...(updateResult.children ? { children: updateResult.children } : {}),
    });
  } catch (error) {
    return NextResponse.json({ error: "Transactional critical interface error" }, { status: 500 });
  }
}

/**
 * INFRASTRUCTURE ZONE REMOVAL ENGINE
 */
export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const targetId = searchParams.get("id")?.trim().toUpperCase();
    const systemTime = new Date().toISOString();

    const cookieStore = await cookies();
    const token = cookieStore.get("webnx_session")?.value;
    const session = await verifySession(token);
    const actor = session?.username || request.headers.get("x-user-name") || "system";

    if (!targetId) return NextResponse.json({ error: "Missing locator: 'id'" }, { status: 400 });
    const activeRecord = db.prepare('SELECT * FROM pallet_slots WHERE id = ?').get(targetId) as any;
    const isWall = activeRecord?.item_type === "wall";
    if (!session || (!isWall && session.role !== "supervisor" && session.role !== "admin")) {
      return NextResponse.json({ error: "Access Denied: Supervisor or Admin role required" }, { status: 403 });
    }

    const executionResult = db.transaction(() => {
      if (!activeRecord) return { status: 404, error: "Zone not found" };

      const stored = db.prepare('SELECT COUNT(*) AS count FROM pallet_slots WHERE parent_id = ?').get(targetId) as { count: number };
      if (stored.count > 0) {
        return { status: 400, error: `Zone still holds ${stored.count} pallet${stored.count === 1 ? "" : "s"}. Move them off before deleting.` };
      }

      if (activeRecord.is_occupied === 1) return { status: 400, error: "Zone occupied, please ensure Item is Empty." };

      db.prepare('DELETE FROM pallet_slots WHERE id = ?').run(targetId);
      db.prepare('INSERT INTO audit_log (pallet_id, action_type, old_value, new_value, username, timestamp) VALUES (?, ?, ?, NULL, ?, ?)')
        .run(targetId, "DELETED", JSON.stringify(activeRecord), actor, systemTime);

      return { status: 200 };
    })();

    if (executionResult.status !== 200) return NextResponse.json({ error: executionResult.error }, { status: executionResult.status });
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: "Operational deletion fault" }, { status: 500 });
  }
}
