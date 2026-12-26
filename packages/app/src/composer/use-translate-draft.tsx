import { useCallback, useRef, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { ComposerTextSource } from "@/composer/text-source";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import type { Theme } from "@/styles/theme";
import { showActionToast } from "@/components/ui/show-action-toast";
import { useToast } from "@/contexts/toast-context";
import type { DictationRewrites } from "@/voice/dictation-rewrites";
import { rewriteTextWithClient } from "@/voice/use-dictation-rewrite";

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const foregroundMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

/** Translates what is typed in the composer. Null while there is nothing to translate. */
export function useTranslateDraft(input: {
  client: DaemonClient | null;
  translateTo: DictationRewrites["translateTo"];
  textSource: ComposerTextSource;
  replaceText: (text: string) => void;
}): (() => Promise<void>) | null {
  const { client, translateTo, textSource, replaceText } = input;
  const { t } = useTranslation();
  const toast = useToast();
  const isTranslatingRef = useRef(false);
  const hasText = () => textSource.getSnapshot().trim().length > 0;
  const canTranslate = useSyncExternalStore(textSource.subscribe, hasText, hasText);

  const translate = useCallback(async () => {
    const original = textSource.getSnapshot();
    if (!translateTo || !original.trim() || isTranslatingRef.current) return;
    const language = translateTo.name;
    isTranslatingRef.current = true;
    const dismissProgress = toast.show(t("message.dictation.translating", { language }), {
      icon: <ThemedLoadingSpinner size="small" uniProps={foregroundMutedMapping} />,
      durationMs: null,
      testID: "composer-translate-progress",
    });
    const translated = await rewriteTextWithClient(client, "translate", original);
    isTranslatingRef.current = false;
    dismissProgress();
    // What the user typed in the meantime is newer than the translation.
    if (textSource.getSnapshot() !== original) return;
    if (!translated) {
      toast.error(t("message.dictation.translateFailed"));
      return;
    }
    replaceText(translated);
    const dismissUndo = showActionToast(toast, {
      message: t("composer.translate.done", { language }),
      actionLabel: t("composer.translate.undo"),
      testID: "composer-translated",
      onAction: () => {
        if (textSource.getSnapshot() === translated) replaceText(original);
      },
    });
    // Once the user edits or sends the translation, Undo would throw that away.
    let isShown = textSource.getSnapshot() === translated;
    const stopWatching = textSource.subscribe(() => {
      const isTranslation = textSource.getSnapshot() === translated;
      if (isTranslation) isShown = true;
      else if (isShown) {
        stopWatching();
        dismissUndo();
      }
    });
  }, [client, replaceText, t, textSource, toast, translateTo]);

  return translateTo && canTranslate ? translate : null;
}
