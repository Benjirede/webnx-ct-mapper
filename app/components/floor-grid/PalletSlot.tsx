import {
  getLevelCount,
  PALLET_STATUS_LABELS,
  type PhysicalPallet,
  type ResizeCorner,
} from "./types";
import { CELL_HEIGHT, CELL_WIDTH } from "./layoutPositions";
import styles from "./PalletSlot.module.css";
import { FLOOR_ITEM_STYLES, PALLET_STATUS_STYLES } from "./floorItemStyles";

// All item sizes are in pixels.
const WALL_THICKNESS = 10; 
const ITEM_GAP = 8; 
const MIN_ITEM_WIDTH = 32; 
const MIN_ITEM_HEIGHT = 28;

// corners for resizing items
const RESIZE_CORNERS = [
  { corner: "nw", label: "top left", className: styles.resizeHandleNorthWest },
  { corner: "ne", label: "top right", className: styles.resizeHandleNorthEast },
  { corner: "sw", label: "bottom left", className: styles.resizeHandleSouthWest },
  { corner: "se", label: "bottom right", className: styles.resizeHandleSouthEast },
] as const;

// Walls only stretch along their length, so they get one handle at each end.
const HORIZONTAL_WALL_CORNERS = RESIZE_CORNERS.filter(
  ({ corner }) => corner === "nw" || corner === "ne",
);
const VERTICAL_WALL_CORNERS = RESIZE_CORNERS.filter(
  ({ corner }) => corner === "nw" || corner === "sw",
);

/** Uses  saved orientation if present, guesses based on the item's width and height. */
function isHorizontalWall(slot: PhysicalPallet) {
  return slot.wallOrientation
    ? slot.wallOrientation === "horizontal"
    : slot.widthCells > slot.heightCells;
}

/** On-screen size of an item, converted from grid cells. */
function getItemSize(slot: PhysicalPallet) {
  if (slot.itemType === "wall") {
    // The extra thickness lets the ends of joining walls overlap at corners.
    return isHorizontalWall(slot)
      ? { width: slot.widthCells * CELL_WIDTH + WALL_THICKNESS, height: WALL_THICKNESS }
      : { width: WALL_THICKNESS, height: slot.heightCells * CELL_HEIGHT + WALL_THICKNESS };
  }

  return {
    width: Math.max(MIN_ITEM_WIDTH, slot.widthCells * CELL_WIDTH - ITEM_GAP),
    height: Math.max(MIN_ITEM_HEIGHT, slot.heightCells * CELL_HEIGHT - ITEM_GAP),
  };
}

/**
 * Replaces the browser's default drag preview with a copy that matches the
 * item's on-screen scale.
 */
function setScaledDragImage(event: React.DragEvent, scale: number) {
  const source = event.currentTarget;
  const rect = source.getBoundingClientRect();
  const preview = source.cloneNode(true) as HTMLElement;

  Object.assign(preview.style, {
    position: "fixed",
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    zIndex: "-1",
    pointerEvents: "none",
    transform: `scale(${scale})`,
    transformOrigin: "top left",
  });

  document.body.appendChild(preview);
  event.dataTransfer.setDragImage(
    preview,
    (event.clientX - rect.left) * scale,
    (event.clientY - rect.top) * scale,
  );
  // The copy must be in the DOM while the browser captures it, so remove it after.
  window.setTimeout(() => preview.remove(), 0);
}

interface Props {
  slot: PhysicalPallet;
  isAdminMode: boolean;
  isSelected: boolean;
  matchesSearch: boolean;
  /** Visual scale of the item; 1 means unscaled. */
  scale: number;
  /** How many of a shelf or rack's spaces are filled. */
  storedCount: number;
  /** Whether a shelf or rack is currently opened. */
  isExpanded: boolean;
  onSelect: (slot: PhysicalPallet) => void;
  /** A pallet's contents were dropped onto this one (view mode only). */
  onPalletDrop: (sourceId: string, target: PhysicalPallet) => void;
  onItemDragStart: (slot: PhysicalPallet) => void;
  onItemDragEnd: () => void;
  onItemPointerDown: (event: React.PointerEvent<HTMLButtonElement>, slot: PhysicalPallet) => void;
  onItemPointerMove: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onItemPointerUp: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onResizePointerDown: (event: React.PointerEvent<HTMLButtonElement>, slot: PhysicalPallet, corner: ResizeCorner) => void;
  onResizePointerMove: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onResizePointerUp: (event: React.PointerEvent<HTMLButtonElement>) => void;
  onResizePointerCancel: (event: React.PointerEvent<HTMLButtonElement>) => void;
}

/** A single item on the floor plan: pallet, shelf, rack, desk, wall and so on. */
export default function PalletSlot({
  slot, isAdminMode, isSelected, matchesSearch, scale, storedCount, isExpanded,
  onSelect, onPalletDrop, onItemDragStart, onItemDragEnd,
  onItemPointerDown, onItemPointerMove, onItemPointerUp,
  onResizePointerDown, onResizePointerMove, onResizePointerUp, onResizePointerCancel,
}: Props) {
  const isPallet = slot.itemType === "pallet";
  const isWall = slot.itemType === "wall";
  const isOccupiedPallet = isPallet && slot.isOccupied;
  // Occupied pallets use native drag and drop; in admin mode, everything else
  // is moved with pointer events.
  const usesPointerMove = isAdminMode && !isOccupiedPallet;

  const levelCount = getLevelCount(slot);
  const isContainer = levelCount > 0;
  const capacity = slot.widthCells * slot.heightCells * levelCount;

  const status = slot.status ?? "empty";
  const statusLabel = PALLET_STATUS_LABELS[status];

  // Status isn't printed on the card, so expose it to screen readers and on hover.
  const ariaLabel = isPallet
    ? [slot.id, statusLabel, slot.projectId].filter(Boolean).join(", ")
    : isWall ? "Wall" : slot.id;
  const tooltip = isPallet
    ? [statusLabel, slot.projectId].filter(Boolean).join(" · ")
    : undefined;

  // Bottom line: stored count for shelves and racks, item ID for pallets.
  const bottomText = isContainer
    ? `${storedCount}/${capacity} ${isExpanded ? "\u25B4" : "\u25BE"}`
    : isPallet ? slot.projectId : undefined;

  const resizeCorners = !isWall
    ? RESIZE_CORNERS
    : isHorizontalWall(slot) ? HORIZONTAL_WALL_CORNERS : VERTICAL_WALL_CORNERS;

  const buttonClassName = [
    styles.slotButton,
    FLOOR_ITEM_STYLES[slot.itemType],
    isPallet && PALLET_STATUS_STYLES[status],
    isAdminMode ? styles.adminMode : isOccupiedPallet && styles.draggable,
    isSelected && !isWall && styles.selected,
    matchesSearch && styles.searchMatch,
  ].filter(Boolean).join(" ");

  const handleDragStart = (event: React.DragEvent) => {
    event.dataTransfer.setData("text/source-id", slot.id);
    event.dataTransfer.setData("text/drag-type", isAdminMode ? "move-zone" : "move-payload");
    onItemDragStart(slot);
    setScaledDragImage(event, scale);
  };

  const handleDrop = (event: React.DragEvent) => {
    event.preventDefault();
    const dragType = event.dataTransfer.getData("text/drag-type");
    const sourceId = event.dataTransfer.getData("text/source-id");
    // Anything not handled here keeps bubbling to the parent.
    if (isAdminMode || !isPallet || dragType !== "move-payload") return;
    event.stopPropagation();
    onPalletDrop(sourceId, slot);
  };

  return (
    <div
      // Position and size are calculated per item, so they stay inline.
      style={{
        left: `${slot.xPos}%`,
        top: `${slot.yPos}%`,
        transform: scale === 1 ? undefined : `translate(-50%, -50%) scale(${scale})`,
      }}
      data-floor-slot-id={slot.id}
      // Cancelling dragover is what allows a drop to happen.
      onDragOver={(event) => event.preventDefault()}
      onDrop={handleDrop}
      onDragEnd={onItemDragEnd}
      className={`${styles.positioner} ${isWall ? styles.wallPositioner : ""}`}
    >
      <button
        type="button"
        aria-expanded={isContainer ? isExpanded : undefined}
        aria-label={ariaLabel}
        title={tooltip}
        onClick={() => onSelect(slot)}
        draggable={isOccupiedPallet}
        onDragStart={handleDragStart}
        onPointerDown={usesPointerMove ? (event) => onItemPointerDown(event, slot) : undefined}
        onPointerMove={usesPointerMove ? onItemPointerMove : undefined}
        onPointerUp={usesPointerMove ? onItemPointerUp : undefined}
        onPointerCancel={usesPointerMove ? onItemDragEnd : undefined}
        style={getItemSize(slot)}
        className={buttonClassName}
      >
        {!isWall && (
          <>
            <span className={styles.itemName}>{slot.id}</span>
            {bottomText && <span className={styles.itemId}>{bottomText}</span>}
          </>
        )}
      </button>

      {/* Handles are siblings of the item button: buttons can't be nested. */}
      {isAdminMode && resizeCorners.map(({ corner, label, className }) => (
        <button
          key={corner}
          type="button"
          aria-label={`Resize ${slot.id} from the ${label} corner`}
          title={`Drag the ${label} corner to resize ${slot.id}`}
          onPointerDown={(event) => onResizePointerDown(event, slot, corner)}
          onPointerMove={onResizePointerMove}
          onPointerUp={onResizePointerUp}
          onPointerCancel={onResizePointerCancel}
          className={`${styles.resizeHandle} ${className}`}
        />
      ))}
    </div>
  );
}