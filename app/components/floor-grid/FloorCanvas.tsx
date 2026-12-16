import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from "react";
import {
  FLOOR_ITEM_LABELS,
  FLOOR_ITEM_TYPES,
  BAY_IDS,
  MAX_SEARCH_QUERY_LENGTH,
  matchesSearchQuery,
  getLevelCount,
  hasLevels,
  PALLET_STATUS_GLYPHS,
  PALLET_STATUS_LABELS,
  PALLET_STATUSES,
  type FloorItemType,
  type PalletStatus,
  type PhysicalPallet,
  type GridFootprint,
  type ResizeCorner,
  type ShelfPlacement,
} from "./types";
import PalletSlot from "./PalletSlot";
import FloorNav from "./FloorNav";
import ShelfView from "./ShelfView";
import {
  CELL_HEIGHT,
  CELL_WIDTH,
  findNearestOpenPosition,
  findNearestWallPosition,
  getBayGridSize,
  getPositionForFootprint,
  getWallPositionForFootprint,
  mapShelfContentsToFootprint,
  stopWallAtCollision,
  wallsOverlapCollinearly,
  type CanvasSize,
} from "./layoutPositions";
import type { BayId } from "./types";
import styles from "./FloorCanvas.module.css";
import itemStyles from "./PalletSlot.module.css";
import {
  FLOOR_ITEM_STYLES,
  PALLET_STATUS_BADGES,
  PALLET_STATUS_STYLES,
} from "./floorItemStyles";
import { BsLayoutSidebar, BsLayoutSidebarReverse } from "react-icons/bs";
import { LuGrid2X2Check, LuGrid2X2X } from "react-icons/lu";
import { RiFullscreenFill, RiFullscreenExitLine } from "react-icons/ri";
import { BiSolidDownArrow, BiSolidUpArrow } from "react-icons/bi";

const MIN_ZOOM = 50;
const MAX_ZOOM = 200;
const ZOOM_STEP = 10;

const PALLET_STATUS_DESCRIPTIONS: Record<PalletStatus, string> = {
  empty: "Vacant pallet slot.",
  "in-progress": "Work is underway.",
  "on-hold": "Temporarily paused or awaiting follow-up.",
  "low-priority": "Can be worked on when no higher-priority builds are available.",
  "direct-sale": "Marked for direct sale.",
  "dc-techs": "Assigned to DC Tech.",
  inactive: "Chassis in storage and not currently in use.",
  "put-on-shelf": "Pallet stored on a shelf.",
  "take-down-from-shelf": "Pallet to be taken down from a shelf.",
  "other-building": "Send the pallet to another building for storage.",
};

const FLOOR_ITEM_DESCRIPTIONS: Record<Exclude<FloorItemType, "pallet">, string> = {
  "walking-lane": "Keep clear for access and movement.",
  desk: "Workspace or work surface.",
  shelf: "Multi-tier storage for pallets.",
  rack: "Rack or equipment structure.",
  wall: "Permanent wall or room boundary.",
  other: "Other mapped floor object.",
};

interface DropPreview {
  xPct: number;
  yPct: number;
  widthCells: number;
  heightCells: number;
  isValid: boolean;
  isWall?: boolean;
  wallOrientation?: "horizontal" | "vertical";
}

interface ResizeDrag {
  pointerId: number;
  slotId: string;
  corner: ResizeCorner;
  startColumn: number;
  startRow: number;
  anchorColumn: number;
  anchorRow: number;
  column: number;
  row: number;
  widthCells: number;
  heightCells: number;
  isWall: boolean;
  wallOrientation?: "horizontal" | "vertical";
  isValid: boolean;
}

interface Props {
  fullscreenTargetRef: RefObject<HTMLDivElement | null>;
  slots: PhysicalPallet[];
  selectedSlot: PhysicalPallet | null;
  isAdminMode: boolean;
  onToggleAdmin: () => void;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  searchMatchBayIds: BayId[];
  isInspectorOpen: boolean;
  onToggleInspector: () => void;
  activeBay: BayId;
  onBayChange: (bay: BayId) => void;
  onSelect: (slot: PhysicalPallet) => void;
  onClearSelection: () => void;
  onPalletDrop: (sourceId: string, target: PhysicalPallet) => void;
  onZoneMove: (
    sourceId: string,
    xPct: number,
    yPct: number,
    widthCells: number,
    heightCells: number,
    wallOrientation?: "horizontal" | "vertical",
    rotationQuarterTurns?: number,
  ) => void;
  onResizeItem: (sourceId: string, footprint: GridFootprint) => void;
  onCanvasSizeChange: (size: CanvasSize) => void;
  isPlacingItem: boolean;
  pendingFootprint: GridFootprint | null;
  placementAvailable: boolean;
  isWallPlacement: boolean;
  onFootprintChange: (footprint: GridFootprint | null) => void;
  onFinishPlacement: () => void;
  shelfContents: PhysicalPallet[];
  expandedShelfIds: string[];
  onCloseShelf: (shelfId: string) => void;
  onShelfPalletDrop: (sourceId: string, xPct: number, yPct: number) => void;
  onShelfDrop: (sourceId: string, shelfId: string, level: number, column: number, row: number) => void;
  selectedShelfPlacement: ShelfPlacement | null;
  onSelectShelfSlot: (shelfId: string, level: number, column: number, row: number) => void;
}

export default function FloorCanvas({
  fullscreenTargetRef, slots, selectedSlot, isAdminMode, onToggleAdmin, searchQuery, onSearchChange,
  searchMatchBayIds,
  isInspectorOpen, onToggleInspector, activeBay, onBayChange, onSelect, onClearSelection, onPalletDrop, onZoneMove, onResizeItem, onCanvasSizeChange,
  isPlacingItem, pendingFootprint, placementAvailable, isWallPlacement, onFootprintChange, onFinishPlacement,
  shelfContents, expandedShelfIds, onCloseShelf, onShelfDrop, onShelfPalletDrop,
  selectedShelfPlacement, onSelectShelfSlot,
}: Props) {
  const viewportRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const zoomControlsRef = useRef<HTMLDivElement>(null);
  const panStartRef = useRef<{ pointerId: number; x: number; y: number; scrollLeft: number; scrollTop: number } | null>(null);
  const suppressBackgroundClickRef = useRef(false);
  const placementStartRef = useRef<{
    pointerId: number;
    column: number;
    row: number;
    startX: number;
    startY: number;
    axis: "horizontal" | "vertical" | null;
  } | null>(null);
  const zoomAnchorRef = useRef<{ x: number; y: number } | null>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenTransition, setFullscreenTransition] = useState<"entering" | "exiting" | null>(null);
  const [fullscreenError, setFullscreenError] = useState("");
  const [zoomLevel, setZoomLevel] = useState(100);
  const [isGridVisible, setIsGridVisible] = useState(true);
  const [draggedSlot, setDraggedSlot] = useState<PhysicalPallet | null>(null);
  const [dropPreview, setDropPreview] = useState<DropPreview | null>(null);
  const [rotationQuarterTurns, setRotationQuarterTurns] = useState(0);
  const lastDragPositionRef = useRef<{ xPct: number; yPct: number } | null>(null);
  const pointerDragRef = useRef<{
    pointerId: number;
    slotId: string;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const resizeDragRef = useRef<ResizeDrag | null>(null);
  const suppressItemClickRef = useRef<string | null>(null);
  const [isFloorLegendOpen, setIsFloorLegendOpen] = useState(true);
  const gridSize = getBayGridSize(activeBay);
  const fitScale = isFullscreen && viewportWidth > 0
    ? Math.min(1, viewportWidth / (gridSize.columns * CELL_WIDTH))
    : 1;
  const canvasScale = fitScale * zoomLevel / 100;
  const cellWidth = CELL_WIDTH * canvasScale;
  const cellHeight = CELL_HEIGHT * canvasScale;
  const bayNumber = Number(activeBay.slice(-1));
  const previousBay = bayNumber > 1 ? `Bay ${bayNumber - 1}` : null;
  const nextBay = bayNumber < BAY_IDS.length ? `Bay ${bayNumber + 1}` : null;

  useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current;
    const viewport = viewportRef.current;
    const canvas = canvasRef.current;
    if (!anchor || !viewport || !canvas) return;

    const viewportRect = viewport.getBoundingClientRect();
    const canvasRect = canvas.getBoundingClientRect();
    viewport.scrollLeft += canvasRect.left + anchor.x * canvasRect.width - viewportRect.left - viewport.clientWidth / 2;
    viewport.scrollTop += canvasRect.top + anchor.y * canvasRect.height - viewportRect.top - viewport.clientHeight / 2;
    zoomAnchorRef.current = null;
  }, [zoomLevel]);

  const centerViewportOnSlots = useEffectEvent(() => {
    const viewport = viewportRef.current;
    const canvas = canvasRef.current;
    if (!viewport || !canvas) return;

    const centerX = slots.length
      ? slots.reduce((total, slot) => total + slot.xPos, 0) / slots.length / 100 * canvas.clientWidth
      : canvas.clientWidth / 2;
    const centerY = slots.length
      ? slots.reduce((total, slot) => total + slot.yPos, 0) / slots.length / 100 * canvas.clientHeight
      : canvas.clientHeight / 2;

    viewport.scrollTo({
      left: Math.max(0, centerX - viewport.clientWidth / 2),
      top: Math.max(0, centerY - viewport.clientHeight / 2),
    });
  });

  useEffect(() => {
    centerViewportOnSlots();
  }, [activeBay, slots.length]);

  useEffect(() => {
    const syncFullscreenState = () => {
      setIsFullscreen(document.fullscreenElement === fullscreenTargetRef.current);
      if (viewportRef.current) setViewportWidth(viewportRef.current.clientWidth);
    };
    document.addEventListener("fullscreenchange", syncFullscreenState);
    return () => document.removeEventListener("fullscreenchange", syncFullscreenState);
  }, [fullscreenTargetRef]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const observer = new ResizeObserver(() => setViewportWidth(viewport.clientWidth));
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const observer = new ResizeObserver(() => {
      const size = { width: canvas.clientWidth, height: canvas.clientHeight };
      onCanvasSizeChange(size);
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [onCanvasSizeChange]);

  const toggleFullscreen = async () => {
    const target = fullscreenTargetRef.current;
    if (!target) return;

    try {
      const isExiting = document.fullscreenElement === target;
      setFullscreenTransition(isExiting ? "exiting" : "entering");
      if (isExiting) {
        await document.exitFullscreen();
      } else {
        await target.requestFullscreen();
      }
      setIsFullscreen(document.fullscreenElement === target);
      if (viewportRef.current) setViewportWidth(viewportRef.current.clientWidth);
      setFullscreenError("");
      window.setTimeout(() => setFullscreenTransition(null), 900);
    } catch {
      setFullscreenError("Fullscreen is unavailable in this browser.");
      setFullscreenTransition(null);
    }
  };

  const changeZoom = (nextZoom: number) => {
    const nextLevel = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, nextZoom));
    if (nextLevel === zoomLevel) return;

    const viewport = viewportRef.current;
    const canvas = canvasRef.current;
    if (viewport && canvas) {
      const viewportRect = viewport.getBoundingClientRect();
      const canvasRect = canvas.getBoundingClientRect();
      zoomAnchorRef.current = {
        x: Math.max(0, Math.min(1, (viewportRect.left + viewport.clientWidth / 2 - canvasRect.left) / canvasRect.width)),
        y: Math.max(0, Math.min(1, (viewportRect.top + viewport.clientHeight / 2 - canvasRect.top) / canvasRect.height)),
      };
    }
    setZoomLevel(nextLevel);
  };

  const handleZoomWheel = useEffectEvent((event: WheelEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.deltaY !== 0) changeZoom(zoomLevel + (event.deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP));
  });

  useEffect(() => {
    const zoomControls = zoomControlsRef.current;
    if (!zoomControls) return;

    const handleWheel = (event: WheelEvent) => handleZoomWheel(event);
    zoomControls.addEventListener("wheel", handleWheel, { passive: false });
    return () => zoomControls.removeEventListener("wheel", handleWheel);
  }, []);

  useEffect(() => {
    if (!draggedSlot || !isAdminMode || draggedSlot.parentId) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
      if ((event.target as HTMLElement | null)?.closest("input, textarea, select")) return;

      event.preventDefault();
      setRotationQuarterTurns((current) => {
        const direction = event.key === "ArrowRight" || event.key === "ArrowUp" ? 1 : -1;
        const next = (current + direction + 4) % 4;
        const rotated = next % 2 === 1;
        const widthCells = rotated ? draggedSlot.heightCells : draggedSlot.widthCells;
        const heightCells = rotated ? draggedSlot.widthCells : draggedSlot.heightCells;
        const wallOrientation = draggedSlot.itemType === "wall"
          ? (rotated
              ? draggedSlot.wallOrientation === "horizontal" ? "vertical" : "horizontal"
              : draggedSlot.wallOrientation ?? (draggedSlot.widthCells > draggedSlot.heightCells ? "horizontal" : "vertical"))
          : undefined;
        const position = lastDragPositionRef.current;
        const canvas = canvasRef.current;

        if (position && canvas) {
          const isWall = draggedSlot.itemType === "wall";
          const nearest = isWall
            ? findNearestWallPosition(
                { width: canvas.clientWidth, height: canvas.clientHeight },
                activeBay,
                position.xPct,
                position.yPct,
                { widthCells, heightCells, wallOrientation },
              )
            : findNearestOpenPosition(
                slots,
                { width: canvas.clientWidth, height: canvas.clientHeight },
                activeBay,
                position.xPct,
                position.yPct,
                draggedSlot.id,
                { widthCells, heightCells },
              );
          const previewX = nearest?.xPos ?? position.xPct;
          const previewY = nearest?.yPos ?? position.yPct;
          const isValid = nearest !== null && (
            !isWall ||
            !slots.some((slot) =>
              slot.itemType === "wall" &&
              slot.id !== draggedSlot.id &&
              wallsOverlapCollinearly(
                {
                  xPos: previewX,
                  yPos: previewY,
                  widthCells,
                  heightCells,
                  wallOrientation,
                },
                slot,
                activeBay,
              )
            )
          );
          if (isWall && !isValid) {
            setDropPreview(null);
            return current;
          }
          setDropPreview({
            xPct: nearest?.xPos ?? position.xPct,
            yPct: nearest?.yPos ?? position.yPct,
            widthCells,
            heightCells,
            isValid,
            isWall,
            wallOrientation,
          });
        }
        return next;
      });
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activeBay, draggedSlot, isAdminMode, slots]);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDropPreview(null);
    if (!canvasRef.current) return;

    const dragType = e.dataTransfer.getData("text/drag-type");
    const sourceId = e.dataTransfer.getData("text/source-id");
    if (!sourceId) return;
    const isZoneMove = dragType === "move-zone" && isAdminMode;
    if (!isZoneMove && dragType !== "move-payload") return;

    const rect = canvasRef.current.getBoundingClientRect();
    const xPct = ((e.clientX - rect.left - canvasRef.current.clientLeft) / canvasRef.current.clientWidth) * 100;
    const yPct = ((e.clientY - rect.top - canvasRef.current.clientTop) / canvasRef.current.clientHeight) * 100;
    // Zones are repositioned in blueprint mode; a shelved pallet dropped on open floor is taken off its shelf.
    if (isZoneMove) {
      const draggedItem = draggedSlot ?? slots.find((slot) => slot.id === sourceId);
      const rotated = rotationQuarterTurns % 2 === 1;
      const widthCells = rotated ? draggedItem?.heightCells ?? 1 : draggedItem?.widthCells ?? 1;
      const heightCells = rotated ? draggedItem?.widthCells ?? 1 : draggedItem?.heightCells ?? 1;
      const wallOrientation = draggedItem?.itemType === "wall"
        ? (rotated
            ? draggedItem.wallOrientation === "horizontal" ? "vertical" : "horizontal"
            : draggedItem.wallOrientation ?? (draggedItem.widthCells > draggedItem.heightCells ? "horizontal" : "vertical"))
        : undefined;
      onZoneMove(sourceId, xPct, yPct, widthCells, heightCells, wallOrientation, rotationQuarterTurns);
    }
    else onShelfPalletDrop(sourceId, xPct, yPct);
    setRotationQuarterTurns(0);
    lastDragPositionRef.current = null;
  };

  const handleCanvasDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    updateDropPreview(e.clientX, e.clientY);
  };

  const updateDropPreview = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas || !draggedSlot) return;

    const elementAtPoint = document.elementFromPoint(clientX, clientY);
    if (elementAtPoint?.closest("[data-no-pan]")) {
      setDropPreview(null);
      return;
    }
    const targetElement = elementAtPoint?.closest<HTMLElement>("[data-floor-slot-id]");
    const targetSlot = targetElement
      ? slots.find((slot) => slot.id === targetElement.dataset.floorSlotId)
      : undefined;
    if (
      !isAdminMode && !draggedSlot.parentId &&
      draggedSlot.itemType === "pallet" && draggedSlot.isOccupied &&
      targetSlot?.itemType === "pallet" && !targetSlot.isOccupied
    ) {
      setDropPreview({
        xPct: targetSlot.xPos,
        yPct: targetSlot.yPos,
        widthCells: targetSlot.widthCells,
        heightCells: targetSlot.heightCells,
        isValid: true,
      });
      return;
    }

    const isZoneMove = isAdminMode && !draggedSlot.parentId;
    const isShelfPallet = draggedSlot.itemType === "pallet" && Boolean(draggedSlot.parentId);
    if (!isZoneMove && !isShelfPallet) {
      setDropPreview(null);
      return;
    }

    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const xPct = Math.max(0, Math.min(100, (clientX - rect.left) / rect.width * 100));
    const yPct = Math.max(0, Math.min(100, (clientY - rect.top) / rect.height * 100));
    lastDragPositionRef.current = { xPct, yPct };
    const rotated = rotationQuarterTurns % 2 === 1;
    const widthCells = rotated ? draggedSlot.heightCells : draggedSlot.widthCells;
    const heightCells = rotated ? draggedSlot.widthCells : draggedSlot.heightCells;
    const isWall = draggedSlot.itemType === "wall";
    const wallOrientation = isWall
      ? (rotated
          ? draggedSlot.wallOrientation === "horizontal" ? "vertical" : "horizontal"
          : draggedSlot.wallOrientation ?? (draggedSlot.widthCells > draggedSlot.heightCells ? "horizontal" : "vertical"))
      : undefined;
    const nearest = isWall
      ? findNearestWallPosition(
          { width: rect.width, height: rect.height },
          activeBay,
          xPct,
          yPct,
          { widthCells, heightCells, wallOrientation },
        )
      : findNearestOpenPosition(
          slots,
          { width: rect.width, height: rect.height },
          activeBay,
          xPct,
          yPct,
          draggedSlot.id,
          { widthCells, heightCells },
        );
    const isValid = nearest !== null && (
      !isWall ||
      !slots.some((slot) =>
        slot.itemType === "wall" &&
        slot.id !== draggedSlot.id &&
        wallsOverlapCollinearly(
          {
            xPos: nearest?.xPos ?? xPct,
            yPos: nearest?.yPos ?? yPct,
            widthCells,
            heightCells,
            wallOrientation,
          },
          slot,
          activeBay,
        )
      )
    );
    if (isWall && !isValid) {
      setDropPreview(null);
      return;
    }
    setDropPreview({
      xPct: nearest?.xPos ?? xPct,
      yPct: nearest?.yPos ?? yPct,
      widthCells,
      heightCells,
      isValid,
      isWall,
      wallOrientation,
    });
  };

  const handleItemPointerDown = (event: React.PointerEvent<HTMLButtonElement>, slot: PhysicalPallet) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointerDragRef.current = {
      pointerId: event.pointerId,
      slotId: slot.id,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
    };
    if (slot.itemType !== "wall") {
      setDraggedSlot(slot);
      setDropPreview(null);
      setRotationQuarterTurns(0);
      lastDragPositionRef.current = null;
    }
  };

  const handleItemPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const drag = pointerDragRef.current;
    if (drag?.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 4) {
      drag.moved = true;
      if (!draggedSlot) {
        const slot = slots.find((item) => item.id === drag.slotId);
        if (slot) {
          setDraggedSlot(slot);
          setDropPreview(null);
          setRotationQuarterTurns(0);
          lastDragPositionRef.current = null;
        }
      }
    }
    if (drag.moved) updateDropPreview(event.clientX, event.clientY);
  };

  const handleItemPointerUp = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (pointerDragRef.current?.pointerId !== event.pointerId) return;
    const canvas = canvasRef.current;
    const rect = canvas?.getBoundingClientRect();
    const sourceId = pointerDragRef.current.slotId;
    const draggedItem = draggedSlot ?? slots.find((slot) => slot.id === sourceId);
    const elementAtPoint = document.elementFromPoint(event.clientX, event.clientY);
    if (pointerDragRef.current.moved) {
      suppressItemClickRef.current = sourceId;
      window.setTimeout(() => {
        if (suppressItemClickRef.current === sourceId) suppressItemClickRef.current = null;
      }, 0);
    }

    if (
      pointerDragRef.current.moved &&
      canvas &&
      rect &&
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom &&
      !elementAtPoint?.closest("[data-no-pan]") &&
      draggedItem &&
      !draggedItem.parentId
    ) {
      if (
        draggedItem.itemType === "wall" &&
        dropPreview &&
        !dropPreview.isValid
      ) {
        pointerDragRef.current = null;
        setDraggedSlot(null);
        setDropPreview(null);
        setRotationQuarterTurns(0);
        lastDragPositionRef.current = null;
        return;
      }
      const xPct = ((event.clientX - rect.left) / rect.width) * 100;
      const yPct = ((event.clientY - rect.top) / rect.height) * 100;
      const rotated = rotationQuarterTurns % 2 === 1;
      const widthCells = rotated ? draggedItem.heightCells : draggedItem.widthCells;
      const heightCells = rotated ? draggedItem.widthCells : draggedItem.heightCells;
      const wallOrientation = draggedItem.itemType === "wall"
        ? (rotated
            ? draggedItem.wallOrientation === "horizontal" ? "vertical" : "horizontal"
            : draggedItem.wallOrientation ?? (draggedItem.widthCells > draggedItem.heightCells ? "horizontal" : "vertical"))
        : undefined;
      onZoneMove(sourceId, xPct, yPct, widthCells, heightCells, wallOrientation, rotationQuarterTurns);
    }

    pointerDragRef.current = null;
    setDraggedSlot(null);
    setDropPreview(null);
    setRotationQuarterTurns(0);
    lastDragPositionRef.current = null;
  };

  const handleResizePointerDown = (
    event: React.PointerEvent<HTMLButtonElement>,
    slot: PhysicalPallet,
    corner: ResizeCorner,
  ) => {
    if (!isAdminMode || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    const isWall = slot.itemType === "wall";
    const wallOrientation = isWall
      ? slot.wallOrientation ?? (slot.widthCells > slot.heightCells ? "horizontal" : "vertical")
      : undefined;
    const startColumn = Math.round(
      slot.xPos / 100 * gridSize.columns -
        (isWall && wallOrientation === "vertical" ? 0 : slot.widthCells / 2),
    );
    const startRow = Math.round(
      slot.yPos / 100 * gridSize.rows -
        (isWall && wallOrientation === "horizontal" ? 0 : slot.heightCells / 2),
    );
    resizeDragRef.current = {
      pointerId: event.pointerId,
      slotId: slot.id,
      corner,
      startColumn,
      startRow,
      anchorColumn: startColumn + slot.widthCells - 1,
      anchorRow: startRow + slot.heightCells - 1,
      column: startColumn,
      row: startRow,
      widthCells: slot.widthCells,
      heightCells: slot.heightCells,
      isWall,
      wallOrientation,
      isValid: true,
    };
  };

  const handleResizePointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const resize = resizeDragRef.current;
    const canvas = canvasRef.current;
    if (!resize || resize.pointerId !== event.pointerId || !canvas) return;
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const column = Math.max(0, Math.min(
      gridSize.columns - 1,
      Math.floor((event.clientX - rect.left) / rect.width * gridSize.columns),
    ));
    const row = Math.max(0, Math.min(
      gridSize.rows - 1,
      Math.floor((event.clientY - rect.top) / rect.height * gridSize.rows),
    ));
    const fromWest = resize.corner === "nw" || resize.corner === "sw";
    const fromNorth = resize.corner === "nw" || resize.corner === "ne";
    let footprintColumn = resize.startColumn;
    let footprintRow = resize.startRow;
    let widthCells = resize.widthCells;
    let heightCells = resize.heightCells;

    if (!resize.isWall || resize.wallOrientation === "horizontal") {
      const left = fromWest
        ? Math.min(resize.anchorColumn, column)
        : resize.startColumn;
      const right = fromWest
        ? resize.anchorColumn
        : Math.max(resize.startColumn, column);
      footprintColumn = left;
      widthCells = right - left + 1;
    }
    if (!resize.isWall || resize.wallOrientation === "vertical") {
      const top = fromNorth
        ? Math.min(resize.anchorRow, row)
        : resize.startRow;
      const bottom = fromNorth
        ? resize.anchorRow
        : Math.max(resize.startRow, row);
      footprintRow = top;
      heightCells = bottom - top + 1;
    }

    widthCells = Math.min(widthCells, gridSize.columns - footprintColumn);
    heightCells = Math.min(heightCells, gridSize.rows - footprintRow);
    const footprint = {
      column: footprintColumn,
      row: footprintRow,
      widthCells,
      heightCells,
      wallOrientation: resize.wallOrientation,
    };
    const slot = slots.find((item) => item.id === resize.slotId);
    const position = slot
      ? resize.isWall
        ? getWallPositionForFootprint(activeBay, footprint)
        : getPositionForFootprint(slots, activeBay, footprint, slot.id)
      : null;
    const wallOverlaps = resize.isWall && position
      ? slots.some((other) =>
          other.itemType === "wall" &&
          other.id !== resize.slotId &&
          wallsOverlapCollinearly(
            { ...position, widthCells, heightCells, wallOrientation: resize.wallOrientation },
            other,
            activeBay,
          )
        )
      : false;
    let shelfContentsFit = true;
    if (slot && hasLevels(slot.itemType)) {
      const contents = shelfContents.filter((pallet) => pallet.parentId === slot.id);
      shelfContentsFit =
        contents.length <= widthCells * heightCells * getLevelCount(slot) &&
        mapShelfContentsToFootprint(
          contents,
          slot.widthCells,
          slot.heightCells,
          widthCells,
          heightCells,
        ) !== null;
    }

    resize.column = footprintColumn;
    resize.row = footprintRow;
    resize.widthCells = widthCells;
    resize.heightCells = heightCells;
    resize.isValid = Boolean(position) && shelfContentsFit && !wallOverlaps;
    const fallbackX = resize.isWall && resize.wallOrientation === "vertical"
      ? footprintColumn / gridSize.columns * 100
      : (footprintColumn + widthCells / 2) / gridSize.columns * 100;
    const fallbackY = resize.isWall && resize.wallOrientation === "horizontal"
      ? footprintRow / gridSize.rows * 100
      : (footprintRow + heightCells / 2) / gridSize.rows * 100;
    const xPct = position?.xPos ?? fallbackX;
    const yPct = position?.yPos ?? fallbackY;
    setDropPreview({
      xPct,
      yPct,
      widthCells,
      heightCells,
      isValid: resize.isValid,
      isWall: resize.isWall,
      wallOrientation: resize.wallOrientation,
    });
  };

  const finishResize = (event: React.PointerEvent<HTMLButtonElement>, apply: boolean) => {
    const resize = resizeDragRef.current;
    if (!resize || resize.pointerId !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const slot = slots.find((item) => item.id === resize.slotId);
    const sizeChanged = slot &&
      (slot.widthCells !== resize.widthCells || slot.heightCells !== resize.heightCells);
    if (apply && sizeChanged && resize.isValid) {
      onResizeItem(resize.slotId, {
        column: resize.column,
        row: resize.row,
        widthCells: resize.widthCells,
        heightCells: resize.heightCells,
        wallOrientation: resize.wallOrientation,
      });
    }
    resizeDragRef.current = null;
    setDropPreview(null);
  };

  const handleCanvasDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setDropPreview(null);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    suppressBackgroundClickRef.current = false;
    if (e.button !== 0 || (e.target as HTMLElement).closest("button, [data-no-pan]")) return;

    const viewport = e.currentTarget;
    if (isAdminMode && isPlacingItem) {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const column = Math.max(0, Math.min(gridSize.columns - 1, Math.floor((e.clientX - rect.left) / rect.width * gridSize.columns)));
      const row = Math.max(0, Math.min(gridSize.rows - 1, Math.floor((e.clientY - rect.top) / rect.height * gridSize.rows)));
      placementStartRef.current = {
        pointerId: e.pointerId,
        column,
        row,
        startX: e.clientX,
        startY: e.clientY,
        axis: null,
      };
      onFootprintChange({ column, row, widthCells: 1, heightCells: 1 });
      viewport.setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }

    panStartRef.current = {
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      scrollLeft: viewport.scrollLeft,
      scrollTop: viewport.scrollTop,
    };
    viewport.setPointerCapture(e.pointerId);
    viewport.classList.add(styles.panning);
    e.preventDefault();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const placementStart = placementStartRef.current;
    const canvas = canvasRef.current;
    if (placementStart?.pointerId === e.pointerId && canvas) {
      const rect = canvas.getBoundingClientRect();
      const column = Math.max(0, Math.min(gridSize.columns - 1, Math.floor((e.clientX - rect.left) / rect.width * gridSize.columns)));
      const row = Math.max(0, Math.min(gridSize.rows - 1, Math.floor((e.clientY - rect.top) / rect.height * gridSize.rows)));
      const left = Math.min(placementStart.column, column);
      const top = Math.min(placementStart.row, row);
      if (isWallPlacement) {
        const deltaX = Math.abs(e.clientX - placementStart.startX);
        const deltaY = Math.abs(e.clientY - placementStart.startY);
        const axisThreshold = 12;
        if (Math.max(deltaX, deltaY) > axisThreshold) {
          const nextAxis = deltaX >= deltaY * 1.15
            ? "horizontal"
            : deltaY >= deltaX * 1.15
              ? "vertical"
              : placementStart.axis;
          if (nextAxis) placementStart.axis = nextAxis;
        }
      }
      const wallAxis = placementStart.axis;
      let footprint = {
        column: wallAxis === "vertical" ? placementStart.column : left,
        row: wallAxis === "horizontal" ? placementStart.row : top,
        widthCells: wallAxis === "vertical" ? 1 : Math.abs(column - placementStart.column) + 1,
        heightCells: wallAxis === "horizontal" ? 1 : Math.abs(row - placementStart.row) + 1,
        wallOrientation: wallAxis ?? undefined,
      };
      if (isWallPlacement && wallAxis) {
        footprint = stopWallAtCollision(
          placementStart.column,
          placementStart.row,
          column,
          row,
          wallAxis,
          slots,
          activeBay,
        );
      }
      onFootprintChange({
        ...footprint,
      });
      return;
    }

    const panStart = panStartRef.current;
    if (!panStart || panStart.pointerId !== e.pointerId) return;

    if (Math.abs(e.clientX - panStart.x) > 4 || Math.abs(e.clientY - panStart.y) > 4) {
      suppressBackgroundClickRef.current = true;
    }
    e.currentTarget.scrollLeft = panStart.scrollLeft - (e.clientX - panStart.x);
    e.currentTarget.scrollTop = panStart.scrollTop - (e.clientY - panStart.y);
  };

  const handleViewportClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (suppressBackgroundClickRef.current) {
      suppressBackgroundClickRef.current = false;
      return;
    }

    const target = e.target as HTMLElement;
    if (target.closest("[data-floor-slot-id], [data-no-pan], button, input, select, textarea, a")) return;
    if (!isPlacingItem) {
      onClearSelection();
      onFootprintChange(null);
    }
  };

  const finishPan = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panStartRef.current?.pointerId !== e.pointerId) return;
    panStartRef.current = null;
    e.currentTarget.classList.remove(styles.panning);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (placementStartRef.current?.pointerId === e.pointerId) {
      handlePointerMove(e);
      placementStartRef.current = null;
      suppressBackgroundClickRef.current = true;
      onFinishPlacement();
      return;
    }
    finishPan(e);
  };

  const handlePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (placementStartRef.current?.pointerId === e.pointerId) {
      placementStartRef.current = null;
      onFootprintChange(null);
      onFinishPlacement();
      return;
    }
    finishPan(e);
  };

  const query = searchQuery.trim().toLowerCase();
  const expandedShelves = expandedShelfIds
    .map((shelfId) => slots.find((slot) => slot.id === shelfId))
    .filter((shelf): shelf is PhysicalPallet => Boolean(shelf));
  const storedByShelf = new Map<string, PhysicalPallet[]>();
  for (const pallet of shelfContents) {
    if (!pallet.parentId) continue;
    const list = storedByShelf.get(pallet.parentId);
    if (list) list.push(pallet);
    else storedByShelf.set(pallet.parentId, [pallet]);
  }
  const matchesQuery = (pallet: PhysicalPallet) => matchesSearchQuery(pallet, query);
  const wallPlacementPosition = isWallPlacement && pendingFootprint
    ? getWallPositionForFootprint(activeBay, pendingFootprint)
    : null;

  return (
    <section
      className={`${styles.fullscreenSection} ${isFullscreen ? styles.fullscreenCanvas : ""} ${
        fullscreenTransition === "entering"
          ? styles.fullscreenEntering
          : fullscreenTransition === "exiting"
            ? styles.fullscreenExiting
            : ""
      } min-w-0`}
    >
      <FloorNav
        activeBay={activeBay}
        onBayChange={onBayChange}
        searchMatchBayIds={searchMatchBayIds}
      />
      <div className="mb-2 flex justify-end">
        <span className="font-mono text-xs text-gray-500">{gridSize.columns} columns x {gridSize.rows} rows</span>
      </div>
      <div className={styles.viewportToolbar} role="toolbar" aria-label="Floor map controls" data-no-pan>
        <label className={styles.toolbarSearchGroup}>
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
            <circle cx="10.8" cy="10.8" r="6.3" />
            <path d="m15.5 15.5 4 4" />
          </svg>
          <input
            type="search"
            value={searchQuery}
            maxLength={MAX_SEARCH_QUERY_LENGTH}
            onChange={(e) => onSearchChange(e.currentTarget.value.slice(0, MAX_SEARCH_QUERY_LENGTH))}
            placeholder="Search ID, project, name, notes..."
            aria-label="Search by item ID, project, name, or notes"
            className={styles.toolbarSearch}
          />
        </label>
        <div className={styles.toolbarActions}>
          <div className={styles.toolbarGroup}>
            <button
              type="button"
              onClick={onToggleAdmin}
              className={`${styles.toolbarButton} ${isAdminMode ? styles.activeToolbarButton : ""}`}
              aria-pressed={isAdminMode}
            >
              {isAdminMode ? "Exit edit" : "Edit layout"}
            </button>
          </div>
          <div className={styles.toolbarGroup}>
            <div
              ref={zoomControlsRef}
              className={`${styles.zoomControls} pointer-events-auto flex items-center gap-1 rounded-md border border-gray-700 bg-gray-800 p-1`}
              role="group"
              aria-label="Map zoom controls"
              title="Use the buttons or scroll over these controls to change zoom"
            >
              <button
                type="button"
                className="min-h-10 min-w-10 rounded text-lg font-semibold leading-none text-gray-200 hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-400"
                onClick={() => changeZoom(zoomLevel - ZOOM_STEP)}
                disabled={zoomLevel <= MIN_ZOOM}
                aria-label="Zoom out"
                title="Zoom out"
              >
                -
              </button>
              <span
                className={styles.zoomReadout}
                aria-label={`Zoom ${zoomLevel} percent. Scroll here to adjust zoom.`}
                aria-live="polite"
              >
                {zoomLevel}%
              </span>
              <button
                type="button"
                className="min-h-10 min-w-10 rounded text-lg font-semibold leading-none text-gray-200 hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-400"
                onClick={() => changeZoom(zoomLevel + ZOOM_STEP)}
                disabled={zoomLevel >= MAX_ZOOM}
                aria-label="Zoom in"
                title="Zoom in"
              >
                +
              </button>
              <button
                type="button"
                className="min-h-10 rounded px-2.5 text-xs font-semibold text-gray-300 hover:bg-gray-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-400"
                onClick={() => changeZoom(100)}
                aria-label="Reset zoom to 100%"
                title="Reset zoom"
              >
                Reset
              </button>
            </div>
          </div>
          <div className={styles.toolbarGroup}>
            <button
              type="button"
              onClick={() => setIsGridVisible((visible) => !visible)}
              className={`${styles.panelToggle} ${isGridVisible ? styles.activeGridToggle : ""}`}
              aria-pressed={isGridVisible}
              aria-label={`${isGridVisible ? "Hide" : "Show"} floor grid`}
              title={`Grid ${isGridVisible ? "on" : "off"}`}
            >
              <span className={styles.toggleIconStack} aria-hidden="true">
                <LuGrid2X2Check className={isGridVisible ? styles.toggleIconActive : styles.toggleIconInactive} />
                <LuGrid2X2X className={isGridVisible ? styles.toggleIconInactive : styles.toggleIconActive} />
              </span>
            </button>
            <button
              type="button"
              className={`${styles.panelToggle} ${isFloorLegendOpen ? styles.activePanelToggle : ""}`}
              onClick={() => setIsFloorLegendOpen((open) => !open)}
              aria-expanded={isFloorLegendOpen}
              aria-controls="floor-plan-key"
              aria-label={`${isFloorLegendOpen ? "Hide" : "Show"} floor plan key`}
              title={`${isFloorLegendOpen ? "Hide" : "Show"} floor plan key`}
            >
              <svg
                aria-hidden="true"
                focusable="false"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                className={isFloorLegendOpen ? styles.legendToggleOpen : ""}
              >
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
            <button
              type="button"
              className={`${styles.panelToggle} ${isInspectorOpen ? styles.activePanelToggle : ""}`}
              onClick={onToggleInspector}
              aria-expanded={isInspectorOpen}
              aria-controls="floor-inspector"
              aria-label="Inspector panel"
              title={`${isInspectorOpen ? "Hide" : "Show"} inspector (I)`}
            >
              <span className={styles.toggleIconStack} aria-hidden="true">
                <BsLayoutSidebar className={isInspectorOpen ? styles.toggleIconActive : styles.toggleIconInactive} />
                <BsLayoutSidebarReverse className={isInspectorOpen ? styles.toggleIconInactive : styles.toggleIconActive} />
              </span>
            </button>
            <button
              type="button"
              className={`${styles.panelToggle} ${isFullscreen ? styles.activeGridToggle : ""}`}
              onClick={() => void toggleFullscreen()}
              aria-label={isFullscreen ? "Exit fullscreen floor plan" : "View fullscreen floor plan"}
              aria-pressed={isFullscreen}
              title={isFullscreen ? "Exit fullscreen floor plan" : "View fullscreen floor plan"}
            >
              <span className={styles.toggleIconStack} aria-hidden="true">
                <RiFullscreenExitLine className={isFullscreen ? styles.toggleIconActive : styles.toggleIconInactive} />
                <RiFullscreenFill className={isFullscreen ? styles.toggleIconInactive : styles.toggleIconActive} />
              </span>
            </button>
          </div>
        </div>
      </div>
      {fullscreenError && <span className={`${styles.toolbarStatus} mb-2 text-xs text-rose-300`} role="status">{fullscreenError}</span>}
      <div
        ref={viewportRef}
        role="region"
        aria-label={`Bay ${activeBay.slice(-1)} floor map`}
        tabIndex={0}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
        onLostPointerCapture={handlePointerCancel}
        onClick={handleViewportClick}
        className={`${styles.viewport} ${isPlacingItem ? styles.placementMode : ""} w-full overflow-auto overscroll-contain rounded-xl border shadow-inner ${
          isAdminMode
          ? "bg-gray-950 border-amber-500/50"
            : "bg-gray-950 border-gray-800"
        }`}
      >
        <div
          className={styles.mapStage}
          style={{
            width: gridSize.columns * cellWidth,
          }}
        >
          {previousBay && (
            <div className={`${styles.flowIndicator} ${styles.flowIndicatorUp}`} data-no-pan aria-label={`Flow from ${previousBay}`}>
              <BiSolidUpArrow aria-hidden="true" />
              <span>{previousBay}</span>
            </div>
          )}
          <div
            ref={canvasRef}
            onDragOver={handleCanvasDragOver}
            onDragLeave={handleCanvasDragLeave}
            onDrop={handleDrop}
            className={`${styles.mapCanvas} ${isGridVisible ? styles.blueprint : ""}`}
            style={{
              width: "100%",
              height: gridSize.rows * cellHeight,
              backgroundSize: `${cellWidth}px ${cellHeight}px`,
            }}
          >
            {pendingFootprint && (
              <div
                aria-hidden="true"
                className={`${styles.placementPreview} ${isWallPlacement ? styles.wallPlacementPreview : ""} ${
                  placementAvailable ? styles.placementAvailable : styles.placementBlocked
                }`}
                style={{
                  left: `${wallPlacementPosition?.xPos ?? pendingFootprint.column / gridSize.columns * 100}%`,
                  top: `${wallPlacementPosition?.yPos ?? pendingFootprint.row / gridSize.rows * 100}%`,
                  width: isWallPlacement
                    ? pendingFootprint.wallOrientation === "horizontal"
                      ? `${pendingFootprint.widthCells / gridSize.columns * 100}%`
                      : "10px"
                    : `${pendingFootprint.widthCells / gridSize.columns * 100}%`,
                  height: isWallPlacement
                    ? pendingFootprint.wallOrientation === "horizontal"
                      ? "10px"
                      : `${pendingFootprint.heightCells / gridSize.rows * 100}%`
                    : `${pendingFootprint.heightCells / gridSize.rows * 100}%`,
                }}
              />
            )}

            {dropPreview && (
              <div
                aria-hidden="true"
                className={`${styles.dropPreview} ${dropPreview.isWall ? styles.wallDropPreview : ""} ${
                  dropPreview.isValid ? styles.dropPreviewAvailable : styles.dropPreviewBlocked
                }`}
                style={{
                  left: `${dropPreview.xPct}%`,
                  top: `${dropPreview.yPct}%`,
                  width: dropPreview.isWall
                    ? dropPreview.wallOrientation === "horizontal"
                      ? `${dropPreview.widthCells / gridSize.columns * 100}%`
                      : "10px"
                    : `${dropPreview.widthCells / gridSize.columns * 100}%`,
                  height: dropPreview.isWall
                    ? dropPreview.wallOrientation === "horizontal"
                      ? "10px"
                      : `${dropPreview.heightCells / gridSize.rows * 100}%`
                    : `${dropPreview.heightCells / gridSize.rows * 100}%`,
                }}
              />
            )}

            {slots.map((slot) => (
              <PalletSlot
                key={slot.id}
                slot={slot}
                isAdminMode={isAdminMode}
                isSelected={selectedSlot?.id === slot.id}
                matchesSearch={query !== "" && (matchesQuery(slot) || (storedByShelf.get(slot.id) ?? []).some(matchesQuery))}
                scale={canvasScale}
                storedCount={storedByShelf.get(slot.id)?.length ?? 0}
                isExpanded={expandedShelfIds.includes(slot.id)}
                onSelect={(slot) => {
                  if (suppressItemClickRef.current === slot.id) return;
                  onSelect(slot);
                }}
                onPalletDrop={onPalletDrop}
                onItemDragStart={(dragged) => {
                  setDraggedSlot(dragged);
                  setDropPreview(null);
                  setRotationQuarterTurns(0);
                  lastDragPositionRef.current = null;
                }}
                onItemDragEnd={() => {
                  pointerDragRef.current = null;
                  setDraggedSlot(null);
                  setDropPreview(null);
                  setRotationQuarterTurns(0);
                  lastDragPositionRef.current = null;
                }}
                onItemPointerDown={handleItemPointerDown}
                onItemPointerMove={handleItemPointerMove}
                onItemPointerUp={handleItemPointerUp}
                onResizePointerDown={handleResizePointerDown}
                onResizePointerMove={handleResizePointerMove}
                onResizePointerUp={(event) => finishResize(event, true)}
                onResizePointerCancel={(event) => finishResize(event, false)}
              />
            ))}

            {expandedShelves.map((shelf) => (
              <ShelfView
                key={shelf.id}
                shelf={shelf}
                contents={storedByShelf.get(shelf.id) ?? []}
                selectedId={selectedSlot?.id ?? null}
                query={query}
                isAdminMode={isAdminMode}
                isPlacingItem={isPlacingItem}
                selectedShelfPlacement={selectedShelfPlacement}
                scale={canvasScale}
                canvasWidth={gridSize.columns * cellWidth}
                canvasHeight={gridSize.rows * cellHeight}
                onClose={() => onCloseShelf(shelf.id)}
                onSelect={onSelect}
                onDropPallet={(sourceId, level, column, row) => onShelfDrop(sourceId, shelf.id, level, column, row)}
                onSelectShelfSlot={(level, column, row) => onSelectShelfSlot(shelf.id, level, column, row)}
                onPalletDragStart={(pallet) => {
                  setDraggedSlot(pallet);
                  setDropPreview(null);
                }}
                onPalletDragEnd={() => {
                  setDraggedSlot(null);
                  setDropPreview(null);
                }}
                onDragEnter={() => setDropPreview(null)}
              />
            ))}
          </div>
          {nextBay && (
            <div className={`${styles.flowIndicator} ${styles.flowIndicatorDown}`} data-no-pan aria-label={`Flow to ${nextBay}`}>
              <BiSolidDownArrow aria-hidden="true" />
              <span>{nextBay}</span>
            </div>
          )}
        </div>
      </div>
      <div
        className={`${styles.floorLegendCollapse} ${isFloorLegendOpen ? "" : styles.floorLegendCollapsed}`}
        aria-hidden={!isFloorLegendOpen}
        inert={!isFloorLegendOpen}
      >
        <section
          id="floor-plan-key"
          aria-labelledby="floor-plan-key-title"
          className={`${styles.floorLegend} rounded-xl border border-gray-700 bg-gray-900 p-4`}
        >
          <h2 id="floor-plan-key-title" className="mb-4 text-sm font-semibold text-gray-100">
            Floor Plan Key
          </h2>
          <div className={styles.floorLegendColumns}>
            <div className={styles.floorLegendGroup}>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">
                Pallet status
              </h3>
              <ul className={styles.floorLegendList}>
                {PALLET_STATUSES.map((status) => (
                  <li key={status} className={styles.floorLegendItem}>
                    <span
                      aria-hidden="true"
                      className={`${styles.legendSwatch} ${itemStyles.pallet} ${PALLET_STATUS_STYLES[status]}`}
                    >
                      {PALLET_STATUS_GLYPHS[status] && (
                        <span className={PALLET_STATUS_BADGES[status] ?? ""}>
                          {PALLET_STATUS_GLYPHS[status]}
                        </span>
                      )}
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-gray-100">{PALLET_STATUS_LABELS[status]}</p>
                      <p className="text-[11px] leading-snug text-gray-400">
                        {PALLET_STATUS_DESCRIPTIONS[status]}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
            <div className={styles.floorLegendGroup}>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-400">
                Floor objects
              </h3>
              <ul className={styles.floorLegendList}>
                {FLOOR_ITEM_TYPES.filter((itemType) => itemType !== "pallet").map((itemType) => (
                  <li key={itemType} className={styles.floorLegendItem}>
                    <span
                      aria-hidden="true"
                      className={`${styles.legendSwatch} ${FLOOR_ITEM_STYLES[itemType]}`}
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-gray-100">{FLOOR_ITEM_LABELS[itemType]}</p>
                      <p className="text-[11px] leading-snug text-gray-400">
                        {FLOOR_ITEM_DESCRIPTIONS[itemType]}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      </div>
    </section>
  );
}