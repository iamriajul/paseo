import { FormTextInput } from "@/components/ui/form-field";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import type {
  GestureResponderEvent,
  LayoutChangeEvent,
  NativeSyntheticEvent,
  PressableStateCallbackType,
  TextLayoutEventData,
  StyleProp,
  ViewStyle,
} from "react-native";
import { FlatList, Image, Pressable, Text, View, type ListRenderItem } from "react-native";
import { router, type Href } from "expo-router";
import { useQueryClient } from "@tanstack/react-query";
import Bold from "lucide-react-native/icons/bold";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import Download from "lucide-react-native/icons/download";
import FileText from "lucide-react-native/icons/file-text";
import Folder from "lucide-react-native/icons/folder";
import FolderPlus from "lucide-react-native/icons/folder-plus";
import ImageIcon from "lucide-react-native/icons/image";
import Italic from "lucide-react-native/icons/italic";
import LayoutGrid from "lucide-react-native/icons/layout-grid";
import List from "lucide-react-native/icons/list";
import ListOrdered from "lucide-react-native/icons/list-ordered";
import Paperclip from "lucide-react-native/icons/paperclip";
import Plus from "lucide-react-native/icons/plus";
import RotateCcw from "lucide-react-native/icons/rotate-ccw";
import Search from "lucide-react-native/icons/search";
import Trash2 from "lucide-react-native/icons/trash";
import Video from "lucide-react-native/icons/video";
import { StyleSheet } from "react-native-unistyles";
import type { TaskAttachment, TaskCard } from "@getpaseo/protocol/tasks/types";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { SidebarMenuToggle } from "@/components/headers/sidebar-menu-toggle";
import { ScreenHeader } from "@/components/headers/screen-header";
import { ScreenTitle } from "@/components/headers/screen-title";
import { Button } from "@/components/ui/button";
import { Combobox, ComboboxItem, type ComboboxOption } from "@/components/ui/combobox";
import { SegmentedControl, type SegmentedControlOption } from "@/components/ui/segmented-control";
import { useFetchQuery } from "@/data/query";
import { TitlebarDragRegion } from "@/components/desktop/titlebar-drag-region";
import { TaskVideoPreview } from "@/components/tasks/task-video-preview";
import { useIsCompactFormFactor } from "@/constants/layout";
import {
  resolveBacklogViewMode,
  useBacklogPreferences,
  type BacklogViewModePreference,
} from "@/hooks/use-backlog-preferences";
import { useToast } from "@/contexts/toast-context";
import { useFilePicker } from "@/hooks/use-file-picker";
import { useProjects } from "@/hooks/use-projects";
import { useHostFeature, useHostFeatureMap } from "@/runtime/host-features";
import { getHostRuntimeStore, useHostRuntimeClient, useHosts } from "@/runtime/host-runtime";
import {
  buildDownloadUrl,
  resolveDaemonDownloadTarget,
  useDownloadStore,
} from "@/stores/download-store";
import { useDraftStore } from "@/stores/draft-store";
import { generateDraftId } from "@/stores/draft-keys";
import type { UserComposerAttachment } from "@/attachments/types";
import type { SelectedFile } from "@/attachments/selected-file";
import { toErrorMessage } from "@/utils/error-messages";
import { buildBacklogRoute, buildNewWorkspaceRoute } from "@/utils/host-routes";
import { buildNewWorkspaceDraftKey } from "@/utils/new-workspace-draft";
import { shortenPath } from "@/utils/shorten-path";
import { formatBacklogTaskWorkspacePrompt } from "@getpaseo/protocol/tasks/prompt";
import {
  annotateMasterBacklogTasks,
  buildMasterBacklogProjectFilterOptions,
  buildMasterBacklogProjectTargets,
  fetchMasterBacklogTasks,
  filterBacklogTasksByQuery,
  filterMasterBacklogTasksByProject,
  MASTER_BACKLOG_ALL_PROJECTS_FILTER_ID,
  sortMasterBacklogTasks,
  type MasterBacklogProjectFilterOption,
  type MasterBacklogProjectTarget,
  type MasterBacklogTask,
} from "@/tasks/master-backlog";

const CARD_GAP = 12;
const MIN_GRID_CARD_WIDTH = 238;
const MAX_GRID_CARD_WIDTH = 320;
const GRID_CARD_ASPECT_RATIO = 16 / 10;
const LIST_CARD_HEIGHT = 148;
const CONTENT_PADDING = 20;
const TASKS_QUERY_KEY = "tasks.backlog";
const EMPTY_TASKS: TaskCard[] = [];
const LIST_CARD_STYLE = { height: LIST_CARD_HEIGHT } satisfies ViewStyle;
const GRID_COLUMN_WRAPPER_STYLE = { gap: CARD_GAP } satisfies ViewStyle;
const INITIAL_TASKS_TO_RENDER = 12;
const MAX_TASKS_PER_BATCH = 12;
const TASK_LIST_WINDOW_SIZE = 7;

const scrollContentStyle = {
  padding: CONTENT_PADDING,
  paddingBottom: CONTENT_PADDING * 2,
} satisfies ViewStyle;

type BacklogViewMode = BacklogViewModePreference;

interface BacklogScreenProps {
  serverId: string;
  projectId: string;
  displayName?: string;
  openCreate?: boolean;
  taskId?: string;
}

interface AttachmentPreview {
  taskId: string;
  serverId?: string;
  projectId?: string;
  attachment: TaskAttachment;
  uri: string;
  kind: "image" | "video";
}

interface PendingPickedFile extends SelectedFile {
  key: string;
  bytes: Uint8Array;
}

export interface CreateTaskInput {
  title: string;
  description: string;
  attachments: SelectedFile[];
  target?: MasterBacklogProjectTarget;
}

function renderGridIcon({ color, size }: { color: string; size: number }) {
  return <LayoutGrid color={color} size={size} />;
}

function renderListIcon({ color, size }: { color: string; size: number }) {
  return <List color={color} size={size} />;
}

const VIEW_MODE_OPTIONS: SegmentedControlOption<BacklogViewMode>[] = [
  {
    value: "grid",
    label: "Grid",
    icon: renderGridIcon,
  },
  {
    value: "list",
    label: "List",
    icon: renderListIcon,
  },
];

function activeConnectionIdFor(serverId: string): string | null {
  return getHostRuntimeStore().getSnapshot(serverId)?.activeConnectionId ?? null;
}

// Task attachments are served only by the HTTP download route; there is no session-socket read.
function readAttachmentOverSession(): Promise<never> {
  return Promise.reject(new Error("Host download URL is not available"));
}

export function BacklogScreen({
  serverId,
  projectId,
  displayName,
  openCreate = false,
  taskId,
}: BacklogScreenProps) {
  if (serverId && projectId) {
    return (
      <ProjectBacklogScreen
        serverId={serverId}
        projectId={projectId}
        displayName={displayName}
        openCreate={openCreate}
        taskId={taskId}
      />
    );
  }
  return <MasterBacklogScreen openCreate={openCreate} serverId={serverId} taskId={taskId} />;
}

function ProjectBacklogScreen({
  serverId,
  projectId,
  displayName,
  openCreate = false,
  taskId: initialTaskId,
}: BacklogScreenProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const toast = useToast();
  const client = useHostRuntimeClient(serverId);
  const supportsBacklog = useHostFeature(serverId, "taskBacklog");
  const hosts = useHosts();
  const daemonProfile = useMemo(
    () => hosts.find((host) => host.serverId === serverId),
    [hosts, serverId],
  );
  const startDownload = useDownloadStore((state) => state.startDownload);
  const isCompact = useIsCompactFormFactor();
  const { preferences: backlogPreferences, updatePreferences: updateBacklogPreferences } =
    useBacklogPreferences();
  const viewMode = resolveBacklogViewMode({
    preference: backlogPreferences.viewMode,
    isCompact,
  });
  const handleViewModeChange = useCallback(
    (next: BacklogViewMode) => {
      void updateBacklogPreferences({ viewMode: next });
    },
    [updateBacklogPreferences],
  );
  const [searchQuery, setSearchQuery] = useState("");
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<TaskCard | null>(null);

  useEffect(() => {
    if (openCreate) {
      setIsCreateOpen(true);
    }
  }, [openCreate]);
  const [preview, setPreview] = useState<AttachmentPreview | null>(null);
  const [creatingWorkspaceTaskId, setCreatingWorkspaceTaskId] = useState<string | null>(null);
  const [contentWidth, setContentWidth] = useState(0);

  const queryKey = useMemo(
    () => [TASKS_QUERY_KEY, serverId, projectId] as const,
    [serverId, projectId],
  );
  const tasksQuery = useFetchQuery({
    queryKey,
    enabled: Boolean(client && serverId && projectId && supportsBacklog),
    queryFn: async () => {
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const payload = await client.listTasks(projectId);
      if (payload.error) {
        throw new Error(payload.error);
      }
      return payload.tasks;
    },
    dataShape: "list",
    staleTimeMs: 0,
  });

  const tasks = tasksQuery.data ?? EMPTY_TASKS;
  const handledInitialTaskRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialTaskId) {
      handledInitialTaskRef.current = null;
      return;
    }
    if (!tasksQuery.isSuccess || handledInitialTaskRef.current === initialTaskId) {
      return;
    }
    const matched = tasks.find((entry) => entry.id === initialTaskId);
    if (matched) {
      handledInitialTaskRef.current = initialTaskId;
      setEditingTask(matched);
    }
  }, [initialTaskId, tasks, tasksQuery.isSuccess]);
  const visibleTasks = useMemo(() => {
    const sorted = [...tasks].sort((left, right) => {
      if (left.status !== right.status) {
        return left.status === "active" ? -1 : 1;
      }
      return left.order - right.order || left.createdAt.localeCompare(right.createdAt);
    });
    return filterBacklogTasksByQuery(sorted, searchQuery);
  }, [searchQuery, tasks]);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    setContentWidth(event.nativeEvent.layout.width);
  }, []);

  const cardWidth = useMemo(() => {
    const availableWidth = Math.max(0, contentWidth - CONTENT_PADDING * 2);
    if (availableWidth <= 0) {
      return MIN_GRID_CARD_WIDTH;
    }
    const columns = Math.max(
      1,
      Math.floor((availableWidth + CARD_GAP) / (MIN_GRID_CARD_WIDTH + CARD_GAP)),
    );
    const width = (availableWidth - CARD_GAP * (columns - 1)) / columns;
    return Math.min(MAX_GRID_CARD_WIDTH, Math.max(MIN_GRID_CARD_WIDTH, width));
  }, [contentWidth]);
  const gridColumnCount = useMemo(() => {
    const availableWidth = Math.max(0, contentWidth - CONTENT_PADDING * 2);
    if (availableWidth <= 0) {
      return 1;
    }
    return Math.max(1, Math.floor((availableWidth + CARD_GAP) / (MIN_GRID_CARD_WIDTH + CARD_GAP)));
  }, [contentWidth]);
  const gridCardStyle = useMemo(
    () => ({ width: cardWidth, aspectRatio: GRID_CARD_ASPECT_RATIO }),
    [cardWidth],
  );
  const taskCardStyle = viewMode === "grid" ? gridCardStyle : LIST_CARD_STYLE;

  const invalidateTasks = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey });
  }, [queryClient, queryKey]);

  const handleCreateTask = useCallback(
    async (input: { title: string; description: string; attachments: SelectedFile[] }) => {
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const uploaded = await Promise.all(
        input.attachments.map(async (attachment) => {
          const result = await client.uploadFile({
            fileName: attachment.fileName,
            mimeType: attachment.mimeType,
            bytes: await attachment.readBytes(),
          });
          if (result.error || !result.file) {
            throw new Error(result.error ?? `Failed to upload ${attachment.fileName}`);
          }
          return result.file;
        }),
      );
      const payload = await client.createTask({
        projectId,
        title: input.title,
        description: input.description,
        attachments: uploaded,
      });
      if (payload.error || !payload.task) {
        throw new Error(payload.error ?? "Failed to add task");
      }
      await invalidateTasks();
    },
    [client, invalidateTasks, projectId, t],
  );

  const handleUpdateTask = useCallback(
    async (
      taskId: string,
      input: { title?: string; description?: string; status?: TaskCard["status"] },
    ) => {
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const payload = await client.updateTask({ projectId, taskId, ...input });
      if (payload.error || !payload.task) {
        throw new Error(payload.error ?? "Failed to update task");
      }
      await invalidateTasks();
    },
    [client, invalidateTasks, projectId, t],
  );

  const handleDeleteTask = useCallback(
    async (taskId: string) => {
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const payload = await client.deleteTask({ projectId, taskId });
      if (payload.error) {
        throw new Error(payload.error);
      }
      await invalidateTasks();
    },
    [client, invalidateTasks, projectId, t],
  );

  const requestAttachmentToken = useCallback(
    async (taskId: string, attachment: TaskAttachment) => {
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      const token = await client.requestTaskAttachmentDownloadToken({
        projectId,
        taskId,
        attachmentId: attachment.id,
      });
      if (token.error || !token.token) {
        throw new Error(token.error ?? "Failed to open attachment");
      }
      return token;
    },
    [client, projectId, t],
  );

  const buildAttachmentUri = useCallback(
    (token: string) => {
      const target = resolveDaemonDownloadTarget(daemonProfile, activeConnectionIdFor(serverId));
      if (!target?.baseUrl) {
        throw new Error("Host download URL is not available");
      }
      return buildDownloadUrl(target.baseUrl, token);
    },
    [daemonProfile, serverId],
  );

  const handleAttachmentPress = useCallback(
    async (task: TaskCard, attachment: TaskAttachment) => {
      try {
        if (isRenderableAttachment(attachment)) {
          const token = await requestAttachmentToken(task.id, attachment);
          const downloadToken = token.token;
          if (!downloadToken) {
            throw new Error(token.error ?? "Failed to open attachment");
          }
          setPreview({
            taskId: task.id,
            serverId,
            projectId,
            attachment,
            uri: buildAttachmentUri(downloadToken),
            kind: attachment.mimeType.startsWith("video/") ? "video" : "image",
          });
          return;
        }

        await startDownload({
          serverId,
          scopeId: `task:${task.id}`,
          fileName: attachment.fileName,
          path: attachment.id,
          daemonProfile,
          activeConnectionId: activeConnectionIdFor(serverId),
          // Task attachments are not workspace paths; fs.download.* opens only those.
          openStream: null,
          readFile: readAttachmentOverSession,
          requestFileDownloadToken: async () =>
            requestAttachmentToken(task.id, attachment).then((token) => ({
              token: token.token,
              fileName: token.fileName,
              mimeType: token.mimeType,
              size: null,
              error: token.error,
            })),
        });
      } catch (error) {
        toast.error(toErrorMessage(error));
      }
    },
    [
      buildAttachmentUri,
      daemonProfile,
      projectId,
      requestAttachmentToken,
      serverId,
      startDownload,
      toast,
    ],
  );

  const handleCreateWorkspaceFromTask = useCallback(
    async (task: TaskCard) => {
      if (!client) {
        toast.error(t("workspace.terminal.hostDisconnected"));
        return;
      }
      if (!serverId || !projectId) {
        toast.error("Backlog project is unavailable");
        return;
      }
      setCreatingWorkspaceTaskId(task.id);
      try {
        const draftId = generateDraftId();
        const attachments = await buildWorkspaceDraftAttachmentsFromTask({
          task,
          requestAttachmentToken,
        });
        useDraftStore.getState().saveDraftInput({
          draftKey: buildNewWorkspaceDraftKey({
            selectedServerId: serverId,
            selectedSourceDirectory: null,
            draftId,
          }),
          draft: {
            text: formatBacklogTaskWorkspacePrompt(task),
            attachments,
          },
        });
        router.navigate(
          buildNewWorkspaceRoute({
            serverId,
            projectId,
            displayName,
            draftId,
          }) as Href,
        );
      } catch (error) {
        toast.error(toErrorMessage(error));
      } finally {
        setCreatingWorkspaceTaskId(null);
      }
    },
    [client, displayName, projectId, requestAttachmentToken, serverId, t, toast],
  );

  const handleToggleTaskStatus = useCallback(
    async (task: TaskCard) => {
      try {
        await handleUpdateTask(task.id, {
          status: task.status === "completed" ? "active" : "completed",
        });
      } catch (error) {
        toast.error(toErrorMessage(error));
      }
    },
    [handleUpdateTask, toast],
  );
  const renderTask = useCallback<ListRenderItem<TaskCard>>(
    ({ item }) => (
      <MemoizedTaskCardView
        task={item}
        mode={viewMode}
        cardStyle={taskCardStyle}
        onOpenTask={setEditingTask}
        onAttachmentPress={handleAttachmentPress}
        onCreateWorkspace={handleCreateWorkspaceFromTask}
        isCreatingWorkspace={creatingWorkspaceTaskId === item.id}
        onToggleStatus={handleToggleTaskStatus}
      />
    ),
    [
      creatingWorkspaceTaskId,
      handleAttachmentPress,
      handleCreateWorkspaceFromTask,
      handleToggleTaskStatus,
      taskCardStyle,
      viewMode,
    ],
  );
  const keyExtractor = useCallback((task: TaskCard) => task.id, []);
  const handleOpenCreate = useCallback(() => {
    setIsCreateOpen(true);
  }, []);
  const handleCloseCreate = useCallback(() => {
    setIsCreateOpen(false);
    if (!openCreate) {
      return;
    }
    // Drop the one-shot create intent so a later "+" can re-open the form and
    // so refresh doesn't resurrect a dismissed sheet.
    router.replace(
      buildBacklogRoute({
        serverId,
        projectId,
        displayName,
      }) as Href,
    );
  }, [displayName, openCreate, projectId, serverId]);
  const handleCloseEdit = useCallback(() => {
    setEditingTask(null);
    if (!initialTaskId) {
      return;
    }
    router.replace(
      buildBacklogRoute({
        serverId,
        projectId,
        displayName,
      }) as Href,
    );
  }, [displayName, initialTaskId, projectId, serverId]);
  const handleClosePreview = useCallback(() => {
    setPreview(null);
  }, []);
  const handleDownloadPreview = useCallback(() => {
    if (!preview) {
      return;
    }
    const task = tasks.find((entry) => entry.id === preview.taskId);
    if (!task) {
      return;
    }
    void handleAttachmentPress(task, {
      ...preview.attachment,
      mimeType: "application/octet-stream",
    });
  }, [handleAttachmentPress, preview, tasks]);

  const headerLeft = useMemo(
    () => (
      <>
        <SidebarMenuToggle />
        <ScreenTitle>Backlog</ScreenTitle>
      </>
    ),
    [],
  );

  const canUseBacklog = Boolean(serverId && projectId && supportsBacklog);
  const headerRight = useMemo(
    () =>
      canUseBacklog ? (
        <Button
          variant="default"
          leftIcon={Plus}
          onPress={handleOpenCreate}
          testID="backlog-add-task"
        >
          Add
        </Button>
      ) : null,
    [canUseBacklog, handleOpenCreate],
  );
  const content = useMemo(() => {
    if (!serverId || !projectId) {
      return (
        <PanelMessage
          title="Backlog unavailable"
          message="Open a project backlog from the sidebar."
        />
      );
    }
    if (!supportsBacklog) {
      return <PanelMessage title="Update the host to use this." message={null} />;
    }
    if (tasksQuery.isLoading) {
      return <PanelMessage title="Loading..." message={null} />;
    }
    if (tasksQuery.error) {
      return (
        <PanelMessage title="Could not load tasks" message={toErrorMessage(tasksQuery.error)} />
      );
    }
    if (visibleTasks.length === 0) {
      return (
        <PanelMessage
          title={searchQuery.trim() ? "No matching tasks" : "No tasks"}
          message={searchQuery.trim() ? "Try a different search." : null}
        />
      );
    }
    return (
      <View style={styles.scrollViewport} onLayout={handleLayout}>
        <FlatList
          key={viewMode === "grid" ? `${viewMode}-${gridColumnCount}` : viewMode}
          data={visibleTasks}
          renderItem={renderTask}
          keyExtractor={keyExtractor}
          style={styles.scroll}
          contentContainerStyle={scrollContentStyle}
          numColumns={viewMode === "grid" ? gridColumnCount : undefined}
          columnWrapperStyle={
            viewMode === "grid" && gridColumnCount > 1 ? GRID_COLUMN_WRAPPER_STYLE : undefined
          }
          initialNumToRender={INITIAL_TASKS_TO_RENDER}
          maxToRenderPerBatch={MAX_TASKS_PER_BATCH}
          windowSize={TASK_LIST_WINDOW_SIZE}
          keyboardShouldPersistTaps="handled"
          extraData={creatingWorkspaceTaskId}
        />
      </View>
    );
  }, [
    handleLayout,
    creatingWorkspaceTaskId,
    gridColumnCount,
    keyExtractor,
    projectId,
    renderTask,
    searchQuery,
    serverId,
    supportsBacklog,
    tasksQuery.error,
    tasksQuery.isLoading,
    viewMode,
    visibleTasks,
  ]);
  const previewDownloadHandler = preview ? handleDownloadPreview : undefined;

  return (
    <View style={styles.screen}>
      <ScreenHeader left={headerLeft} borderless right={headerRight} />
      <View style={styles.contentShell}>
        <TitlebarDragRegion />
        <View style={styles.content}>
          <View style={styles.titleRow}>
            <View style={styles.titleGroup}>
              <Text style={styles.title}>Backlog</Text>
              {displayName ? (
                <Text style={styles.subtitle} numberOfLines={1}>
                  {displayName}
                </Text>
              ) : null}
            </View>
            <SegmentedControl
              value={viewMode}
              onValueChange={handleViewModeChange}
              options={VIEW_MODE_OPTIONS}
            />
          </View>
          <BacklogSearchField value={searchQuery} onChangeText={setSearchQuery} />

          {content}
        </View>
      </View>

      <TaskFormSheet
        visible={isCreateOpen}
        projectName={displayName}
        onClose={handleCloseCreate}
        onCreate={handleCreateTask}
      />
      <TaskFormSheet
        visible={editingTask !== null}
        projectName={displayName}
        task={editingTask}
        onClose={handleCloseEdit}
        onUpdate={handleUpdateTask}
        onDelete={handleDeleteTask}
        onCreateWorkspace={handleCreateWorkspaceFromTask}
        isCreatingWorkspace={editingTask ? creatingWorkspaceTaskId === editingTask.id : false}
      />
      <TaskAttachmentPreviewSheet
        preview={preview}
        onClose={handleClosePreview}
        onDownload={previewDownloadHandler}
      />
    </View>
  );
}

function MasterBacklogScreen({
  openCreate = false,
  serverId: initialServerId,
  taskId: initialTaskId,
}: {
  openCreate?: boolean;
  serverId?: string;
  taskId?: string;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const toast = useToast();
  const runtime = getHostRuntimeStore();
  const hosts = useHosts();
  const { projects } = useProjects();
  const startDownload = useDownloadStore((state) => state.startDownload);
  const isCompact = useIsCompactFormFactor();
  const { preferences: backlogPreferences, updatePreferences: updateBacklogPreferences } =
    useBacklogPreferences();
  const viewMode = resolveBacklogViewMode({
    preference: backlogPreferences.viewMode,
    isCompact,
  });
  const handleViewModeChange = useCallback(
    (next: BacklogViewMode) => {
      void updateBacklogPreferences({ viewMode: next });
    },
    [updateBacklogPreferences],
  );
  const runtimeVersion = useSyncExternalStore(
    (onStoreChange) => runtime.subscribeAll(onStoreChange),
    () => runtime.getVersion(),
    () => runtime.getVersion(),
  );
  const allServerIds = useMemo(() => hosts.map((host) => host.serverId), [hosts]);
  const supportsListAllByServerId = useHostFeatureMap(allServerIds, "taskBacklogListAll");
  const [searchQuery, setSearchQuery] = useState("");
  const [projectFilterId, setProjectFilterId] = useState(MASTER_BACKLOG_ALL_PROJECTS_FILTER_ID);
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<MasterBacklogTask | null>(null);

  useEffect(() => {
    if (openCreate) {
      setIsCreateOpen(true);
    }
  }, [openCreate]);
  const [preview, setPreview] = useState<AttachmentPreview | null>(null);
  const [creatingWorkspaceTaskKey, setCreatingWorkspaceTaskKey] = useState<string | null>(null);
  const [contentWidth, setContentWidth] = useState(0);

  const hostProfileByServerId = useMemo(
    () => new Map(hosts.map((host) => [host.serverId, host] as const)),
    [hosts],
  );
  const supportedHosts = useMemo(
    () =>
      hosts
        .filter((host) => supportsListAllByServerId.get(host.serverId))
        .map((host) => ({ serverId: host.serverId, serverName: host.label })),
    [hosts, supportsListAllByServerId],
  );
  const supportedServerIds = useMemo(
    () => supportedHosts.map((host) => host.serverId),
    [supportedHosts],
  );
  const unsupportedHostCount = Math.max(0, hosts.length - supportedHosts.length);
  const projectTargets = useMemo(
    () =>
      buildMasterBacklogProjectTargets({
        projects,
        supportsBacklogByServerId: supportsListAllByServerId,
      }),
    [projects, supportsListAllByServerId],
  );

  const tasksQuery = useFetchQuery({
    queryKey: [TASKS_QUERY_KEY, "master", supportedServerIds.join("|"), runtimeVersion] as const,
    enabled: supportedHosts.length > 0,
    queryFn: () => fetchMasterBacklogTasks({ hosts: supportedHosts, runtime }),
    dataShape: "list",
    staleTimeMs: 5_000,
  });

  const annotatedTasks = useMemo(
    () =>
      sortMasterBacklogTasks(
        annotateMasterBacklogTasks({
          hostTasks: tasksQuery.data?.hostTasks ?? [],
          projects,
        }),
      ),
    [projects, tasksQuery.data?.hostTasks],
  );
  const handledInitialTaskRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialTaskId) {
      handledInitialTaskRef.current = null;
      return;
    }
    if (!tasksQuery.isSuccess || handledInitialTaskRef.current === initialTaskId) {
      return;
    }
    const matched = annotatedTasks.find(
      (entry) =>
        entry.id === initialTaskId && (!initialServerId || entry.serverId === initialServerId),
    );
    if (matched) {
      handledInitialTaskRef.current = initialTaskId;
      setEditingTask(matched);
    }
  }, [annotatedTasks, initialServerId, initialTaskId, tasksQuery.isSuccess]);
  const projectFilterOptions = useMemo(
    () => buildMasterBacklogProjectFilterOptions(annotatedTasks),
    [annotatedTasks],
  );
  const resolvedProjectFilterId = useMemo(() => {
    if (projectFilterId === MASTER_BACKLOG_ALL_PROJECTS_FILTER_ID) {
      return MASTER_BACKLOG_ALL_PROJECTS_FILTER_ID;
    }
    if (projectFilterOptions.some((option) => option.id === projectFilterId)) {
      return projectFilterId;
    }
    return MASTER_BACKLOG_ALL_PROJECTS_FILTER_ID;
  }, [projectFilterId, projectFilterOptions]);
  const visibleTasks = useMemo(() => {
    const projectFiltered = filterMasterBacklogTasksByProject(
      annotatedTasks,
      resolvedProjectFilterId,
    );
    return filterBacklogTasksByQuery(projectFiltered, searchQuery);
  }, [annotatedTasks, resolvedProjectFilterId, searchQuery]);

  const handleLayout = useCallback((event: LayoutChangeEvent) => {
    setContentWidth(event.nativeEvent.layout.width);
  }, []);

  const cardWidth = useMemo(() => {
    const availableWidth = Math.max(0, contentWidth - CONTENT_PADDING * 2);
    if (availableWidth <= 0) {
      return MIN_GRID_CARD_WIDTH;
    }
    const columns = Math.max(
      1,
      Math.floor((availableWidth + CARD_GAP) / (MIN_GRID_CARD_WIDTH + CARD_GAP)),
    );
    const width = (availableWidth - CARD_GAP * (columns - 1)) / columns;
    return Math.min(MAX_GRID_CARD_WIDTH, Math.max(MIN_GRID_CARD_WIDTH, width));
  }, [contentWidth]);
  const gridColumnCount = useMemo(() => {
    const availableWidth = Math.max(0, contentWidth - CONTENT_PADDING * 2);
    if (availableWidth <= 0) {
      return 1;
    }
    return Math.max(1, Math.floor((availableWidth + CARD_GAP) / (MIN_GRID_CARD_WIDTH + CARD_GAP)));
  }, [contentWidth]);
  const gridCardStyle = useMemo(
    () => ({ width: cardWidth, aspectRatio: GRID_CARD_ASPECT_RATIO }),
    [cardWidth],
  );
  const taskCardStyle = viewMode === "grid" ? gridCardStyle : LIST_CARD_STYLE;

  const invalidateTasks = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: [TASKS_QUERY_KEY] });
  }, [queryClient]);

  const requireClient = useCallback(
    (serverId: string) => {
      const client = runtime.getClient(serverId);
      if (!client) {
        throw new Error(t("workspace.terminal.hostDisconnected"));
      }
      return client;
    },
    [runtime, t],
  );

  const requestAttachmentToken = useCallback(
    async (task: MasterBacklogTask, attachment: TaskAttachment) => {
      const client = requireClient(task.serverId);
      const token = await client.requestTaskAttachmentDownloadToken({
        projectId: task.projectId,
        taskId: task.id,
        attachmentId: attachment.id,
      });
      if (token.error || !token.token) {
        throw new Error(token.error ?? "Failed to open attachment");
      }
      return token;
    },
    [requireClient],
  );

  const buildAttachmentUri = useCallback(
    (serverId: string, token: string) => {
      const target = resolveDaemonDownloadTarget(
        hostProfileByServerId.get(serverId),
        activeConnectionIdFor(serverId),
      );
      if (!target?.baseUrl) {
        throw new Error("Host download URL is not available");
      }
      return buildDownloadUrl(target.baseUrl, token);
    },
    [hostProfileByServerId],
  );

  const handleAttachmentPress = useCallback(
    async (task: MasterBacklogTask, attachment: TaskAttachment) => {
      try {
        if (isRenderableAttachment(attachment)) {
          const token = await requestAttachmentToken(task, attachment);
          const downloadToken = token.token;
          if (!downloadToken) {
            throw new Error(token.error ?? "Failed to open attachment");
          }
          setPreview({
            taskId: task.id,
            serverId: task.serverId,
            projectId: task.projectId,
            attachment,
            uri: buildAttachmentUri(task.serverId, downloadToken),
            kind: attachment.mimeType.startsWith("video/") ? "video" : "image",
          });
          return;
        }

        await startDownload({
          serverId: task.serverId,
          scopeId: `task:${task.id}`,
          fileName: attachment.fileName,
          path: attachment.id,
          daemonProfile: hostProfileByServerId.get(task.serverId),
          activeConnectionId: activeConnectionIdFor(task.serverId),
          // Task attachments are not workspace paths; fs.download.* opens only those.
          openStream: null,
          readFile: readAttachmentOverSession,
          requestFileDownloadToken: async () =>
            requestAttachmentToken(task, attachment).then((token) => ({
              token: token.token,
              fileName: token.fileName,
              mimeType: token.mimeType,
              size: null,
              error: token.error,
            })),
        });
      } catch (error) {
        toast.error(toErrorMessage(error));
      }
    },
    [buildAttachmentUri, hostProfileByServerId, requestAttachmentToken, startDownload, toast],
  );

  const handleCreateTask = useCallback(
    async (input: CreateTaskInput) => {
      if (!input.target) {
        throw new Error("Project is required");
      }
      const client = requireClient(input.target.serverId);
      const uploaded = await Promise.all(
        input.attachments.map(async (attachment) => {
          const result = await client.uploadFile({
            fileName: attachment.fileName,
            mimeType: attachment.mimeType,
            bytes: await attachment.readBytes(),
          });
          if (result.error || !result.file) {
            throw new Error(result.error ?? `Failed to upload ${attachment.fileName}`);
          }
          return result.file;
        }),
      );
      const payload = await client.createTask({
        projectId: input.target.projectId,
        title: input.title,
        description: input.description,
        attachments: uploaded,
      });
      if (payload.error || !payload.task) {
        throw new Error(payload.error ?? "Failed to add task");
      }
      await invalidateTasks();
    },
    [invalidateTasks, requireClient],
  );

  const updateTask = useCallback(
    async (
      task: MasterBacklogTask,
      input: { title?: string; description?: string; status?: TaskCard["status"] },
    ) => {
      const client = requireClient(task.serverId);
      const payload = await client.updateTask({
        projectId: task.projectId,
        taskId: task.id,
        ...input,
      });
      if (payload.error || !payload.task) {
        throw new Error(payload.error ?? "Failed to update task");
      }
      await invalidateTasks();
    },
    [invalidateTasks, requireClient],
  );

  const handleUpdateTask = useCallback(
    async (
      taskId: string,
      input: { title?: string; description?: string; status?: TaskCard["status"] },
    ) => {
      if (!editingTask || editingTask.id !== taskId) {
        throw new Error("Task is unavailable");
      }
      await updateTask(editingTask, input);
    },
    [editingTask, updateTask],
  );

  const handleDeleteTask = useCallback(
    async (taskId: string) => {
      if (!editingTask || editingTask.id !== taskId) {
        throw new Error("Task is unavailable");
      }
      const client = requireClient(editingTask.serverId);
      const payload = await client.deleteTask({
        projectId: editingTask.projectId,
        taskId,
      });
      if (payload.error) {
        throw new Error(payload.error);
      }
      await invalidateTasks();
    },
    [editingTask, invalidateTasks, requireClient],
  );

  const handleCreateWorkspaceFromTask = useCallback(
    async (task: MasterBacklogTask) => {
      setCreatingWorkspaceTaskKey(task.taskKey);
      try {
        const draftId = generateDraftId();
        const attachments = await buildWorkspaceDraftAttachmentsFromTask({
          task,
          requestAttachmentToken: (_taskId, attachment) =>
            requestAttachmentToken(task, attachment).then((token) => ({
              path: token.path,
              error: token.error,
            })),
        });
        useDraftStore.getState().saveDraftInput({
          draftKey: buildNewWorkspaceDraftKey({
            selectedServerId: task.serverId,
            selectedSourceDirectory: null,
            draftId,
          }),
          draft: {
            text: formatBacklogTaskWorkspacePrompt(task),
            attachments,
          },
        });
        router.navigate(
          buildNewWorkspaceRoute({
            serverId: task.serverId,
            projectId: task.projectId,
            displayName: task.projectName,
            draftId,
          }) as Href,
        );
      } catch (error) {
        toast.error(toErrorMessage(error));
      } finally {
        setCreatingWorkspaceTaskKey(null);
      }
    },
    [requestAttachmentToken, toast],
  );

  const handleToggleTaskStatus = useCallback(
    async (task: MasterBacklogTask) => {
      try {
        await updateTask(task, {
          status: task.status === "completed" ? "active" : "completed",
        });
      } catch (error) {
        toast.error(toErrorMessage(error));
      }
    },
    [toast, updateTask],
  );
  const renderTask = useCallback<ListRenderItem<MasterBacklogTask>>(
    ({ item }) => (
      <MemoizedTaskCardView
        task={item}
        mode={viewMode}
        cardStyle={taskCardStyle}
        contextLabel={`${item.projectName} - ${item.serverName}`}
        onOpenTask={setEditingTask}
        onAttachmentPress={handleAttachmentPress}
        onCreateWorkspace={handleCreateWorkspaceFromTask}
        isCreatingWorkspace={creatingWorkspaceTaskKey === item.taskKey}
        onToggleStatus={handleToggleTaskStatus}
      />
    ),
    [
      creatingWorkspaceTaskKey,
      handleAttachmentPress,
      handleCreateWorkspaceFromTask,
      handleToggleTaskStatus,
      taskCardStyle,
      viewMode,
    ],
  );
  const keyExtractor = useCallback((task: MasterBacklogTask) => task.taskKey, []);

  const handleOpenCreate = useCallback(() => {
    setIsCreateOpen(true);
  }, []);
  const handleCloseCreate = useCallback(() => {
    setIsCreateOpen(false);
    if (!openCreate) {
      return;
    }
    router.replace(buildBacklogRoute() as Href);
  }, [openCreate]);
  const handleCloseEdit = useCallback(() => {
    setEditingTask(null);
    if (!initialTaskId) {
      return;
    }
    router.replace(buildBacklogRoute() as Href);
  }, [initialTaskId]);
  const handleClosePreview = useCallback(() => {
    setPreview(null);
  }, []);
  const handleDownloadPreview = useCallback(() => {
    if (!preview?.serverId || !preview.projectId) {
      return;
    }
    const task = visibleTasks.find(
      (entry) =>
        entry.id === preview.taskId &&
        entry.serverId === preview.serverId &&
        entry.projectId === preview.projectId,
    );
    if (!task) {
      return;
    }
    void handleAttachmentPress(task, {
      ...preview.attachment,
      mimeType: "application/octet-stream",
    });
  }, [handleAttachmentPress, preview, visibleTasks]);
  const handleCreateWorkspaceFromEditingTask = useCallback(() => {
    if (editingTask) {
      void handleCreateWorkspaceFromTask(editingTask);
    }
  }, [editingTask, handleCreateWorkspaceFromTask]);

  const headerLeft = useMemo(
    () => (
      <>
        <SidebarMenuToggle />
        <ScreenTitle>Backlog</ScreenTitle>
      </>
    ),
    [],
  );
  const headerRight = useMemo(
    () => (
      <Button
        variant="default"
        leftIcon={Plus}
        onPress={handleOpenCreate}
        disabled={projectTargets.length === 0}
        testID="backlog-add-task"
      >
        Add
      </Button>
    ),
    [handleOpenCreate, projectTargets.length],
  );

  const showUnsupportedNotice = unsupportedHostCount > 0 && supportedHosts.length > 0;
  const hostErrors = tasksQuery.data?.hostErrors ?? [];
  const listHeader = useMemo(
    () => (
      <>
        {showUnsupportedNotice ? (
          <BacklogNotice message="Some hosts need an update before their backlog can appear here." />
        ) : null}
        {hostErrors.length > 0 ? (
          <BacklogNotice message="Some hosts could not load backlog tasks." />
        ) : null}
      </>
    ),
    [hostErrors.length, showUnsupportedNotice],
  );
  const content = useMemo(() => {
    if (hosts.length === 0) {
      return <PanelMessage title="No hosts" message="Connect a host to use Backlog." />;
    }
    if (supportedHosts.length === 0) {
      return (
        <PanelMessage
          title="Update hosts to use this."
          message="Master Backlog needs a newer host."
        />
      );
    }
    if (tasksQuery.isLoading && tasksQuery.data === undefined) {
      return <PanelMessage title="Loading..." message={null} />;
    }
    if (tasksQuery.error) {
      return (
        <PanelMessage title="Could not load tasks" message={toErrorMessage(tasksQuery.error)} />
      );
    }
    if (visibleTasks.length === 0) {
      const hasActiveFilters =
        Boolean(searchQuery.trim()) ||
        resolvedProjectFilterId !== MASTER_BACKLOG_ALL_PROJECTS_FILTER_ID;
      return (
        <PanelMessage
          title={hasActiveFilters ? "No matching tasks" : "No tasks"}
          message={hasActiveFilters ? "Try a different search or project filter." : null}
        />
      );
    }
    return (
      <View style={styles.scrollViewport} onLayout={handleLayout}>
        <FlatList
          key={viewMode === "grid" ? `${viewMode}-${gridColumnCount}` : viewMode}
          data={visibleTasks}
          renderItem={renderTask}
          keyExtractor={keyExtractor}
          style={styles.scroll}
          contentContainerStyle={scrollContentStyle}
          numColumns={viewMode === "grid" ? gridColumnCount : undefined}
          columnWrapperStyle={
            viewMode === "grid" && gridColumnCount > 1 ? GRID_COLUMN_WRAPPER_STYLE : undefined
          }
          ListHeaderComponent={listHeader}
          initialNumToRender={INITIAL_TASKS_TO_RENDER}
          maxToRenderPerBatch={MAX_TASKS_PER_BATCH}
          windowSize={TASK_LIST_WINDOW_SIZE}
          keyboardShouldPersistTaps="handled"
          extraData={creatingWorkspaceTaskKey}
        />
      </View>
    );
  }, [
    creatingWorkspaceTaskKey,
    handleLayout,
    gridColumnCount,
    hosts.length,
    keyExtractor,
    listHeader,
    resolvedProjectFilterId,
    renderTask,
    searchQuery,
    supportedHosts.length,
    tasksQuery.data,
    tasksQuery.error,
    tasksQuery.isLoading,
    viewMode,
    visibleTasks,
  ]);
  const previewDownloadHandler = preview ? handleDownloadPreview : undefined;

  return (
    <View style={styles.screen}>
      <ScreenHeader left={headerLeft} borderless right={headerRight} />
      <View style={styles.contentShell}>
        <TitlebarDragRegion />
        <View style={styles.content}>
          <View style={styles.titleRow}>
            <View style={styles.titleGroup}>
              <Text style={styles.title}>Backlog</Text>
              <Text style={styles.subtitle} numberOfLines={1}>
                All hosts
              </Text>
            </View>
            <SegmentedControl
              value={viewMode}
              onValueChange={handleViewModeChange}
              options={VIEW_MODE_OPTIONS}
            />
          </View>
          <View style={styles.filterRow}>
            <MasterBacklogProjectFilter
              options={projectFilterOptions}
              value={resolvedProjectFilterId}
              onSelect={setProjectFilterId}
            />
          </View>
          <BacklogSearchField value={searchQuery} onChangeText={setSearchQuery} />

          {content}
        </View>
      </View>

      <TaskFormSheet
        visible={isCreateOpen}
        projectTargets={projectTargets}
        onClose={handleCloseCreate}
        onCreate={handleCreateTask}
      />
      <TaskFormSheet
        visible={editingTask !== null}
        projectName={
          editingTask ? `${editingTask.projectName} - ${editingTask.serverName}` : undefined
        }
        task={editingTask}
        onClose={handleCloseEdit}
        onUpdate={handleUpdateTask}
        onDelete={handleDeleteTask}
        onCreateWorkspace={handleCreateWorkspaceFromEditingTask}
        isCreatingWorkspace={editingTask ? creatingWorkspaceTaskKey === editingTask.taskKey : false}
      />
      <TaskAttachmentPreviewSheet
        preview={preview}
        onClose={handleClosePreview}
        onDownload={previewDownloadHandler}
      />
    </View>
  );
}

function MasterBacklogProjectFilter({
  options,
  value,
  onSelect,
}: {
  options: readonly MasterBacklogProjectFilterOption[];
  value: string;
  onSelect: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<View | null>(null);
  const comboboxOptions = useMemo<ComboboxOption[]>(
    () => [
      { id: MASTER_BACKLOG_ALL_PROJECTS_FILTER_ID, label: "All projects" },
      ...options.map((option) => ({ id: option.id, label: option.label })),
    ],
    [options],
  );
  const selectedLabel =
    value === MASTER_BACKLOG_ALL_PROJECTS_FILTER_ID
      ? "All projects"
      : (options.find((option) => option.id === value)?.label ?? "All projects");
  const triggerStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.projectFilterTrigger,
      (Boolean(hovered) || pressed || open) && styles.projectFilterTriggerActive,
    ],
    [open],
  );
  const handlePress = useCallback(() => {
    setOpen((current) => !current);
  }, []);
  const handleSelect = useCallback(
    (id: string) => {
      onSelect(id);
      setOpen(false);
    },
    [onSelect],
  );

  if (options.length === 0) {
    return null;
  }

  return (
    <>
      <View ref={anchorRef} collapsable={false} style={styles.projectFilterWrap}>
        <Pressable
          onPress={handlePress}
          style={triggerStyle}
          accessibilityRole="button"
          accessibilityLabel={`Filter by project: ${selectedLabel}`}
          testID="backlog-project-filter-trigger"
        >
          <Folder size={14} color={styles.chevron.color} />
          <Text style={styles.projectFilterTriggerText} numberOfLines={1}>
            {selectedLabel}
          </Text>
          <ChevronDown size={14} color={styles.chevron.color} />
        </Pressable>
      </View>
      <Combobox
        options={comboboxOptions}
        value={value}
        onSelect={handleSelect}
        searchable={options.length > 6}
        searchPlaceholder="Search projects..."
        emptyText="No projects found"
        title="Filter by project"
        open={open}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        desktopPlacement="bottom-start"
      />
    </>
  );
}

function BacklogSearchField({
  onChangeText,
}: {
  value: string;
  onChangeText: (value: string) => void;
}) {
  return (
    <View style={styles.searchField}>
      <Search size={16} color={styles.searchIcon.color} />
      <FormTextInput
        onChangeText={onChangeText}
        placeholder="Search tasks..."
        style={styles.searchInput}
        autoCapitalize="none"
        autoCorrect={false}
        testID="backlog-search"
      />
    </View>
  );
}

function PanelMessage({ title, message }: { title: string; message: string | null }) {
  return (
    <View style={styles.panelMessage}>
      <Text style={styles.panelMessageTitle}>{title}</Text>
      {message ? <Text style={styles.panelMessageText}>{message}</Text> : null}
    </View>
  );
}

function BacklogNotice({ message }: { message: string }) {
  return (
    <View style={styles.notice}>
      <Text style={styles.noticeText}>{message}</Text>
    </View>
  );
}

function TaskCardView<TTask extends TaskCard>({
  task,
  mode,
  cardStyle,
  contextLabel,
  onOpenTask,
  onAttachmentPress,
  onCreateWorkspace,
  isCreatingWorkspace,
  onToggleStatus,
}: {
  task: TTask;
  mode: BacklogViewMode;
  cardStyle: StyleProp<ViewStyle>;
  contextLabel?: string | null;
  onOpenTask: (task: TTask) => void;
  onAttachmentPress: (task: TTask, attachment: TaskAttachment) => void;
  onCreateWorkspace: (task: TTask) => void;
  isCreatingWorkspace: boolean;
  onToggleStatus: (task: TTask) => void;
}) {
  const isCompleted = task.status === "completed";
  const titleLineLimit = getTaskTitleLineLimit({
    mode,
    hasAttachments: task.attachments.length > 0,
  });
  const [titleLineCount, setTitleLineCount] = useState(1);
  const taskTitleStyle = useMemo(
    () => [styles.taskTitle, isCompleted ? styles.taskTitleCompleted : null],
    [isCompleted],
  );
  const descriptionLineLimit = getTaskDescriptionLineLimit({
    mode,
    titleLineCount,
    titleLineLimit,
  });
  const shouldShowDescription = Boolean(task.description && descriptionLineLimit > 0);
  const handleAttachmentPressForTask = useCallback(
    (_task: TaskCard, attachment: TaskAttachment) => {
      onAttachmentPress(task, attachment);
    },
    [onAttachmentPress, task],
  );
  const attachmentSummary = renderAttachmentSummary(task, mode, handleAttachmentPressForTask);
  const cardPressableStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.taskCard,
      mode === "list" ? styles.taskCardList : null,
      isCompleted ? styles.taskCardCompleted : null,
      Boolean(hovered) || pressed ? styles.taskCardHovered : null,
      cardStyle,
    ],
    [cardStyle, isCompleted, mode],
  );
  const handleStatusPress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      onToggleStatus(task);
    },
    [onToggleStatus, task],
  );
  const handleCreateWorkspacePress = useCallback(
    (event: GestureResponderEvent) => {
      event.stopPropagation();
      onCreateWorkspace(task);
    },
    [onCreateWorkspace, task],
  );
  const handlePress = useCallback(() => {
    onOpenTask(task);
  }, [onOpenTask, task]);
  const handleTitleTextLayout = useCallback((event: NativeSyntheticEvent<TextLayoutEventData>) => {
    setTitleLineCount(event.nativeEvent.lines.length);
  }, []);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={task.title}
      onPress={handlePress}
      style={cardPressableStyle}
      testID={`task-card-${task.id}`}
    >
      <View style={styles.taskCardHeader}>
        <Text
          style={taskTitleStyle}
          numberOfLines={titleLineLimit}
          onTextLayout={handleTitleTextLayout}
        >
          {task.title}
        </Text>
        <View style={styles.taskCardActions}>
          <Button
            size="sm"
            variant="ghost"
            leftIcon={FolderPlus}
            onPress={handleCreateWorkspacePress}
            loading={isCreatingWorkspace}
            accessibilityLabel="Create workspace from task"
          />
          <Button
            size="sm"
            variant="ghost"
            leftIcon={isCompleted ? RotateCcw : Check}
            onPress={handleStatusPress}
            accessibilityLabel={isCompleted ? "Reopen task" : "Complete task"}
          />
        </View>
      </View>
      {shouldShowDescription ? (
        <Text style={styles.taskDescription} numberOfLines={descriptionLineLimit}>
          {task.description}
        </Text>
      ) : null}
      {contextLabel ? (
        <Text style={styles.taskContext} numberOfLines={1}>
          {contextLabel}
        </Text>
      ) : null}
      {attachmentSummary}
    </Pressable>
  );
}

const MemoizedTaskCardView = memo(TaskCardView) as typeof TaskCardView;

function getTaskTitleLineLimit(input: { mode: BacklogViewMode; hasAttachments: boolean }): number {
  if (input.mode === "list") {
    return 4;
  }
  return input.hasAttachments ? 5 : 7;
}

function getTaskDescriptionLineLimit(input: {
  mode: BacklogViewMode;
  titleLineCount: number;
  titleLineLimit: number;
}): number {
  if (input.titleLineCount >= input.titleLineLimit) {
    return 0;
  }
  return input.mode === "grid" ? 5 : 3;
}

function renderAttachmentSummary(
  task: TaskCard,
  mode: BacklogViewMode,
  onAttachmentPress: (task: TaskCard, attachment: TaskAttachment) => void,
) {
  if (task.attachments.length === 0) {
    return null;
  }
  if (mode === "grid") {
    return <AttachmentGrid task={task} onAttachmentPress={onAttachmentPress} />;
  }
  return <AttachmentFileList task={task} onAttachmentPress={onAttachmentPress} />;
}

function AttachmentGrid({
  task,
  onAttachmentPress,
}: {
  task: TaskCard;
  onAttachmentPress: (task: TaskCard, attachment: TaskAttachment) => void;
}) {
  return (
    <View style={styles.attachmentGrid}>
      {task.attachments.slice(0, 4).map((attachment) => (
        <AttachmentTile
          key={attachment.id}
          task={task}
          attachment={attachment}
          onAttachmentPress={onAttachmentPress}
        />
      ))}
      {task.attachments.length > 4 ? (
        <View style={styles.attachmentTile}>
          <Text style={styles.attachmentOverflow}>+{task.attachments.length - 4}</Text>
        </View>
      ) : null}
    </View>
  );
}

function AttachmentFileList({
  task,
  onAttachmentPress,
}: {
  task: TaskCard;
  onAttachmentPress: (task: TaskCard, attachment: TaskAttachment) => void;
}) {
  return (
    <View style={styles.attachmentList}>
      {task.attachments.slice(0, 3).map((attachment) => (
        <AttachmentFileChip
          key={attachment.id}
          task={task}
          attachment={attachment}
          onAttachmentPress={onAttachmentPress}
        />
      ))}
      {task.attachments.length > 3 ? (
        <Text style={styles.fileChipMore}>+{task.attachments.length - 3}</Text>
      ) : null}
    </View>
  );
}

function AttachmentTile({
  task,
  attachment,
  onAttachmentPress,
}: {
  task: TaskCard;
  attachment: TaskAttachment;
  onAttachmentPress: (task: TaskCard, attachment: TaskAttachment) => void;
}) {
  const Icon = getAttachmentIcon(attachment.mimeType);
  const handlePress = useCallback(() => {
    onAttachmentPress(task, attachment);
  }, [attachment, onAttachmentPress, task]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={attachment.fileName}
      onPress={handlePress}
      style={styles.attachmentTile}
    >
      <Icon size={15} color="#9ca3af" />
      <Text style={styles.attachmentTileText} numberOfLines={1}>
        {attachment.fileName}
      </Text>
    </Pressable>
  );
}

function AttachmentFileChip({
  task,
  attachment,
  onAttachmentPress,
}: {
  task: TaskCard;
  attachment: TaskAttachment;
  onAttachmentPress: (task: TaskCard, attachment: TaskAttachment) => void;
}) {
  const handlePress = useCallback(() => {
    onAttachmentPress(task, attachment);
  }, [attachment, onAttachmentPress, task]);

  return (
    <Pressable onPress={handlePress} style={styles.fileChip}>
      <Text style={styles.fileChipText} numberOfLines={1}>
        {attachment.fileName}
      </Text>
    </Pressable>
  );
}

function getAttachmentIcon(mimeType: string) {
  if (mimeType.startsWith("image/")) {
    return ImageIcon;
  }
  if (mimeType.startsWith("video/")) {
    return Video;
  }
  return FileText;
}

export function TaskFormSheet({
  visible,
  projectName,
  projectTargets,
  preferredTargetOptionId,
  task,
  onClose,
  onCreate,
  onUpdate,
  onDelete,
  onCreateWorkspace,
  isCreatingWorkspace,
}: {
  visible: boolean;
  projectName?: string;
  projectTargets?: readonly MasterBacklogProjectTarget[];
  /** When opening create from a project, pre-select that target. */
  preferredTargetOptionId?: string;
  task?: TaskCard | null;
  onClose: () => void;
  onCreate?: (input: CreateTaskInput) => Promise<void>;
  onUpdate?: (
    taskId: string,
    input: { title?: string; description?: string; status?: TaskCard["status"] },
  ) => Promise<void>;
  onDelete?: (taskId: string) => Promise<void>;
  onCreateWorkspace?: (task: TaskCard) => void;
  isCreatingWorkspace?: boolean;
}) {
  const { pickFiles } = useFilePicker();
  const isEdit = Boolean(task);
  const nextAttachmentKey = useRef(0);
  const [projectPickerOpen, setProjectPickerOpen] = useState(false);
  const projectPickerAnchorRef = useRef<View | null>(null);
  const [title, setTitle] = useState(task?.title ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const [attachments, setAttachments] = useState<PendingPickedFile[]>([]);
  const [selectedTargetOptionId, setSelectedTargetOptionId] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  const wasVisibleRef = useRef(false);
  const lastSeedTaskIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!visible) {
      wasVisibleRef.current = false;
      return;
    }
    const taskId = task?.id ?? null;
    const justOpened = !wasVisibleRef.current;
    const taskChanged = taskId !== lastSeedTaskIdRef.current;
    wasVisibleRef.current = true;
    lastSeedTaskIdRef.current = taskId;
    if (!justOpened && !taskChanged) {
      return;
    }
    setTitle(task?.title ?? "");
    setDescription(task?.description ?? "");
    setAttachments([]);
    const preferred =
      preferredTargetOptionId &&
      projectTargets?.some((target) => target.optionId === preferredTargetOptionId)
        ? preferredTargetOptionId
        : (projectTargets?.[0]?.optionId ?? "");
    setSelectedTargetOptionId(preferred);
    setError(null);
    setResetKey((current) => current + 1);
  }, [preferredTargetOptionId, projectTargets, task?.description, task?.id, task?.title, visible]);

  useEffect(() => {
    if (!visible || isEdit || !projectTargets) {
      return;
    }
    setSelectedTargetOptionId((current) => {
      if (current && projectTargets.some((target) => target.optionId === current)) {
        return current;
      }
      if (
        preferredTargetOptionId &&
        projectTargets.some((target) => target.optionId === preferredTargetOptionId)
      ) {
        return preferredTargetOptionId;
      }
      return projectTargets[0]?.optionId ?? "";
    });
  }, [isEdit, preferredTargetOptionId, projectTargets, visible]);

  const targetByOptionId = useMemo(
    () => new Map((projectTargets ?? []).map((target) => [target.optionId, target] as const)),
    [projectTargets],
  );
  const selectedProjectTarget = targetByOptionId.get(selectedTargetOptionId) ?? null;

  const header = useMemo<SheetHeader>(
    () => ({
      title: isEdit ? "Edit task" : "Add task",
      subtitle: projectName ? <Text style={styles.sheetSubtitle}>{projectName}</Text> : undefined,
    }),
    [isEdit, projectName],
  );

  const insertMarkdown = useCallback((snippet: string) => {
    setDescription((current) => {
      const separator = current.length > 0 && !current.endsWith("\n") ? "\n" : "";
      return `${current}${separator}${snippet}`;
    });
    setResetKey((current) => current + 1);
  }, []);

  const handlePickFiles = useCallback(async () => {
    const picked = await pickFiles();
    if (!picked || picked.length === 0) {
      return;
    }
    const pickedWithBytes = await Promise.all(
      picked.map(async (attachment) => {
        const bytes = await attachment.readBytes();
        const key = `${attachment.fileName}-${bytes.byteLength}-${nextAttachmentKey.current}`;
        nextAttachmentKey.current += 1;
        return {
          fileName: attachment.fileName,
          mimeType: attachment.mimeType,
          readBytes: attachment.readBytes,
          key,
          bytes,
        };
      }),
    );
    setAttachments((current) => [...current, ...pickedWithBytes]);
  }, [pickFiles]);

  const handleSubmit = useCallback(async () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError("Title is required");
      return;
    }
    if (!isEdit && projectTargets && !selectedProjectTarget) {
      setError("Project is required");
      return;
    }
    setIsSubmitting(true);
    setError(null);
    try {
      if (task && onUpdate) {
        await onUpdate(task.id, { title: trimmedTitle, description });
      } else if (onCreate) {
        await onCreate({
          title: trimmedTitle,
          description,
          attachments,
          ...(selectedProjectTarget ? { target: selectedProjectTarget } : {}),
        });
      }
      onClose();
    } catch (submitError) {
      setError(toErrorMessage(submitError));
    } finally {
      setIsSubmitting(false);
    }
  }, [
    attachments,
    description,
    isEdit,
    onClose,
    onCreate,
    onUpdate,
    projectTargets,
    selectedProjectTarget,
    task,
    title,
  ]);

  const handleDelete = useCallback(async () => {
    if (!task || !onDelete) {
      return;
    }
    setIsDeleting(true);
    setError(null);
    try {
      await onDelete(task.id);
      onClose();
    } catch (deleteError) {
      setError(toErrorMessage(deleteError));
    } finally {
      setIsDeleting(false);
    }
  }, [onClose, onDelete, task]);
  const handleCreateWorkspace = useCallback(() => {
    if (task && onCreateWorkspace) {
      onCreateWorkspace({
        ...task,
        title: title.trim() || task.title,
        description,
      });
      onClose();
    }
  }, [description, onClose, onCreateWorkspace, task, title]);

  const insertBold = useCallback(() => {
    insertMarkdown("**bold**");
  }, [insertMarkdown]);
  const insertItalic = useCallback(() => {
    insertMarkdown("_italic_");
  }, [insertMarkdown]);
  const insertUnorderedList = useCallback(() => {
    insertMarkdown("- ");
  }, [insertMarkdown]);
  const insertOrderedList = useCallback(() => {
    insertMarkdown("1. ");
  }, [insertMarkdown]);

  const footer = useMemo(
    () => (
      <View style={styles.sheetFooter}>
        {isEdit ? (
          <View style={styles.sheetFooterLeft}>
            <Button
              variant="outline"
              leftIcon={FolderPlus}
              onPress={handleCreateWorkspace}
              loading={isCreatingWorkspace}
              disabled={isSubmitting || isDeleting}
            >
              Create workspace
            </Button>
            <Button
              variant="ghost"
              leftIcon={Trash2}
              onPress={handleDelete}
              loading={isDeleting}
              disabled={isSubmitting || Boolean(isCreatingWorkspace)}
            >
              Delete
            </Button>
          </View>
        ) : (
          <View />
        )}
        <View style={styles.sheetFooterRight}>
          <Button variant="ghost" onPress={onClose} disabled={isSubmitting || isDeleting}>
            Cancel
          </Button>
          <Button
            variant="default"
            onPress={handleSubmit}
            loading={isSubmitting}
            disabled={isDeleting || Boolean(isCreatingWorkspace)}
          >
            {isEdit ? "Save" : "Add"}
          </Button>
        </View>
      </View>
    ),
    [
      handleCreateWorkspace,
      handleDelete,
      handleSubmit,
      isCreatingWorkspace,
      isDeleting,
      isEdit,
      isSubmitting,
      onClose,
    ],
  );

  if (!visible) {
    return null;
  }

  return (
    <AdaptiveModalSheet
      header={header}
      visible={visible}
      onClose={onClose}
      footer={footer}
      desktopMaxWidth={620}
      testID="task-form-sheet"
    >
      {!isEdit && projectTargets ? (
        <View style={styles.field}>
          <Text style={styles.label}>Project</Text>
          <TaskProjectTargetPicker
            targets={projectTargets}
            targetByOptionId={targetByOptionId}
            value={selectedTargetOptionId}
            selectedTarget={selectedProjectTarget}
            open={projectPickerOpen}
            onOpenChange={setProjectPickerOpen}
            anchorRef={projectPickerAnchorRef}
            onSelect={setSelectedTargetOptionId}
          />
        </View>
      ) : null}
      <View style={styles.field}>
        <Text style={styles.label}>Title</Text>
        <FormTextInput
          initialValue={title}
          resetKey={`task-title-${task?.id ?? "new"}-${resetKey}`}
          onChangeText={setTitle}
          placeholder="Task title"
          style={styles.input}
          autoFocus
        />
      </View>
      <View style={styles.field}>
        <View style={styles.labelRow}>
          <Text style={styles.label}>Description</Text>
          <View style={styles.formatToolbar}>
            <Button size="sm" variant="ghost" leftIcon={Bold} onPress={insertBold} />
            <Button size="sm" variant="ghost" leftIcon={Italic} onPress={insertItalic} />
            <Button size="sm" variant="ghost" leftIcon={List} onPress={insertUnorderedList} />
            <Button size="sm" variant="ghost" leftIcon={ListOrdered} onPress={insertOrderedList} />
          </View>
        </View>
        <FormTextInput
          initialValue={description}
          resetKey={`task-description-${task?.id ?? "new"}-${resetKey}`}
          onChangeText={setDescription}
          placeholder="Add details"
          style={styles.descriptionInput}
          multiline
          numberOfLines={8}
          textAlignVertical="top"
        />
      </View>
      {!isEdit ? (
        <View style={styles.field}>
          <Button variant="outline" leftIcon={Paperclip} onPress={handlePickFiles}>
            Attach
          </Button>
          {attachments.length > 0 ? (
            <View style={styles.pendingAttachmentList}>
              {attachments.map((attachment) => (
                <View key={attachment.key} style={styles.pendingAttachment}>
                  <Text style={styles.pendingAttachmentName} numberOfLines={1}>
                    {attachment.fileName}
                  </Text>
                  <Text style={styles.pendingAttachmentMeta}>
                    {formatBytes(attachment.bytes.byteLength)}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
      {error ? <Text style={styles.errorText}>{error}</Text> : null}
    </AdaptiveModalSheet>
  );
}

function TaskProjectTargetPicker({
  targets,
  targetByOptionId,
  value,
  selectedTarget,
  open,
  onOpenChange,
  anchorRef,
  onSelect,
}: {
  targets: readonly MasterBacklogProjectTarget[];
  targetByOptionId: ReadonlyMap<string, MasterBacklogProjectTarget>;
  value: string;
  selectedTarget: MasterBacklogProjectTarget | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchorRef: RefObject<View | null>;
  onSelect: (id: string) => void;
}) {
  const options = useMemo<ComboboxOption[]>(
    () =>
      targets.map((target) => ({
        id: target.optionId,
        label: target.projectName,
        description: `${target.serverName} - ${shortenPath(target.repoRoot)}`,
      })),
    [targets],
  );
  const displayValue = selectedTarget?.projectName ?? "Select project";
  const description = selectedTarget
    ? `${selectedTarget.serverName} - ${shortenPath(selectedTarget.repoRoot)}`
    : null;
  const isPlaceholder = !selectedTarget;
  const triggerStyle = useCallback(
    ({ hovered, pressed }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.selectTrigger,
      (Boolean(hovered) || pressed || open) && styles.selectTriggerActive,
    ],
    [open],
  );
  const optionLeadingSlot = useMemo(
    () => (
      <View style={styles.optionIconBox}>
        <Folder size={16} color={styles.chevron.color} />
      </View>
    ),
    [],
  );
  const handlePress = useCallback(() => {
    onOpenChange(!open);
  }, [onOpenChange, open]);
  const handleSelect = useCallback(
    (id: string) => {
      if (!targetByOptionId.has(id)) {
        return;
      }
      onSelect(id);
      onOpenChange(false);
    },
    [onOpenChange, onSelect, targetByOptionId],
  );
  const renderOption = useCallback(
    ({
      option,
      selected,
      active,
      onPress,
    }: {
      option: ComboboxOption;
      selected: boolean;
      active: boolean;
      onPress: () => void;
    }) => (
      <ComboboxItem
        label={option.label}
        description={option.description}
        selected={selected}
        active={active}
        onPress={onPress}
        leadingSlot={optionLeadingSlot}
      />
    ),
    [optionLeadingSlot],
  );

  return (
    <>
      <View ref={anchorRef} collapsable={false}>
        <Pressable
          onPress={handlePress}
          style={triggerStyle}
          accessibilityRole="button"
          accessibilityLabel={`Select project (${displayValue})`}
          testID="backlog-project-trigger"
        >
          <Text
            style={isPlaceholder ? styles.selectTriggerPlaceholder : styles.selectTriggerText}
            numberOfLines={1}
          >
            {displayValue}
          </Text>
          <ChevronDown size={16} color={styles.chevron.color} />
        </Pressable>
      </View>
      {description ? <Text style={styles.hint}>{description}</Text> : null}
      <Combobox
        options={options}
        value={value}
        onSelect={handleSelect}
        searchable
        searchPlaceholder="Search projects..."
        emptyText="No projects found"
        title="Select project"
        open={open}
        onOpenChange={onOpenChange}
        anchorRef={anchorRef}
        desktopPlacement="bottom-start"
        renderOption={renderOption}
      />
    </>
  );
}

function TaskAttachmentPreviewSheet({
  preview,
  onClose,
  onDownload,
}: {
  preview: AttachmentPreview | null;
  onClose: () => void;
  onDownload?: () => void;
}) {
  const header = useMemo<SheetHeader>(
    () => ({
      title: preview?.attachment.fileName ?? "Attachment",
      actions: onDownload ? (
        <Button size="sm" variant="ghost" leftIcon={Download} onPress={onDownload}>
          Download
        </Button>
      ) : undefined,
    }),
    [onDownload, preview?.attachment.fileName],
  );
  const imageSource = useMemo(() => ({ uri: preview?.uri ?? "" }), [preview?.uri]);

  if (!preview) {
    return null;
  }

  return (
    <AdaptiveModalSheet
      visible
      onClose={onClose}
      header={header}
      desktopMaxWidth={760}
      scrollable={false}
      desktopHeight="85%"
      testID="task-attachment-preview"
    >
      {preview.kind === "image" ? (
        <Image source={imageSource} resizeMode="contain" style={styles.previewMedia} />
      ) : (
        <TaskVideoPreview uri={preview.uri} style={styles.previewMedia} />
      )}
    </AdaptiveModalSheet>
  );
}

function isRenderableAttachment(attachment: TaskAttachment): boolean {
  return attachment.mimeType.startsWith("image/") || attachment.mimeType.startsWith("video/");
}

async function buildWorkspaceDraftAttachmentsFromTask(input: {
  task: TaskCard;
  requestAttachmentToken: (
    taskId: string,
    attachment: TaskAttachment,
  ) => Promise<{ path: string | null; error: string | null }>;
}): Promise<UserComposerAttachment[]> {
  const attachments: UserComposerAttachment[] = [];
  for (const attachment of input.task.attachments) {
    const reference = await input.requestAttachmentToken(input.task.id, attachment);
    if (!reference.path) {
      throw new Error(reference.error ?? `Failed to attach ${attachment.fileName}`);
    }
    attachments.push({
      kind: "file",
      attachment: {
        type: "uploaded_file",
        id: `task_${input.task.id}_${attachment.id}`,
        fileName: attachment.fileName,
        mimeType: attachment.mimeType,
        size: attachment.size,
        path: reference.path,
      },
    });
  }
  return attachments;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const styles = StyleSheet.create((theme) => ({
  screen: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  contentShell: {
    position: "relative",
    flex: 1,
    alignItems: "center",
  },
  content: {
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    flex: 1,
    minHeight: 0,
  },
  titleRow: {
    paddingHorizontal: CONTENT_PADDING,
    paddingTop: theme.spacing[6],
    paddingBottom: theme.spacing[3],
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
  },
  filterRow: {
    paddingHorizontal: CONTENT_PADDING,
    marginBottom: theme.spacing[3],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  projectFilterWrap: {
    alignSelf: "flex-start",
    maxWidth: "100%",
  },
  projectFilterTrigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    alignSelf: "flex-start",
    maxWidth: "100%",
    paddingVertical: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[3],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface1,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  projectFilterTriggerActive: {
    backgroundColor: theme.colors.surface2,
  },
  projectFilterTriggerText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    maxWidth: 220,
  },
  titleGroup: {
    minWidth: 0,
    flex: 1,
    gap: theme.spacing[1],
  },
  title: {
    fontSize: theme.fontSize.xl,
    fontWeight: theme.fontWeight.normal,
    color: theme.colors.foreground,
  },
  subtitle: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  searchField: {
    marginHorizontal: CONTENT_PADDING,
    marginBottom: theme.spacing[3],
    minHeight: 40,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[3],
    backgroundColor: theme.colors.surface0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  searchIcon: {
    color: theme.colors.foregroundMuted,
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    minHeight: 38,
    paddingVertical: theme.spacing[2],
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  scroll: {
    flex: 1,
  },
  scrollViewport: {
    width: "100%",
    flex: 1,
    minHeight: 0,
  },
  taskCard: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
    padding: theme.spacing[3],
    gap: theme.spacing[2],
    overflow: "hidden",
  },
  taskCardList: {
    width: "100%",
  },
  taskCardCompleted: {
    opacity: 0.72,
  },
  taskCardHovered: {
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface2,
  },
  taskCardHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
  },
  taskCardActions: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
    gap: theme.spacing[1],
  },
  taskTitle: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    lineHeight: 20,
  },
  taskTitleCompleted: {
    textDecorationLine: "line-through",
    color: theme.colors.foregroundMuted,
  },
  taskDescription: {
    flexShrink: 1,
    minHeight: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 18,
  },
  taskContext: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
  },
  attachmentGrid: {
    marginTop: "auto",
    height: 54,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[1],
  },
  attachmentTile: {
    flex: 1,
    minWidth: 72,
    maxWidth: 120,
    minHeight: 24,
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    paddingHorizontal: theme.spacing[2],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  attachmentTileText: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  attachmentOverflow: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  attachmentList: {
    marginTop: "auto",
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    minHeight: 26,
  },
  fileChip: {
    maxWidth: 160,
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  fileChipText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  fileChipMore: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  panelMessage: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing[2],
    padding: CONTENT_PADDING,
  },
  panelMessageTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  panelMessageText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
  notice: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    marginBottom: theme.spacing[3],
  },
  noticeText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  sheetSubtitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  field: {
    gap: theme.spacing[2],
  },
  labelRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
  },
  label: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  formatToolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  input: {
    minHeight: 40,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface0,
  },
  selectTrigger: {
    minHeight: 40,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface0,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  selectTriggerActive: {
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface1,
  },
  selectTriggerText: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  selectTriggerPlaceholder: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  optionIconBox: {
    width: 24,
    height: 24,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  chevron: {
    color: theme.colors.foregroundMuted,
  },
  descriptionInput: {
    minHeight: 180,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    backgroundColor: theme.colors.surface0,
  },
  pendingAttachmentList: {
    gap: theme.spacing[1],
  },
  pendingAttachment: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  pendingAttachmentName: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  pendingAttachmentMeta: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  errorText: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
  sheetFooter: {
    flex: 1,
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  sheetFooterLeft: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 1,
    gap: theme.spacing[2],
  },
  sheetFooterRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  previewMedia: {
    width: "100%",
    height: 420,
    borderRadius: theme.borderRadius.lg,
    overflow: "hidden",
    backgroundColor: theme.colors.surface0,
  },
}));
