import { useCallback } from "react";
import type { DismissToast, ToastApi } from "@/components/toast-host";
import { ActionUndoToast } from "@/components/ui/action-undo-toast";

const ACTION_WINDOW_MS = 10_000;

interface ActionToastInput {
  message: string;
  actionLabel: string;
  testID: string;
  onAction: () => void;
}

/** Filled in once the toast is up, which is after its content is created. */
interface ShownToast {
  dismiss: DismissToast | null;
}

function createShownToast(): ShownToast {
  return { dismiss: null };
}

function ActionToast({
  message,
  actionLabel,
  testID,
  onAction,
  shown,
}: ActionToastInput & { shown: ShownToast }) {
  const runAction = useCallback(() => {
    onAction();
    shown.dismiss?.();
  }, [onAction, shown]);
  return (
    <ActionUndoToast
      message={message}
      undoLabel={actionLabel}
      undoTestID={`${testID}-action`}
      onUndo={runAction}
    />
  );
}

/** Shows a message with one button that takes the change back. Pressing it closes the toast. */
export function showActionToast(toast: ToastApi, input: ActionToastInput): DismissToast {
  const shown = createShownToast();
  shown.dismiss = toast.show(<ActionToast {...input} shown={shown} />, {
    layout: "action",
    durationMs: ACTION_WINDOW_MS,
    testID: input.testID,
  });
  return shown.dismiss;
}
