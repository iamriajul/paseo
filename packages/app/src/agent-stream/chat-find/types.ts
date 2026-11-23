import type { ReactNode, RefObject } from "react";
import type { StreamItem } from "@/types/stream";
import type { StreamViewportHandle } from "../strategy";
import type { ChatFindMark } from "./marks";

export interface MountedMessageIds {
  has(messageId: string): boolean;
}
export interface ChatFindProps {
  agentId: string;
  serverId: string;
  epoch: string | null;
  /** The sequence number of the latest rewind applied to this history, if any. */
  rewindSeq: number | null;
  items: StreamItem[];
  viewportRef: RefObject<StreamViewportHandle | null>;
  revealLoadedMessage(messageId: string): boolean;
  visibleMessageIds: MountedMessageIds;
  children: ReactNode;
}
export interface ChatFindExpansionProps {
  messageId: string;
  /**
   * `mark` is the occurrence to highlight inside this message's own text. Web paints its
   * highlight over the rendered DOM and always passes null.
   */
  children(renderFullContent: boolean, mark: ChatFindMark | null): ReactNode;
}
export interface ChatFindPlainTextProps {
  messageId: string | undefined;
  text: string;
  /**
   * The whole prompt, when `text` is only its end (a quoted prompt shows the typed text apart
   * from its quote cards). Chat find counts occurrences over the whole prompt.
   */
  source?: string;
}
