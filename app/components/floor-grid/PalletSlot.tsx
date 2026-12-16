import {
  FLOOR_ITEM_LABELS,
  getLevelCount,
  PALLET_STATUS_GLYPHS,
  PALLET_STATUS_LABELS,
  type PhysicalPallet,
  type ResizeCorner,
} from "./types";
import { CELL_HEIGHT, CELL_WIDTH } from "./layoutPositions";
import styles from "./PalletSlot.module.css";
import {
  FLOOR_ITEM_STYLES,
  PALLET_STATUS_BADGES,
  PALLET_STATUS_STYLES,
} from "./floorItemStyles";

const RESIZE_CORNERS = [
  { corner: "nw", label: "top left", className: styles.resizeHandleNorthWest },
  { corner: "ne", label: "top right", className: styles.resizeHandleNorthEast },
  { corner: "sw", label: "bottom left", className: styles.resizeHandleSouthWest },
  { corner: "se", label: "bottom right", className: styles.resizeHandleSouthEast },
] as const;

interface Props {
  slot: PhysicalPallet;
  isAdminMode: boolean;
  isSelected: boolean;
  matchesSearch: boolean;
  scale: number;
  storedCount: number;
  isExpanded: boolean;
  onSelect: (slot: PhysicalPallet) => void;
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

export default function PalletSlot({
  slot, isAdminMode, isSelected, matchesSearch, scale, storedCount, isExpanded,
  onSelect, onPalletDrop, onItemDragStart, onItemDragEnd,
  onItemPointerDown, onItemPointerMove, onItemPointerUp,
  onResizePointerDown, onResizePointerMove, onResizePointerUp, onResizePointerCancel,
}: Props) {
  const levelCount = getLevelCount(slot);
  const isContainer = levelCount > 0;
  const capacity = slot.widthCells * slot.heightCells * levelCount;
  const status = slot.status ?? "empty";
  const isWall = slot.itemType === "wall";
  const isHorizontalWall = isWall &&
    (slot.wallOrientation
      ? slot.wallOrientation === "horizontal"
      : slot.widthCells > slot.heightCells);
  const wallThickness = 10;
  const wallWidth = isHorizontalWall ? slot.widthCells * CELL_WIDTH + wallThickness : wallThickness;
  const wallHeight = isHorizontalWall ? wallThickness : slot.heightCells * CELL_HEIGHT + wallThickness;
  const resizeCorners = isWall
    ? RESIZE_CORNERS.filter(({ corner }) =>
        isHorizontalWall
          ? corner === "nw" || corner === "ne"
          : corner === "nw" || corner === "sw"
      )
    : RESIZE_CORNERS;

  const handleDragStart = (e: React.DragEvent) => {
    e.dataTransfer.setData("text/source-id", slot.id);
    e.dataTransfer.setData("text/drag-type", isAdminMode ? "move-zone" : "move-payload");
    onItemDragStart(slot);

    const button = e.currentTarget;
    const rect = button.getBoundingClientRect();
    const dragImage = button.cloneNode(true) as HTMLButtonElement;
    dragImage.style.position = "fixed";
    dragImage.style.left = `${rect.left}px`;
    dragImage.style.top = `${rect.top}px`;
    dragImage.style.zIndex = "-1";
    dragImage.style.pointerEvents = "none";
    dragImage.style.transform = `scale(${scale})`;
    dragImage.style.transformOrigin = "top left";
    document.body.appendChild(dragImage);
    e.dataTransfer.setDragImage(
      dragImage,
      (e.clientX - rect.left) * scale,
      (e.clientY - rect.top) * scale,
    );
    window.setTimeout(() => dragImage.remove(), 0);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const dragType = e.dataTransfer.getData("text/drag-type");
    const sourceId = e.dataTransfer.getData("text/source-id");
    if (isAdminMode || dragType !== "move-payload" || slot.itemType !== "pallet") return;
    e.stopPropagation();
    onPalletDrop(sourceId, slot);
  };

  return (
    <div
      style={{
        left: `${slot.xPos}%`,
        top: `${slot.yPos}%`,
        ...(scale === 1 ? {} : { transform: `translate(-50%, -50%) scale(${scale})` }),
      }}
      data-floor-slot-id={slot.id}
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDrop}
      onDragEnd={onItemDragEnd}
      className={`${styles.positioner} ${isWall ? styles.wallPositioner : ""}`}
    >
      <button
        type="button"
        aria-expanded={isContainer ? isExpanded : undefined}
        aria-label={slot.itemType === "pallet"
          ? `${slot.id}, ${PALLET_STATUS_LABELS[status]}${slot.projectId ? `, ${slot.projectId}` : ""}`
          : isWall
            ? "Wall"
            : slot.id}
        title={slot.itemType === "pallet"
          ? `${PALLET_STATUS_LABELS[status]}${slot.projectId ? ` · ${slot.projectId}` : ""}`
          : undefined}
        onClick={() => onSelect(slot)}
        draggable={slot.itemType === "pallet" && slot.isOccupied}
        onDragStart={handleDragStart}
        onPointerDown={(event) => {
          if (isAdminMode && !(slot.itemType === "pallet" && slot.isOccupied)) {
            onItemPointerDown(event, slot);
          }
        }}
        onPointerMove={(event) => {
          if (isAdminMode && !(slot.itemType === "pallet" && slot.isOccupied)) {
            onItemPointerMove(event);
          }
        }}
        onPointerUp={(event) => {
          if (isAdminMode && !(slot.itemType === "pallet" && slot.isOccupied)) {
            onItemPointerUp(event);
          }
        }}
        onPointerCancel={() => {
          if (isAdminMode && !(slot.itemType === "pallet" && slot.isOccupied)) {
            onItemDragEnd();
          }
        }}
        style={{
          width: `${isWall ? wallWidth : Math.max(32, slot.widthCells * CELL_WIDTH - 8)}px`,
          height: `${isWall ? wallHeight : Math.max(28, slot.heightCells * CELL_HEIGHT - 8)}px`,
        }}
        className={`${styles.slotButton} ${FLOOR_ITEM_STYLES[slot.itemType]} ${
          slot.itemType === "pallet" ? PALLET_STATUS_STYLES[status] : ""
        } shadow-lg ${
          isAdminMode
            ? "cursor-move"
            : slot.itemType === "pallet"
              ? slot.isOccupied
                ? "cursor-grab active:cursor-grabbing"
                : "cursor-pointer"
              : "cursor-pointer"
        } ${isSelected && !isWall ? "ring-2 ring-emerald-400 z-10 scale-105" : ""} ${
          matchesSearch ? styles.searchMatch : ""
        }`}
      >
        {!isWall && <div className="flex justify-between items-start w-full">
          <span className="text-[9px] font-mono bg-gray-950/80 text-gray-100 px-1 rounded font-bold truncate max-w-[70px]">
            {slot.id}
          </span>
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              isAdminMode ? "bg-amber-300" : slot.isOccupied ? "bg-amber-300 animate-pulse" : "bg-white/70"
            }`}
          ></span>
        </div>}
        {isWall ? null : slot.itemType === "pallet" ? (
          <div className={styles.palletCardDetails}>
            <span className={`${styles.palletStatusLabel} truncate`}>
              {PALLET_STATUS_GLYPHS[status] && (
                <span
                  aria-hidden="true"
                  className={PALLET_STATUS_BADGES[status] ?? ""}
                >
                  {PALLET_STATUS_GLYPHS[status]}
                </span>
              )}
              <span className="truncate">{PALLET_STATUS_LABELS[status]}</span>
            </span>
            {slot.projectId && (
              <span className={styles.palletProjectId}>ID: {slot.projectId}</span>
            )}
          </div>
        ) : (
          <span className="truncate text-[9px] font-medium">
            {isContainer
              ? `${storedCount}/${capacity} stored ${isExpanded ? "\u25B4" : "\u25BE"}`
              : FLOOR_ITEM_LABELS[slot.itemType]}
          </span>
        )}
      </button>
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