import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { useMemo, type ReactNode } from "react";
import { View, Text, Pressable } from "react-native";
import { StyleSheet, useUnistyles, withUnistyles } from "react-native-unistyles";
import X from "lucide-react-native/icons/x";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import RefreshCcw from "lucide-react-native/icons/refresh-ccw";
import Check from "lucide-react-native/icons/check";
import Languages from "lucide-react-native/icons/languages";
import Mic from "lucide-react-native/icons/mic";
import Pencil from "lucide-react-native/icons/pencil";
import Sparkles from "lucide-react-native/icons/sparkles";
import type { Theme } from "@/styles/theme";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { NO_DICTATION_REWRITES, type DictationRewrites } from "@/voice/dictation-rewrites";
import type { DictationRewriteKind } from "@/voice/use-dictation-rewrite";
import { VolumeMeter } from "./volume-meter";
import { FOOTER_HEIGHT, useIsCompactFormFactor } from "@/constants/layout";
import type { DictationStatus } from "@/hooks/use-dictation";

interface DictationControlsProps {
  volume: number;
  duration: number;
  transcript?: string;
  isRecording: boolean;
  isProcessing: boolean;
  status: DictationStatus;
  onStart: () => void;
  onCancel: () => void;
  onAccept: () => void;
  onAcceptAndSend: () => void;
  onRetry?: () => void;
  onDiscard?: () => void;
  rewrites?: DictationRewrites;
  /** The rewrite the host is working on, after the recording stopped. */
  activeRewrite?: DictationRewriteKind | null;
  onPolish?: () => void;
  onTranslate?: () => void;
  disabled?: boolean;
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
}

export function DictationControls({
  volume,
  duration,
  isRecording,
  isProcessing,
  status,
  onStart,
  onCancel,
  onAccept,
  onAcceptAndSend,
  onRetry,
  onDiscard,
  disabled = false,
}: DictationControlsProps) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const isFailed = status === "failed";
  const showActiveState = isRecording || isProcessing || isFailed;
  const actionsDisabled = isProcessing;
  const handleCancel = isFailed && onDiscard ? onDiscard : onCancel;

  const micButtonStyle = useMemo(
    () => [styles.micButton, disabled && styles.buttonDisabled],
    [disabled],
  );
  const timerTextStyle = useMemo(
    () => [styles.timerText, { color: theme.colors.foreground }],
    [theme.colors.foreground],
  );
  const cancelButtonStyle = useMemo(
    () => [
      styles.actionButton,
      styles.actionButtonCancel,
      actionsDisabled && !isFailed ? styles.buttonDisabled : undefined,
    ],
    [actionsDisabled, isFailed],
  );

  if (!showActiveState) {
    return (
      <Pressable
        onPress={onStart}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={t("message.dictation.start")}
        style={micButtonStyle}
      >
        <Mic size={theme.iconSize.md} color={theme.colors.foreground} />
      </Pressable>
    );
  }

  return (
    <View style={styles.activeContainer}>
      <View style={styles.meterWrapper}>
        <VolumeMeter volume={volume} isMuted={false} isSpeaking={false} orientation="horizontal" />
      </View>
      <Text style={timerTextStyle}>
        {status === "paused" ? t("message.dictation.paused") : formatDuration(duration)}
      </Text>
      <View style={styles.actionGroup}>
        <Pressable
          onPress={handleCancel}
          disabled={actionsDisabled && !isFailed}
          accessibilityLabel={t("message.dictation.cancel")}
          style={cancelButtonStyle}
        >
          <X size={theme.iconSize.sm} color={theme.colors.foreground} />
        </Pressable>
        {actionsDisabled ? (
          <View style={styles.loadingContainer}>
            <LoadingSpinner size="small" color={theme.colors.foreground} />
          </View>
        ) : null}
        {!actionsDisabled && isFailed ? (
          <Pressable
            onPress={onRetry}
            accessibilityLabel={t("message.dictation.retry")}
            style={[styles.actionButton, styles.actionButtonConfirm]}
          >
            <RefreshCcw size={theme.iconSize.sm} color={theme.colors.surface0} />
          </Pressable>
        ) : null}
        {!actionsDisabled && !isFailed ? (
          <>
            <Pressable
              onPress={onAccept}
              accessibilityLabel={t("message.dictation.insert")}
              style={[styles.actionButton, styles.actionButtonSecondary]}
            >
              <Check size={theme.iconSize.sm} color={theme.colors.foreground} />
            </Pressable>
            <Pressable
              onPress={onAcceptAndSend}
              accessibilityLabel={t("message.dictation.insertAndSend")}
              style={[styles.actionButton, styles.actionButtonConfirm]}
            >
              <ArrowUp size={theme.iconSize.sm} color={theme.colors.surface0} />
            </Pressable>
          </>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Full-width overlay variant for the agent input footer.
 * Uses blue background with white icons.
 */
export function DictationOverlay({
  volume,
  duration,
  isRecording,
  isProcessing,
  status,
  errorText,
  onCancel,
  onAccept,
  onAcceptAndSend,
  onRetry,
  onDiscard,
  rewrites = NO_DICTATION_REWRITES,
  activeRewrite = null,
  onPolish,
  onTranslate,
}: Omit<DictationControlsProps, "onStart" | "disabled" | "transcript"> & { errorText?: string }) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const isFailed = status === "failed";
  const showActiveState = isRecording || isProcessing || isFailed || activeRewrite !== null;
  const actionsDisabled = isProcessing || activeRewrite !== null;
  const handleCancel = isFailed && onDiscard ? onDiscard : onCancel;

  const containerStyle = useMemo(
    () => [overlayStyles.container, { backgroundColor: theme.colors.accent }],
    [theme.colors.accent],
  );
  const overlayCancelButtonStyle = useMemo(
    () => [
      overlayStyles.cancelButton,
      actionsDisabled && !isFailed && overlayStyles.buttonDisabled,
    ],
    [actionsDisabled, isFailed],
  );
  const overlayRetryButtonStyle = useMemo(
    () => [overlayStyles.actionButton, { backgroundColor: theme.colors.accentForeground }],
    [theme.colors.accentForeground],
  );
  const overlayConfirmButtonStyle = overlayRetryButtonStyle;

  if (!showActiveState) {
    return null;
  }
  const rewriteStatus = describeRewrite(t, activeRewrite, rewrites);

  return (
    <View style={containerStyle}>
      <Pressable
        onPress={handleCancel}
        disabled={actionsDisabled && !isFailed}
        accessibilityRole="button"
        accessibilityLabel={t("message.dictation.cancel")}
        style={overlayCancelButtonStyle}
      >
        <X size={theme.iconSize.lg} color={theme.colors.accentForeground} strokeWidth={2.5} />
      </Pressable>

      <DictationOverlayTranscript
        volume={volume}
        duration={duration}
        isPaused={status === "paused"}
        isFailed={isFailed}
        errorText={errorText}
        rewriteStatus={rewriteStatus}
      />

      <View style={overlayStyles.actionButtonsContainer}>
        {actionsDisabled ? (
          <View style={overlayStyles.loadingContainer}>
            <LoadingSpinner size="small" color={theme.colors.accentForeground} />
          </View>
        ) : null}
        {!actionsDisabled && isFailed ? (
          <Pressable
            onPress={onRetry}
            accessibilityRole="button"
            accessibilityLabel={t("message.dictation.retry")}
            style={overlayRetryButtonStyle}
          >
            <RefreshCcw size={theme.iconSize.lg} color={theme.colors.accent} strokeWidth={2.5} />
          </Pressable>
        ) : null}
        {!actionsDisabled && !isFailed ? (
          <>
            <Pressable
              onPress={onAccept}
              accessibilityRole="button"
              accessibilityLabel={t("message.dictation.insert")}
              style={[overlayStyles.actionButton, OVERLAY_ACCEPT_BUTTON_BG]}
            >
              <Pencil
                size={theme.iconSize.lg}
                color={theme.colors.accentForeground}
                strokeWidth={2.5}
              />
            </Pressable>
            {rewrites.polish && onPolish ? (
              <DictationPolishAction onPolish={onPolish} label={t("message.dictation.polish")} />
            ) : null}
            {rewrites.translateTo && onTranslate ? (
              <DictationTranslateAction
                onTranslate={onTranslate}
                code={rewrites.translateTo.code}
                label={t("message.dictation.translate", { language: rewrites.translateTo.name })}
              />
            ) : null}
            <Pressable
              onPress={onAcceptAndSend}
              accessibilityRole="button"
              accessibilityLabel={t("message.dictation.insertAndSend")}
              style={overlayConfirmButtonStyle}
            >
              <ArrowUp size={theme.iconSize.lg} color={theme.colors.accent} strokeWidth={2.5} />
            </Pressable>
          </>
        ) : null}
      </View>
    </View>
  );
}

function DictationOverlayTranscript({
  volume,
  duration,
  isPaused,
  isFailed,
  errorText,
  rewriteStatus,
}: {
  volume: number;
  duration: number;
  isPaused: boolean;
  isFailed: boolean;
  errorText?: string;
  rewriteStatus: string | null;
}) {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  // Up to four actions share a phone's width with the meter, which leaves no room beside it.
  const isCompact = useIsCompactFormFactor();
  const timerTextStyle = useMemo(
    () => [
      overlayStyles.timerText,
      isCompact && overlayStyles.timerTextCompact,
      { color: theme.colors.accentForeground },
    ],
    [isCompact, theme.colors.accentForeground],
  );
  const transcriptTextStyle = useMemo(
    () => [overlayStyles.transcriptText, { color: theme.colors.accentForeground, opacity: 0.95 }],
    [theme.colors.accentForeground],
  );
  if (rewriteStatus) {
    return (
      <View style={overlayStyles.centerContainer}>
        <Text numberOfLines={2} style={transcriptTextStyle}>
          {rewriteStatus}
        </Text>
      </View>
    );
  }
  return (
    <View style={overlayStyles.centerContainer}>
      <View style={isCompact ? overlayStyles.meterStack : overlayStyles.meterRow}>
        <VolumeMeter
          volume={volume}
          isMuted={false}
          isSpeaking={false}
          orientation="horizontal"
          variant={isCompact ? "compact" : "default"}
          color={theme.colors.accentForeground}
        />
        <Text style={timerTextStyle}>{formatDuration(duration)}</Text>
      </View>
      {isPaused ? (
        <Text numberOfLines={2} style={transcriptTextStyle}>
          {t("message.dictation.paused")}
        </Text>
      ) : null}
      {isFailed ? (
        <Text numberOfLines={2} style={transcriptTextStyle}>
          {errorText
            ? t("message.dictation.failed", { error: errorText })
            : t("message.dictation.failedRetry")}
        </Text>
      ) : null}
    </View>
  );
}

function describeRewrite(
  t: TFunction,
  activeRewrite: DictationRewriteKind | null,
  rewrites: DictationRewrites,
): string | null {
  if (activeRewrite === null) return null;
  if (activeRewrite === "polish") return t("message.dictation.polishing");
  return t("message.dictation.translating", { language: rewrites.translateTo?.name ?? "" });
}

function DictationPolishAction({ onPolish, label }: { onPolish: () => void; label: string }) {
  const { theme } = useUnistyles();
  return (
    <DictationRewriteButton onPress={onPolish} label={label} testID="dictation-polish">
      <View style={overlayStyles.sparkleBadge}>
        <Pencil size={theme.iconSize.lg} color={theme.colors.accentForeground} strokeWidth={2.5} />
        <View style={overlayStyles.sparkleOverlay}>
          <ThemedSparklesIcon size={12} uniProps={sparklesColorMapping} />
        </View>
      </View>
    </DictationRewriteButton>
  );
}

/** The code names the language on the button itself, since a phone has no tooltip. */
function DictationTranslateAction({
  onTranslate,
  code,
  label,
}: {
  onTranslate: () => void;
  code: string;
  label: string;
}) {
  const { theme } = useUnistyles();
  return (
    <DictationRewriteButton onPress={onTranslate} label={label} testID="dictation-translate">
      <Languages size={theme.iconSize.md} color={theme.colors.accentForeground} strokeWidth={2.5} />
      <Text style={overlayStyles.languageCode}>{code.split("-")[0]!.toUpperCase()}</Text>
    </DictationRewriteButton>
  );
}

function DictationRewriteButton({
  onPress,
  label,
  testID,
  children,
}: {
  onPress: () => void;
  label: string;
  testID: string;
  children: ReactNode;
}) {
  return (
    <Tooltip delayDuration={300} enabledOnDesktop enabledOnMobile={false}>
      <TooltipTrigger asChild>
        <Pressable
          onPress={onPress}
          accessibilityRole="button"
          accessibilityLabel={label}
          style={overlayStyles.rewriteButton}
          testID={testID}
        >
          {children}
        </Pressable>
      </TooltipTrigger>
      <TooltipContent side="top" align="center" offset={8}>
        <Text style={overlayStyles.tooltipText}>{label}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

const BUTTON_SIZE = 32;

const styles = StyleSheet.create((theme) => ({
  micButton: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface0,
  },
  activeContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  meterWrapper: {
    width: 80,
    alignItems: "center",
    justifyContent: "center",
  },
  timerText: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.semibold,
    fontVariant: ["tabular-nums"],
  },
  actionGroup: {
    flexDirection: "row",
    gap: theme.spacing[2],
  },
  actionButton: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: theme.borderWidth[1],
  },
  actionButtonCancel: {
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface0,
  },
  actionButtonSecondary: {
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface0,
  },
  actionButtonConfirm: {
    borderColor: theme.colors.foreground,
    backgroundColor: theme.colors.foreground,
  },
  buttonDisabled: {
    opacity: 0.4,
  },
  loadingContainer: {
    width: BUTTON_SIZE,
    height: BUTTON_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  statusLabel: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
}));

const OVERLAY_BUTTON_SIZE = 44;
const OVERLAY_VERTICAL_PADDING = (FOOTER_HEIGHT - OVERLAY_BUTTON_SIZE) / 2;

const overlayStyles = StyleSheet.create((theme) => ({
  container: {
    flexDirection: "row",
    alignItems: "center",
    width: "100%",
    borderRadius: theme.borderRadius["2xl"],
    justifyContent: "space-between",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: OVERLAY_VERTICAL_PADDING,
    height: FOOTER_HEIGHT,
  },
  cancelButton: {
    width: OVERLAY_BUTTON_SIZE,
    height: OVERLAY_BUTTON_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor: "rgba(0, 0, 0, 0.15)",
    alignItems: "center",
    justifyContent: "center",
  },
  centerContainer: {
    flex: 1,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
  },
  meterRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[4],
  },
  meterStack: {
    alignItems: "center",
    justifyContent: "center",
  },
  timerText: {
    fontSize: theme.fontSize.lg,
    fontWeight: theme.fontWeight.semibold,
    fontVariant: ["tabular-nums"],
  },
  timerTextCompact: {
    fontSize: theme.fontSize.sm,
  },
  transcriptText: {
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
    textAlign: "center",
    paddingHorizontal: theme.spacing[2],
    opacity: 0.9,
  },
  actionButtonsContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  actionButton: {
    width: OVERLAY_BUTTON_SIZE,
    height: OVERLAY_BUTTON_SIZE,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  loadingContainer: {
    width: OVERLAY_BUTTON_SIZE,
    height: OVERLAY_BUTTON_SIZE,
    alignItems: "center",
    justifyContent: "center",
  },
  rewriteButton: {
    width: OVERLAY_BUTTON_SIZE,
    height: OVERLAY_BUTTON_SIZE,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255, 255, 255, 0.25)",
  },
  languageCode: {
    color: theme.colors.accentForeground,
    fontSize: 10,
    fontWeight: theme.fontWeight.semibold,
    lineHeight: 12,
  },
  tooltipText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  sparkleBadge: {
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
  },
  sparkleOverlay: {
    position: "absolute",
    top: -6,
    right: -8,
  },
}));

const OVERLAY_ACCEPT_BUTTON_BG = { backgroundColor: "rgba(255, 255, 255, 0.25)" };

const ThemedSparklesIcon = withUnistyles(Sparkles);
const sparklesColorMapping = (theme: Theme) => ({ color: theme.colors.accentForeground });
