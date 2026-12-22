import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ComponentType,
  type MouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Text, View, type ViewStyle } from "react-native";
import CornerUpLeft from "lucide-react-native/icons/corner-up-left";
import MessageCircleQuestionMark from "lucide-react-native/icons/message-circle-question-mark";
import Quote from "lucide-react-native/icons/quote";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { readQuoteSelection, type QuoteSelection } from "@/assistant-selection-copy/content.web";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useChatQuoteActions } from "@/quotes/chat-quote-context";
import { ICON_SIZE, type Theme } from "@/styles/theme";

const TOOLBAR_GAP_PX = 8;
const TOOLBAR_EDGE_PX = 8;
/** The least room above the selection that fits the toolbar and its gap. */
const TOOLBAR_CLEARANCE_PX = 48;

const ThemedQuote = withUnistyles(Quote);
const ThemedAsk = withUnistyles(MessageCircleQuestionMark);
const ThemedReturn = withUnistyles(CornerUpLeft);
const mutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const foregroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });

/**
 * Where the selection is after `scroller` moved, or null when the scroll cannot have moved it.
 * `visible` is false once it has left the scroller's viewport, so the toolbar never floats over
 * text it does not act on.
 */
function readScrolledRect(
  scroller: EventTarget | null,
): { rect: DOMRect; visible: boolean } | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !(scroller instanceof Node)) return null;
  const range = selection.getRangeAt(0);
  if (!scroller.contains(range.commonAncestorContainer)) return null;
  const rect = range.getBoundingClientRect();
  const frame =
    scroller instanceof Element
      ? scroller.getBoundingClientRect()
      : new DOMRect(0, 0, window.innerWidth, window.innerHeight);
  return { rect, visible: rect.bottom > frame.top && rect.top < frame.bottom };
}

/**
 * A toolbar above a text selection in the chat: Quote puts the selected text in the composer,
 * Ask a side question opens one with it quoted. It waits for the pointer to come up, so it does
 * not follow a drag, it keeps the selection when pressed, and it scrolls with the text.
 */
export function QuoteSelectionToolbar() {
  const actions = useChatQuoteActions();
  const [selection, setSelection] = useState<QuoteSelection | null>(null);
  const [scrolledAway, setScrolledAway] = useState(false);
  const pointerDownRef = useRef(false);

  useEffect(() => {
    if (!actions) return undefined;
    const refresh = () => {
      if (pointerDownRef.current) return;
      setScrolledAway(false);
      setSelection(readQuoteSelection(window.getSelection()));
    };
    const handleScroll = (event: Event) => {
      const moved = readScrolledRect(event.target);
      if (!moved) return;
      setScrolledAway(!moved.visible);
      setSelection((current) => (current ? { ...current, rect: moved.rect } : current));
    };
    const handlePointerDown = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest("[data-quote-toolbar]")) return;
      pointerDownRef.current = true;
      setSelection(null);
    };
    const handlePointerUp = () => {
      pointerDownRef.current = false;
      // The browser settles the selection after the event.
      window.setTimeout(refresh, 0);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    document.addEventListener("pointerup", handlePointerUp, true);
    document.addEventListener("selectionchange", refresh);
    document.addEventListener("keyup", refresh);
    document.addEventListener("scroll", handleScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("pointerup", handlePointerUp, true);
      document.removeEventListener("selectionchange", refresh);
      document.removeEventListener("keyup", refresh);
      document.removeEventListener("scroll", handleScroll, true);
    };
  }, [actions]);

  const finish = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    setSelection(null);
  }, []);
  const addQuote = actions?.addQuote;
  const askAside = actions?.askAside;
  const quoteInMainChat = actions?.quoteInMainChat;
  const handleQuote = useCallback(() => {
    if (!selection) return;
    addQuote?.({
      origin: selection.origin,
      text: selection.text,
      partial: true,
      messageId: selection.messageId,
    });
    finish();
  }, [addQuote, finish, selection]);
  const handleAskAside = useCallback(() => {
    if (!selection) return;
    askAside?.({
      origin: selection.origin,
      text: selection.text,
      partial: true,
      messageId: selection.messageId,
    });
    finish();
  }, [askAside, finish, selection]);

  const handleQuoteInMainChat = useCallback(() => {
    if (!selection) return;
    quoteInMainChat?.({
      origin: "side_question",
      text: selection.text,
      partial: true,
      messageId: selection.messageId,
    });
    finish();
  }, [finish, quoteInMainChat, selection]);

  if (!actions || !selection || scrolledAway) return null;
  return createPortal(
    <ToolbarBody
      selection={selection}
      onQuote={handleQuote}
      onAskAside={askAside ? handleAskAside : undefined}
      onQuoteInMainChat={quoteInMainChat ? handleQuoteInMainChat : undefined}
    />,
    document.body,
  );
}

function keepSelection(event: MouseEvent) {
  event.preventDefault();
}

const KEEP_SELECTION_WRAPPER: CSSProperties = { display: "contents" };

function ToolbarBody({
  selection,
  onQuote,
  onAskAside,
  onQuoteInMainChat,
}: {
  selection: QuoteSelection;
  onQuote: () => void;
  onAskAside?: () => void;
  onQuoteInMainChat?: () => void;
}) {
  const { t } = useTranslation();
  const { rect } = selection;
  const toolbarRef = useRef<View>(null);
  const [width, setWidth] = useState(0);
  // The width follows the labels, so the edge clamp measures it before the first paint.
  useLayoutEffect(() => {
    setWidth(toolbarRef.current?.getBoundingClientRect().width ?? 0);
  }, [onAskAside, onQuoteInMainChat, t]);
  const half = width / 2;
  const left = Math.max(
    TOOLBAR_EDGE_PX + half,
    Math.min(rect.left + rect.width / 2, window.innerWidth - TOOLBAR_EDGE_PX - half),
  );
  // Above the selection; below it when there is no room.
  const above = rect.top > TOOLBAR_CLEARANCE_PX;
  const top = above ? rect.top - TOOLBAR_GAP_PX : rect.bottom + TOOLBAR_GAP_PX;
  const style = useMemo(
    () => [
      styles.toolbar,
      {
        position: "fixed",
        left,
        top,
        transform: above ? "translate(-50%, -100%)" : "translate(-50%, 0)",
      } as unknown as ViewStyle,
    ],
    [above, left, top],
  );
  return (
    <div onMouseDown={keepSelection} style={KEEP_SELECTION_WRAPPER}>
      <View
        ref={toolbarRef}
        style={style}
        role="toolbar"
        testID="quote-selection-toolbar"
        dataSet={TOOLBAR_DATASET}
      >
        <ToolbarAction
          icon={ThemedQuote}
          label={t("quotes.quote")}
          onPress={onQuote}
          testID="quote-selection-quote"
        />
        {onQuoteInMainChat ? (
          <SeparatedAction>
            <ToolbarAction
              icon={ThemedReturn}
              label={t("quotes.quoteInMainChat")}
              onPress={onQuoteInMainChat}
              testID="quote-selection-quote-main"
            />
          </SeparatedAction>
        ) : null}
        {onAskAside ? (
          <SeparatedAction>
            <ToolbarAction
              icon={ThemedAsk}
              label={t("sideQuestion.askAside")}
              onPress={onAskAside}
              testID="quote-selection-ask-aside"
            />
          </SeparatedAction>
        ) : null}
      </View>
    </div>
  );
}

function SeparatedAction({ children }: { children: ReactNode }) {
  return (
    <>
      <View style={styles.separator} />
      {children}
    </>
  );
}

function ToolbarAction({
  icon: Icon,
  label,
  onPress,
  testID,
}: {
  icon: ComponentType<{ size: number; uniProps: typeof mutedMapping }>;
  label: string;
  onPress: () => void;
  testID: string;
}) {
  const [hovered, setHovered] = useState(false);
  const hoverIn = useCallback(() => setHovered(true), []);
  const hoverOut = useCallback(() => setHovered(false), []);
  return (
    <PressHighlight
      onPress={onPress}
      onHoverIn={hoverIn}
      onHoverOut={hoverOut}
      accessibilityRole="button"
      style={styles.action}
      highlightStyle={styles.actionHovered}
      testID={testID}
    >
      <Icon size={ICON_SIZE.sm} uniProps={hovered ? foregroundMapping : mutedMapping} />
      <Text style={styles.actionLabel} numberOfLines={1}>
        {label}
      </Text>
    </PressHighlight>
  );
}

const TOOLBAR_DATASET = { quoteToolbar: "true" };

const styles = StyleSheet.create((theme) => ({
  // The surface menus and hover cards float on.
  toolbar: {
    zIndex: 1000,
    flexDirection: "row",
    alignItems: "center",
    padding: theme.spacing[1],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.popover,
    ...theme.shadow.md,
  },
  separator: {
    width: theme.borderWidth[1],
    height: theme.spacing[4],
    marginHorizontal: theme.spacing[1],
    backgroundColor: theme.colors.border,
  },
  action: {
    height: 28,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    borderRadius: theme.borderRadius.md,
  },
  actionHovered: {
    backgroundColor: theme.colors.surface3,
  },
  actionLabel: {
    color: theme.colors.foreground,
    // The body-level portal sits outside the app root, which sets the interface font.
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    userSelect: "none",
  },
}));
