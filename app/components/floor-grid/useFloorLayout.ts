import { useState, useEffect } from "react";
import {
  DEFAULT_LEVEL,
  getDeleteBlockedReason,
  getLevelCount,
  hasLevels,
  type PhysicalPallet,
  type BayId,
  type FloorItemType,
  type GridFootprint,
  type PalletStatus,
  type ShelfPlacement,
  matchesSearchQuery,
} from "./types";
import { deleteSlot, fetchLayout, postSlot } from "./api";
import {
  findNearestOpenPosition,
  findNearestWallPosition,
  getPositionForFootprint,
  getWallPositionForFootprint,
  mapShelfContentsToFootprint,
  wallsOverlapCollinearly,
  type CanvasSize,
} from "./layoutPositions";

export function useFloorLayout() {
  const [slots, setSlots] = useState<PhysicalPallet[]>([]);
  const [selectedSlot, setSelectedSlot] = useState<PhysicalPallet | null>(null);
  const [loading, setLoading] = useState(true);
  const [isAdminMode, setIsAdminMode] = useState(false);
  const [activeBay, setActiveBay] = useState<BayId>("bay3");
  const [searchQuery, setSearchQuery] = useState("");
  const [canvasSize, setCanvasSize] = useState<CanvasSize>({ width: 0, height: 0 });
  const [isPlacingItem, setIsPlacingItem] = useState(false);
  const [pendingFootprint, setPendingFootprint] = useState<GridFootprint | null>(null);
  const [pendingShelfPlacement, setPendingShelfPlacement] = useState<ShelfPlacement | null>(null);
  const [redrawingItemId, setRedrawingItemId] = useState<string | null>(null);
  const [placementItemType, setPlacementItemType] = useState<FloorItemType | null>(null);
  const [expandedShelfIds, setExpandedShelfIds] = useState<string[]>([]);

  const bayItems = slots.filter((slot) => slot.bayId === activeBay);
  // Things drawn on the floor (pallet slots, shelves, desks...). Pallets stored on a shelf are excluded.
  const activeSlots = bayItems.filter((slot) => !slot.parentId);
  // Pallets stored on shelves in the active bay.
  const shelfContents = bayItems.filter((slot) => slot.parentId);
  const searchMatchBayIds = searchQuery.trim()
    ? Array.from(new Set(
        slots
          .filter((slot) => matchesSearchQuery(slot, searchQuery))
          .map((slot) => slot.bayId)
          .filter((bayId) => bayId !== activeBay)
      ))
    : [];
  const countStored = (shelfId: string) =>
    slots.reduce((total, slot) => (slot.parentId === shelfId ? total + 1 : total), 0);
  const redrawingTarget = redrawingItemId
    ? slots.find((slot) => slot.id === redrawingItemId)
    : undefined;
  const redrawCapacityAvailable = pendingFootprint && redrawingTarget
    ? pendingFootprint.widthCells *
        pendingFootprint.heightCells *
        getLevelCount(redrawingTarget) >= countStored(redrawingTarget.id) &&
      (!hasLevels(redrawingTarget.itemType) ||
        mapShelfContentsToFootprint(
          slots.filter((slot) => slot.parentId === redrawingTarget.id),
          redrawingTarget.widthCells,
          redrawingTarget.heightCells,
          pendingFootprint.widthCells,
          pendingFootprint.heightCells,
        ) !== null)
    : true;
  const placementAvailable = pendingFootprint
    ? Boolean(
      placementItemType === "wall"
        ? getWallPositionForFootprint(activeBay, pendingFootprint)
        : getPositionForFootprint(activeSlots, activeBay, pendingFootprint, redrawingItemId ?? undefined)
      ) && redrawCapacityAvailable
    : false;
  const activeShelves = activeSlots.filter((slot) => hasLevels(slot.itemType));
  const shelfPlacementAvailable = pendingShelfPlacement
    ? Boolean(activeShelves.some((shelf) => {
        if (shelf.id !== pendingShelfPlacement.shelfId) return false;
        if (
          pendingShelfPlacement.level < 1 ||
          pendingShelfPlacement.level > getLevelCount(shelf) ||
          pendingShelfPlacement.column < 0 ||
          pendingShelfPlacement.column >= shelf.widthCells ||
          pendingShelfPlacement.row < 0 ||
          pendingShelfPlacement.row >= shelf.heightCells
        ) return false;
        return !slots.some((slot) =>
          slot.parentId === shelf.id &&
          slot.level === pendingShelfPlacement.level &&
          slot.cellColumn === pendingShelfPlacement.column &&
          slot.cellRow === pendingShelfPlacement.row
        );
      }))
    : false;

  const applySavedVersion = (id: string, version?: number) => {
    if (version === undefined) return;
    setSlots((prev) => prev.map((slot) => (slot.id === id ? { ...slot, version } : slot)));
    setSelectedSlot((prev) => (prev?.id === id ? { ...prev, version } : prev));
  };

  const applyShelfChildUpdates = (
    shelfId: string,
    children: Array<{
      id: string;
      level: number;
      cellColumn: number;
      cellRow: number;
      version: number;
    }>,
    bayId?: BayId,
  ) => {
    const updatesById = new Map(children.map((child) => [child.id, child]));
    const updateChild = (slot: PhysicalPallet): PhysicalPallet => {
      if (slot.parentId !== shelfId) return slot;
      const update = updatesById.get(slot.id);
      return {
        ...slot,
        ...(update ? {
          level: update.level,
          cellColumn: update.cellColumn,
          cellRow: update.cellRow,
          version: update.version,
        } : {}),
        ...(bayId ? { bayId } : {}),
      };
    };
    setSlots((prev) => prev.map(updateChild));
    setSelectedSlot((prev) => prev ? updateChild(prev) : prev);
  };

  const selectBay = (bay: BayId) => {
    setActiveBay(bay);
    setSelectedSlot(null);
    setPendingFootprint(null);
    setPendingShelfPlacement(null);
    setRedrawingItemId(null);
    setPlacementItemType(null);
    setIsPlacingItem(false);
    setExpandedShelfIds([]);
  };

  useEffect(() => {
    fetchLayout().then((data) => {
      if (data) setSlots(data);
      setLoading(false);
    });
  }, []);

  const toggleAdminMode = () => {
    setIsAdminMode((prev) => !prev);
    setPendingFootprint(null);
    setPendingShelfPlacement(null);
    setRedrawingItemId(null);
    setPlacementItemType(null);
    setIsPlacingItem(false);
    setExpandedShelfIds([]);
  };

  /** Selecting a shelf/rack also opens (or closes) its contents view. */
  const selectSlot = (slot: PhysicalPallet) => {
    if (redrawingItemId && redrawingItemId !== slot.id) {
      setRedrawingItemId(null);
      setPendingFootprint(null);
      setIsPlacingItem(false);
    }
    setSelectedSlot(slot);
    if (hasLevels(slot.itemType)) {
      setPendingShelfPlacement(null);
      setExpandedShelfIds((prev) =>
        prev.includes(slot.id) ? prev.filter((id) => id !== slot.id) : [...prev, slot.id]
      );
    }
  };

  const clearSelection = () => {
    setSelectedSlot(null);
    setRedrawingItemId(null);
    setPendingFootprint(null);
    setIsPlacingItem(false);
  };

  const closeShelf = (shelfId: string) => {
    setExpandedShelfIds((prev) => prev.filter((id) => id !== shelfId));
    setPendingShelfPlacement((placement) =>
      placement?.shelfId === shelfId ? null : placement
    );
  };

  const startRedraw = () => {
    if (!selectedSlot || selectedSlot.itemType === "pallet" || selectedSlot.parentId) return;
    setPendingFootprint(null);
    setPendingShelfPlacement(null);
    setRedrawingItemId(selectedSlot.id);
    setPlacementItemType(selectedSlot.itemType);
    setExpandedShelfIds([]);
    setIsPlacingItem(true);
  };

  const cancelRedraw = () => {
    setRedrawingItemId(null);
    setPlacementItemType(null);
    setPendingFootprint(null);
    setIsPlacingItem(false);
  };

  const applyRedraw = async () => {
    if (!redrawingItemId || !pendingFootprint || !placementAvailable) return false;
    const target = slots.find((slot) => slot.id === redrawingItemId);
    if (!target || target.itemType === "pallet") return false;
    const position = getPositionForFootprint(
      activeSlots,
      activeBay,
      pendingFootprint,
      redrawingItemId,
    );
    if (!position) return false;

    const updated = {
      ...target,
      widthCells: pendingFootprint.widthCells,
      heightCells: pendingFootprint.heightCells,
      wallOrientation: pendingFootprint.wallOrientation,
      ...position,
      action: "redraw",
    };
    try {
      const isShelf = hasLevels(target.itemType);
      const result = await postSlot(isShelf
        ? { ...updated, action: "reshape_shelf", rotationQuarterTurns: 0 }
        : updated);
      if (!result.ok) {
        alert(`Unable to redraw item: ${result.error}`);
        return false;
      }
      const saved = result.version === undefined ? updated : { ...updated, version: result.version };
      const { action: _action, ...savedItem } = saved;
      setSlots((prev) => prev.map((slot) => (slot.id === redrawingItemId ? savedItem : slot)));
      setSelectedSlot((prev) => (prev?.id === redrawingItemId ? savedItem : prev));
      if (isShelf && result.children) {
        applyShelfChildUpdates(redrawingItemId, result.children);
      }
      setRedrawingItemId(null);
      setPlacementItemType(null);
      setPendingFootprint(null);
      setIsPlacingItem(false);
      return true;
    } catch (error) {
      alert(`Unable to redraw item: ${error instanceof Error ? error.message : "Network error"}`);
      return false;
    }
  };

  const resizeItem = async (itemId: string, footprint: GridFootprint) => {
    const target = slots.find((slot) => slot.id === itemId);
    if (!target || target.parentId) return;
    const isWall = target.itemType === "wall";
    const wallOrientation = isWall
      ? footprint.wallOrientation ?? target.wallOrientation ??
        (target.widthCells > target.heightCells ? "horizontal" : "vertical")
      : target.wallOrientation;
    const resizeFootprint = { ...footprint, wallOrientation };
    const position = isWall
      ? getWallPositionForFootprint(activeBay, resizeFootprint)
      : getPositionForFootprint(activeSlots, activeBay, resizeFootprint, itemId);
    if (!position) {
      alert("That size is out of bounds or overlaps another item.");
      return;
    }
    if (
      isWall &&
      slots.some((slot) =>
        slot.itemType === "wall" &&
        slot.id !== itemId &&
        wallsOverlapCollinearly(
          { ...position, ...resizeFootprint },
          slot,
          activeBay,
        )
      )
    ) {
      alert("Walls cannot overlap another wall.");
      return;
    }

    const isShelf = hasLevels(target.itemType);
    if (isShelf) {
      const contents = slots.filter((slot) => slot.parentId === itemId);
      if (
        contents.length > footprint.widthCells * footprint.heightCells * getLevelCount(target) ||
        !mapShelfContentsToFootprint(
          contents,
          target.widthCells,
          target.heightCells,
          footprint.widthCells,
          footprint.heightCells,
        )
      ) {
        alert("That size cannot fit the pallets currently stored on this shelf.");
        return;
      }
    }

    const updated = {
      ...target,
      widthCells: footprint.widthCells,
      heightCells: footprint.heightCells,
      ...(isWall ? { wallOrientation } : {}),
      ...position,
    };
    try {
      const result = await postSlot(isShelf
        ? { ...updated, action: "reshape_shelf", rotationQuarterTurns: 0 }
        : { ...updated, action: "resize_item" });
      if (!result.ok) {
        alert(`Unable to resize item: ${result.error}`);
        return;
      }

      const saved = result.version === undefined ? updated : { ...updated, version: result.version };
      setSlots((prev) => prev.map((slot) => (slot.id === itemId ? saved : slot)));
      setSelectedSlot((prev) => (prev?.id === itemId ? saved : prev));
      if (isShelf && result.children) applyShelfChildUpdates(itemId, result.children);
    } catch (error) {
      alert(`Unable to resize item: ${error instanceof Error ? error.message : "Network error"}`);
    }
  };

  const selectShelfSlot = (shelfId: string, level: number, column: number, row: number) => {
    if (!isPlacingItem) return;
    const shelf = activeShelves.find((slot) => slot.id === shelfId);
    if (!shelf) return;
    if (
      level < 1 || level > getLevelCount(shelf) ||
      column < 0 || column >= shelf.widthCells ||
      row < 0 || row >= shelf.heightCells ||
      slots.some((slot) =>
        slot.parentId === shelf.id &&
        slot.level === level &&
        slot.cellColumn === column &&
        slot.cellRow === row
      )
    ) return;
    setPendingShelfPlacement({ shelfId: shelf.id, level, column, row });
    setIsPlacingItem(false);
  };

  const deleteZone = async (itemId: string): Promise<{ ok: boolean; error?: string }> => {
    const target = slots.find((slot) => slot.id === itemId);
    const blockedReason = target ? getDeleteBlockedReason(target, countStored(itemId)) : undefined;
    if (blockedReason) return { ok: false, error: blockedReason };

    try {
      const result = await deleteSlot(itemId);
      if (!result.ok) return result;

      setSlots((prev) => prev.filter((slot) => slot.id !== itemId));
      setSelectedSlot((prev) => (prev?.id === itemId ? null : prev));
      setExpandedShelfIds((prev) => prev.filter((id) => id !== itemId));
      return result;
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "Network error",
      };
    }
  };

  const saveDetails = async (projectId: string, notes: string, status: PalletStatus) => {
    if (!selectedSlot) return;

    // Clearing the project on a shelved pallet takes it off the shelf (it has no floor slot to go back to).
    if (selectedSlot.parentId && projectId.trim() === "") {
      const emptied = await postSlot({ ...selectedSlot, isOccupied: false, projectId: "", notes, status });
      if (!emptied.ok) {
        alert(`Unable to remove pallet from shelf: ${emptied.error}`);
        return;
      }
      const removed = await deleteZone(selectedSlot.id);
      if (!removed.ok) alert(`Unable to remove pallet from shelf: ${removed.error}`);
      return;
    }

    const updated = {
      ...selectedSlot,
      isOccupied: projectId.trim() !== "",
      projectId,
      notes,
      status,
    };
    setSlots((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    setSelectedSlot(updated);
    const result = await postSlot(updated);
    if (result.ok && result.version !== undefined) {
      const saved = { ...updated, version: result.version };
      setSlots((prev) => prev.map((slot) => (slot.id === updated.id ? saved : slot)));
      setSelectedSlot((prev) => prev?.id === updated.id ? saved : prev);
    }
  };

  const renameZone = async (newName: string) => {
    if (!selectedSlot || !newName.trim()) return;
    const targetNewName = newName.trim().toUpperCase();
    const oldId = selectedSlot.id;

    if (slots.some((s) => s.id === targetNewName && s.id !== oldId)) {
      alert("Collision: Another warehouse spot already uses that name!");
      return;
    }

    const renamed = { ...selectedSlot, id: targetNewName };

    setSlots((prev) =>
      prev.map((s) => {
        if (s.id === oldId) return renamed;
        if (s.parentId === oldId) return { ...s, parentId: targetNewName };
        return s;
      })
    );
    setSelectedSlot(renamed);
    setExpandedShelfIds((prev) => prev.map((id) => (id === oldId ? targetNewName : id)));

    await postSlot({ ...renamed, action: "rename", oldId });
  };

  const createZone = async (
    newId: string,
    itemType: FloorItemType,
    footprint: GridFootprint,
    levels?: number,
    status: PalletStatus = "empty",
    shelfPlacement?: ShelfPlacement,
  ) => {
    const wallIdPrefix = `W-${activeBay.toUpperCase()}-`;
    let wallSequence = 1;
    while (slots.some((slot) => slot.id === `${wallIdPrefix}${wallSequence}`)) {
      wallSequence += 1;
    }
    const finalId = itemType === "wall"
      ? `${wallIdPrefix}${wallSequence}`
      : newId.trim().toUpperCase();
    if (!finalId) return false;

    if (slots.some((s) => s.id === finalId)) {
      alert("A location bay with that name already exists on the map blueprint!");
      return false;
    }

    let position: { xPos: number; yPos: number } | null;
    if (shelfPlacement) {
      const shelf = activeShelves.find((slot) => slot.id === shelfPlacement.shelfId);
      if (
        itemType !== "pallet" ||
        !shelf ||
        shelfPlacement.level < 1 ||
        shelfPlacement.level > getLevelCount(shelf) ||
        shelfPlacement.column < 0 ||
        shelfPlacement.column >= shelf.widthCells ||
        shelfPlacement.row < 0 ||
        shelfPlacement.row >= shelf.heightCells ||
        slots.some((slot) =>
          slot.parentId === shelf.id &&
          slot.level === shelfPlacement.level &&
          slot.cellColumn === shelfPlacement.column &&
          slot.cellRow === shelfPlacement.row
        )
      ) {
        alert("That shelf slot is unavailable. Choose another open slot.");
        return false;
      }
      position = { xPos: shelf.xPos, yPos: shelf.yPos };
    } else {
      if (
        itemType === "wall" &&
        footprint.widthCells > 1 &&
        footprint.heightCells > 1
      ) {
        alert("Walls must be one grid cell thick. Draw a horizontal or vertical wall.");
        return false;
      }
      position = itemType === "wall"
        ? getWallPositionForFootprint(activeBay, footprint)
        : getPositionForFootprint(activeSlots, activeBay, footprint);
      if (!position) {
        alert("That pallet footprint is out of bounds or overlaps an existing slot.");
        return false;
      }
      const wallPosition = position;
      if (
        itemType === "wall" &&
        slots.some((slot) =>
          slot.itemType === "wall" &&
          wallsOverlapCollinearly(
            {
              xPos: wallPosition.xPos,
              yPos: wallPosition.yPos,
              widthCells: footprint.widthCells,
              heightCells: footprint.heightCells,
            },
            slot,
            activeBay,
          )
        )
      ) {
        alert("Walls cannot overlap another wall.");
        return false;
      }
    }

    const brandNew: PhysicalPallet = {
      id: finalId,
      bayId: activeBay,
      itemType,
      status: itemType === "pallet" ? status : undefined,
      widthCells: footprint.widthCells,
      heightCells: footprint.heightCells,
      isOccupied: Boolean(shelfPlacement),
      wallOrientation: itemType === "wall" ? footprint.wallOrientation : undefined,
      projectId: "",
      notes: "",
      ...(hasLevels(itemType) ? { levels: levels ?? DEFAULT_LEVEL } : {}),
      ...(shelfPlacement
        ? {
            parentId: shelfPlacement.shelfId,
            level: shelfPlacement.level,
            cellColumn: shelfPlacement.column,
            cellRow: shelfPlacement.row,
          }
        : {}),
      ...position,
    };
    try {
      const result = await postSlot({ ...brandNew, action: "create" });
      if (!result.ok) {
        alert(`Unable to save item: ${result.error}`);
        return false;
      }

      setSlots((prev) => [...prev, brandNew]);
      setSelectedSlot(brandNew);
      setPendingFootprint(null);
      setPendingShelfPlacement(null);
      setIsPlacingItem(false);
      return true;
    } catch (error) {
      alert(`Unable to save item: ${error instanceof Error ? error.message : "Network error"}`);
      return false;
    }
  };

  /** xPct / yPct are raw canvas percentages; placement snaps to the nearest open cell. */
  const moveZone = async (
    sourceId: string,
    xPct: number,
    yPct: number,
    widthCells: number,
    heightCells: number,
    wallOrientation?: "horizontal" | "vertical",
    rotationQuarterTurns = 0,
  ) => {
    const target = slots.find((s) => s.id === sourceId);
    if (!target || target.parentId) return;
    if (
      target.itemType === "wall" &&
      widthCells > 1 &&
      heightCells > 1
    ) {
      alert("Walls must be one grid cell thick. Draw a horizontal or vertical wall.");
      return;
    }
    if (hasLevels(target.itemType)) {
      setSelectedSlot(null);
      setExpandedShelfIds([]);
    }

    const position = target.itemType === "wall"
      ? findNearestWallPosition(
          canvasSize,
          activeBay,
          xPct,
          yPct,
          { widthCells, heightCells, wallOrientation },
        )
      : findNearestOpenPosition(
          activeSlots,
          canvasSize,
          activeBay,
          xPct,
          yPct,
          sourceId,
          { widthCells, heightCells },
        );
    if (!position) {
      alert("No open pallet-sized location is available on the floor layout.");
      return;
    }
    if (
      target.itemType === "wall" &&
      slots.some((slot) =>
        slot.id !== sourceId &&
        slot.itemType === "wall" &&
        wallsOverlapCollinearly(
          { ...position, widthCells, heightCells },
          slot,
          activeBay,
        )
      )
    ) {
      return;
    }

    const updated = {
      ...target,
      bayId: activeBay,
      widthCells,
      heightCells,
      wallOrientation,
      ...position,
    };
    try {
      const result = await postSlot(hasLevels(target.itemType)
        ? { ...updated, action: "reshape_shelf", rotationQuarterTurns }
        : updated);
      if (!result.ok) {
        alert(`Unable to move item: ${result.error}`);
        return;
      }

      const saved = result.version === undefined ? updated : { ...updated, version: result.version };
      setSlots((prev) => prev.map((slot) => slot.id === sourceId ? saved : slot));
      if (hasLevels(target.itemType) && result.children) {
        applyShelfChildUpdates(
          sourceId,
          result.children,
          target.bayId !== activeBay ? activeBay : undefined,
        );
      }
      if (!hasLevels(target.itemType)) {
        setSelectedSlot((prev) => prev?.id === sourceId ? saved : prev);
      }
    } catch (error) {
      alert(`Unable to move item: ${error instanceof Error ? error.message : "Network error"}`);
    }
  };

  /** Drop an occupied pallet (from the floor or a shelf) onto a vacant floor pallet slot. */
  const movePallet = async (sourceId: string, targetSlot: PhysicalPallet) => {
    if (sourceId === targetSlot.id) return;
    if (targetSlot.itemType !== "pallet" || targetSlot.parentId) return;
    if (targetSlot.isOccupied) {
      alert("Allocation Collision: This location slot already has an active inventory pallet block!");
      return;
    }

    const sourceSlot = slots.find((s) => s.id === sourceId);
    if (
      !sourceSlot || sourceSlot.itemType !== "pallet" || !sourceSlot.isOccupied ||
      targetSlot.bayId !== activeBay
    ) return;

    const newTarget = {
      ...targetSlot,
      isOccupied: true,
      projectId: sourceSlot.projectId,
      notes: sourceSlot.notes,
      status: sourceSlot.status ?? "empty",
    };

    // Shelf -> vacant floor slot: the contents move to the floor slot and the shelf record is removed.
    if (sourceSlot.parentId) {
      const saved = await postSlot(newTarget);
      if (!saved.ok) {
        alert(`Unable to move pallet: ${saved.error}`);
        return;
      }
      // The API only deletes empty records, so empty the shelf record before removing it.
      const cleared = await postSlot({ ...sourceSlot, isOccupied: false, projectId: "", notes: "" });
      const removed = cleared.ok ? await deleteSlot(sourceSlot.id) : cleared;
      if (!removed.ok) {
        await postSlot({ ...targetSlot, version: saved.version ?? targetSlot.version, isOccupied: false, projectId: "", notes: "" });
        alert(`Unable to remove pallet from shelf: ${removed.error}`);
        return;
      }

      setSlots((prev) =>
        prev.filter((s) => s.id !== sourceSlot.id).map((s) => (s.id === targetSlot.id ? newTarget : s))
      );
      setSelectedSlot((prev) => (prev?.id === sourceSlot.id || prev?.id === targetSlot.id ? newTarget : prev));
      applySavedVersion(targetSlot.id, saved.version);
      return;
    }

    try {
      const result = await postSlot({
        action: "move_pallet",
        sourceId: sourceSlot.id,
        targetId: targetSlot.id,
      });
      if (!result.ok) {
        alert(`Unable to move pallet: ${result.error}`);
        return;
      }

      const newSource: PhysicalPallet = {
        ...sourceSlot,
        isOccupied: false,
        projectId: "",
        notes: "",
        status: "empty",
        ...(result.sourceVersion === undefined ? {} : { version: result.sourceVersion }),
      };
      const savedTarget = {
        ...newTarget,
        ...(result.targetVersion === undefined ? {} : { version: result.targetVersion }),
      };
      setSlots((prev) =>
        prev.map((s) => s.id === targetSlot.id ? savedTarget : s.id === sourceSlot.id ? newSource : s)
      );
      setSelectedSlot((prev) => {
        if (prev?.id === sourceSlot.id) return newSource;
        if (prev?.id === targetSlot.id) return savedTarget;
        return prev;
      });
    } catch (error) {
      alert(`Unable to move pallet: ${error instanceof Error ? error.message : "Network error"}`);
    }
  };

  /**
   * Drop an occupied pallet (from the floor or another shelf cell) into a shelf cell.
   * The pallet itself moves: once it has a parentId it is no longer part of the floor grid.
   */
  const moveToShelf = async (sourceId: string, shelfId: string, level: number, column: number, row: number) => {
    const reject = (reason: string) => {
      const shelf = slots.find((s) => s.id === shelfId);
      const source = slots.find((s) => s.id === sourceId);
      console.warn("moveToShelf rejected:", reason, { sourceId, shelfId, level, column, row, shelf, source });
      alert(`Can't store that pallet: ${reason}`);
    };
    if (!isAdminMode) return reject("switch to Edit layout mode first.");
    const shelf = slots.find((s) => s.id === shelfId);
    const source = slots.find((s) => s.id === sourceId);
    if (!shelf) return reject(`shelf "${shelfId}" was not found.`);
    if (!source) return reject(`dragged item "${sourceId}" was not found.`);
    if (!hasLevels(shelf.itemType)) return reject(`${shelfId} is not a shelf or rack.`);
    if (source.itemType !== "pallet") return reject("only pallets can be stored on a shelf.");
    if (!source.isOccupied) return reject("that pallet slot is empty.");
    if (shelf.bayId !== activeBay || source.bayId !== activeBay) return reject("the pallet and shelf must be in the same bay.");
    if (
      level < 1 || level > getLevelCount(shelf) ||
      column < 0 || column >= shelf.widthCells ||
      row < 0 || row >= shelf.heightCells
    ) return reject(`level ${level}, column ${column + 1}, row ${row + 1} is outside the shelf (levels: ${getLevelCount(shelf)}).`);

    if (source.parentId === shelfId && source.level === level && source.cellColumn === column && source.cellRow === row) return;

    const taken = slots.some(
      (s) => s.parentId === shelfId && s.level === level && s.cellColumn === column && s.cellRow === row
    );
    if (taken) return reject("that shelf slot already holds a pallet.");

    const updated: PhysicalPallet = { ...source, parentId: shelfId, level, cellColumn: column, cellRow: row };
    const restore = () => {
      setSlots((prev) => prev.map((s) => (s.id === sourceId ? source : s)));
      setSelectedSlot((prev) => (prev?.id === sourceId ? source : prev));
    };

    setSlots((prev) => prev.map((s) => (s.id === sourceId ? updated : s)));
    setSelectedSlot((prev) => (prev?.id === sourceId ? updated : prev));
    try {
      const result = await postSlot(updated);
      if (!result.ok) {
        restore();
        alert(`Unable to store pallet: ${result.error}`);
        return;
      }
      applySavedVersion(sourceId, result.version);
    } catch (error) {
      restore();
      alert(`Unable to store pallet: ${error instanceof Error ? error.message : "Network error"}`);
    }
  };

  /** Drop a shelved pallet on open floor: it leaves the shelf and snaps to the nearest open floor cell. */
  const takeOffShelf = async (sourceId: string, xPct: number, yPct: number) => {
    const source = slots.find((s) => s.id === sourceId);
    if (!source || !source.parentId) return;

    const position = findNearestOpenPosition(activeSlots, canvasSize, activeBay, xPct, yPct, source.id, source);
    if (!position) {
      alert("No open floor space is available for that pallet.");
      return;
    }

    const updated: PhysicalPallet = {
      ...source,
      bayId: activeBay,
      ...position,
      parentId: undefined,
      level: undefined,
      cellColumn: undefined,
      cellRow: undefined,
    };
    const restore = () => {
      setSlots((prev) => prev.map((s) => (s.id === sourceId ? source : s)));
      setSelectedSlot((prev) => (prev?.id === sourceId ? source : prev));
    };

    setSlots((prev) => prev.map((s) => (s.id === sourceId ? updated : s)));
    setSelectedSlot((prev) => (prev?.id === sourceId ? updated : prev));
    try {
      // null (not undefined) tells the API to clear the shelf placement.
      const result = await postSlot({ ...updated, parentId: null, level: null, cellColumn: null, cellRow: null });
      if (!result.ok) {
        restore();
        alert(`Unable to move pallet to the floor: ${result.error}`);
        return;
      }
      applySavedVersion(sourceId, result.version);
    } catch (error) {
      restore();
      alert(`Unable to move pallet to the floor: ${error instanceof Error ? error.message : "Network error"}`);
    }
  };

  return {
    slots,
    selectedSlot,
    loading,
    isAdminMode,
    activeBay,
    activeSlots,
    shelfContents,
    searchMatchBayIds,
    expandedShelfIds,
    searchQuery,
    isPlacingItem,
    pendingFootprint,
    placementAvailable,
    isWallPlacement: placementItemType === "wall",
    isRedrawing: Boolean(redrawingItemId),
    pendingShelfPlacement,
    shelfPlacementAvailable,
    setCanvasSize,
    setSearchQuery,
    setPendingFootprint,
    startItemPlacement: (itemType: FloorItemType) => {
      setPendingFootprint(null);
      setPendingShelfPlacement(null);
      setRedrawingItemId(null);
      setPlacementItemType(itemType);
      setIsPlacingItem(true);
    },
    cancelPalletPlacement: () => {
      setPendingFootprint(null);
      setPendingShelfPlacement(null);
      setRedrawingItemId(null);
      setPlacementItemType(null);
      setIsPlacingItem(false);
    },
    finishItemPlacement: () => setIsPlacingItem(false),
    startRedraw,
    cancelRedraw,
    applyRedraw,
    resizeItem,
    selectShelfSlot,
    selectSlot,
    clearSelection,
    closeShelf,
    selectBay,
    toggleAdminMode,
    saveDetails,
    renameZone,
    createZone,
    deleteZone,
    moveZone,
    movePallet,
    moveToShelf,
    takeOffShelf,
    storedCountFor: countStored,
  };
}