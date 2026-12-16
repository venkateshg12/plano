"use client";

import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Handle, NodeResizer, Position, useReactFlow, type NodeProps } from "@xyflow/react";
import { DEFAULT_FONT_SIZE, DEFAULT_NODE_COLOR, isFreePoint, type ColorPair, type NodeShape } from "@repo/types";
import type { CanvasFlowNode } from "@/types";
import NodeColorToolbar from "./NodeColorToolbar";
import { cn } from "@/lib/utils";
import { ShapeBody } from "./shapes";
import { useTheme } from "@/lib/theme";
import { themedNodeColors } from "@/lib/nodeTheme";
import { fontSizePatch } from "@/lib/canvasText";
import { useEditorStore } from "@/store";
import { useCanvasSnapStore } from "@/store/canvasSnap.store";

const MIN_WIDTH = 80;
const MIN_HEIGHT = 40;
// A free text box can be as small as one short line.
const MIN_TEXT_WIDTH = 40;
const MIN_TEXT_HEIGHT = 24;
const LINE_HEIGHT = 1.25;
// Room around free text inside its box (ShapeBody's padding and dashed border included).
const TEXT_PAD_X = 6;
const TEXT_PAD_Y = 6;
const TEXT_PLACEHOLDER = "Type something";

// Shared by the label as shown and as edited, so starting to type moves nothing.
const LABEL_TEXT_CLASS = "text-center font-semibold tracking-wide";
// The label editor looks like the label: no frame, no resize grip, no scrollbar.
const EDITOR_CLASS =
  "nodrag nopan block w-full resize-none overflow-hidden border-0 bg-transparent p-0 outline-none placeholder:opacity-40 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

// Small brand-coloured dots, hidden until the node is hovered. All four are sources: with the canvas in
// loose connection mode that lets any handle connect to any other.
const HANDLE_CLASS =
  "!h-2.5 !w-2.5 !rounded-full !border-2 !border-base !bg-brand opacity-0 transition-opacity duration-150 group-hover:opacity-100";

// A dot a dragged line end is about to attach to: larger, solid and ringed, so the user sees it will hold.
const HANDLE_TARGET_CLASS = "!h-4 !w-4 !opacity-100 shadow-[0_0_0_5px_var(--accent-primary-dim),0_0_12px_var(--accent-primary)]";

const HANDLES = [
  { id: "top", position: Position.Top },
  { id: "right", position: Position.Right },
  { id: "bottom", position: Position.Bottom },
  { id: "left", position: Position.Left },
];

/*
  One end of a free-standing line or arrow: a small dot to drag. The line attaches to a 1px handle at its
  centre, so it ends exactly on the dot. Faint until hovered or selected, so a diagram full of lines stays calm.
 */
const LinePoint = ({ selected }: { selected: boolean }) => (
  <div className="group relative flex h-full w-full cursor-grab items-center justify-center active:cursor-grabbing">
    <span
      data-export-hide=""
      className={cn(
        "h-2.5 w-2.5 rounded-full border-2 border-brand bg-elevated transition-opacity duration-150 group-hover:opacity-100",
        selected ? "opacity-100 shadow-[0_0_0_4px_var(--accent-primary-dim)]" : "opacity-40"
      )}
    />
    <Handle
      id="point"
      type="source"
      position={Position.Top}
      // Only an anchor for the line: a press on the dot drags the end, never starts a new connection.
      isConnectable={false}
      className="!pointer-events-none !left-1/2 !top-1/2 !h-px !w-px !min-h-0 !min-w-0 !border-0 !bg-transparent opacity-0"
    />
  </div>
);

/*
  Every edit goes through React Flow's own update helpers, which in this controlled canvas become
  change events for `useFlow` — so labels, colours and sizes sync to the whole room and
  land in this user's undo history like any other change.
 */
const CanvasNode = ({ id, data, selected }: NodeProps<CanvasFlowNode>) => {
  const { updateNodeData, updateNode, getNode, deleteElements } = useReactFlow<CanvasFlowNode>();
  const setAutoEditNodeId = useEditorStore((state) => state.setAutoEditNodeId);
  // Snap-to-connect hints (see CanvasFlow): which of this node's dots to show, enlarge or pulse.
  const snapNear = useCanvasSnapStore((state) => (state.near?.nodeId === id ? (state.near.handleId ?? "any") : null));
  const justConnected = useCanvasSnapStore((state) => (state.connected?.nodeId === id ? state.connected.handleId : null));
  // Text written onto the canvas by double-click mounts straight into typing.
  const [isEditing, setIsEditing] = useState(() => useEditorStore.getState().autoEditNodeId === id);

  // The request is consumed once, so a later remount (undo, reconnect) does not reopen the editor.
  useEffect(() => {
    if (useEditorStore.getState().autoEditNodeId === id) setAutoEditNodeId(null);
  }, [id, setAutoEditNodeId]);

  /*
    Focus the label editor once it can take focus. `autoFocus` is not enough: React Flow keeps a new node
    hidden until it has measured it, and a hidden element can't be focused, so text written onto the
    canvas would open without a caret. Tries once a frame, for a few frames.
   */
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const isTextShape = data.shape === "text";

  /*
    While typing, the editor fits what is typed, so it never scrolls:
    - free text: the whole box follows the text, wider as a line grows and taller as lines are added (and
      back again as text is deleted), measured from a hidden copy of the text in the same font;
    - a shape's label: the editor's height follows its wrapped lines, inside the shape's box.
   */
  useLayoutEffect(() => {
    if (!isEditing) return;
    const editor = editorRef.current;
    if (!isTextShape) {
      if (editor) {
        editor.style.height = "0px";
        editor.style.height = `${editor.scrollHeight}px`;
      }
      return;
    }

    const measure = measureRef.current;
    if (!measure) return;
    const width = Math.max(MIN_TEXT_WIDTH, Math.ceil(measure.offsetWidth + TEXT_PAD_X * 2));
    const height = Math.max(MIN_TEXT_HEIGHT, Math.ceil(measure.offsetHeight + TEXT_PAD_Y * 2));
    const style = getNode(id)?.style;
    if (style?.width === width && style?.height === height) return;
    updateNode(id, (node) => ({ style: { ...node.style, width, height } }));
  }, [isEditing, isTextShape, data.label, data.fontSize, id, getNode, updateNode]);

  useEffect(() => {
    if (!isEditing) return;
    let frame = 0;
    let tries = 0;
    const focus = () => {
      const editor = editorRef.current;
      if (!editor || document.activeElement === editor) return;
      editor.focus();
      if (document.activeElement === editor) editor.select();
      else if (++tries < 30) frame = requestAnimationFrame(focus);
    };
    focus();
    return () => cancelAnimationFrame(frame);
  }, [isEditing]);

  const savedShape = data.shape ?? "rectangle";
  const { resolved: theme } = useTheme();
  // `data` keeps the saved (dark-palette) pair; what is drawn depends on the theme.
  const savedFill = data.color || DEFAULT_NODE_COLOR.bg;
  const { bg: fill, text: textColor } = themedNodeColors(
    savedFill,
    data.textColor || DEFAULT_NODE_COLOR.text,
    theme,
  );
  const stroke = selected ? "var(--accent-primary)" : `${textColor}55`;

  if (isFreePoint(savedShape)) return <LinePoint selected={selected} />;
  const shape = savedShape as NodeShape;
  const isText = shape === "text";
  const fontSize = data.fontSize ?? DEFAULT_FONT_SIZE;
  const textStyle = { color: textColor, fontSize, lineHeight: LINE_HEIGHT };

  const handleColor = (pair: ColorPair) => updateNodeData(id, { color: pair.bg, textColor: pair.text });

  const handleFontSizeStep = (direction: 1 | -1) => {
    const node = getNode(id);
    const patch = node && fontSizePatch(node, direction);
    if (patch) updateNode(id, patch);
  };

  const lineCount = data.label.split("\n").length;

  // Text that was left empty is removed, as there is nothing to see or select.
  const handleBlur = () => {
    setIsEditing(false);
    if (isText && !getNode(id)?.data.label.trim()) void deleteElements({ nodes: [{ id }] });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape" || (event.key === "Enter" && !event.shiftKey)) {
      event.preventDefault();
      event.currentTarget.blur();
    }
  };

  const label = isEditing ? (
    <>
      <textarea
        value={data.label}
        onChange={(event) => updateNodeData(id, { label: event.target.value })}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
        ref={editorRef}
        rows={1}
        // Free text does not wrap while typed: its box widens instead. A shape's label wraps inside the shape.
        wrap={isText ? "off" : "soft"}
        placeholder={isText ? TEXT_PLACEHOLDER : shape}
        aria-label={isText ? "Text" : "Node label"}
        className={cn(EDITOR_CLASS, LABEL_TEXT_CLASS, !isText && "max-h-full")}
        style={isText ? { ...textStyle, height: lineCount * fontSize * LINE_HEIGHT } : textStyle}
      />
      {isText && (
        // The hidden copy the box is sized from. The zero-width space keeps a trailing empty line counted.
        <span
          ref={measureRef}
          aria-hidden="true"
          className={cn("pointer-events-none invisible absolute left-0 top-0 whitespace-pre", LABEL_TEXT_CLASS)}
          style={textStyle}
        >
          {(data.label || TEXT_PLACEHOLDER) + "\u200b"}
        </span>
      )}
    </>
  ) : (
    <span
      className={cn(
        "w-full cursor-text select-none",
        LABEL_TEXT_CLASS,
        // Free text shows every line it has; a shape's label is clamped so it stays inside the outline.
        isText ? "flex h-full items-center justify-center overflow-hidden whitespace-pre-wrap break-words" : "line-clamp-3"
      )}
      style={textStyle}
      onDoubleClick={() => setIsEditing(true)}
    >
      {data.label || (
        <span className="font-mono text-[10px] uppercase tracking-wider italic opacity-50">{shape}</span>
      )}
    </span>
  );

  // Typing free text shows only the text and a caret: no outline, resize or connection handles around it.
  const framed = selected && !(isText && isEditing);

  return (
    <div className="group relative h-full w-full">
      <NodeColorToolbar
        visible={selected && !isEditing}
        activeColor={savedFill}
        onSelect={handleColor}
        fontSize={fontSize}
        onFontSizeStep={handleFontSizeStep}
      />

      <NodeResizer
        isVisible={framed}
        minWidth={isText ? MIN_TEXT_WIDTH : MIN_WIDTH}
        minHeight={isText ? MIN_TEXT_HEIGHT : MIN_HEIGHT}
        color="var(--accent-primary)"
        handleClassName="!h-2 !w-2 !rounded-full !border !border-base !bg-brand"
        lineClassName="!border-brand/60"
      />

      {HANDLES.map((handle) => (
        <Handle
          key={handle.id}
          id={handle.id}
          type="source"
          position={handle.position}
          className={cn(
            HANDLE_CLASS,
            "transition-[opacity,width,height,box-shadow]",
            snapNear && "opacity-70",
            (snapNear === handle.id || justConnected === handle.id) && HANDLE_TARGET_CLASS,
            !framed && isEditing && "!hidden"
          )}
        >
          {justConnected === handle.id && (
            <span className="pointer-events-none absolute -inset-1.5 animate-ping rounded-full bg-brand/50" />
          )}
        </Handle>
      ))}

      <ShapeBody shape={shape} fill={fill} stroke={stroke} strokeWidth={selected ? 2 : 1.5} selected={framed}>
        {label}
      </ShapeBody>
    </div>
  );
};

export default memo(CanvasNode);
