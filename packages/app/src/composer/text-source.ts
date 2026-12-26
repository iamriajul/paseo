/** Live text is read by editing consumers; containers subscribe only to what they display. */
export interface ComposerTextSource {
  getSnapshot: () => string;
  subscribe: (listener: () => void) => () => void;
  /** Text another device wrote and already turned the links of into attachments. */
  getReceivedText?: () => string | undefined;
}
