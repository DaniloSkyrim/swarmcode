import { useAtomValue } from "@effect/atom-react";
import { lazy, Suspense, useEffect, useSyncExternalStore } from "react";

import { hasCloudPublicConfig } from "../cloud/publicConfig";
import {
  readRelayClientInstallDialogState,
  subscribeRelayClientInstallDialog,
} from "../cloud/relayClientInstallDialog";
import { readConfirmDialogState, subscribeConfirmDialogHost } from "../confirmDialog";
import { isElectron } from "../env";
import { threadHandoffDialogThreadAtom } from "../state/threadHandoff";
import { threadWorkspaceDialogAtom } from "../state/threadWorkspace";
import {
  readWorktreeLayoutApprovalState,
  subscribeWorktreeLayoutApprovalHost,
} from "../worktreeLayoutApproval";
import { guestShareDialogThreadAtom } from "./chat/guestShareDialogState";
import { finishCustomSnooze, useCustomSnoozeRequest } from "./customSnoozeDialogStore";
import { mcpAppDialogRequestAtom } from "./mcp/useInAnotherAppDialogStore";
import { moveThreadDialogThreadAtom } from "./r3/threadMoveState";
import { useThemeEditorStore } from "./settings/themeEditorStore";

const LazyCustomSnoozeDialog = lazy(() =>
  import("./CustomSnoozeDialog").then((module) => ({ default: module.CustomSnoozeDialog })),
);
const LazyUseInAnotherAppDialog = lazy(() =>
  import("./mcp/UseInAnotherAppDialog").then((module) => ({
    default: module.UseInAnotherAppDialog,
  })),
);
const LazyThemeEditorHost = lazy(() =>
  import("./settings/ThemeEditorHost").then((module) => ({ default: module.ThemeEditorHost })),
);
const LazyConnectOnboardingDialog = lazy(() =>
  import("./cloud/ConnectOnboardingDialog").then((module) => ({
    default: module.ConnectOnboardingDialog,
  })),
);
const LazyRelayClientInstallDialog = lazy(() =>
  import("./cloud/RelayClientInstallDialog").then((module) => ({
    default: module.RelayClientInstallDialog,
  })),
);
const LazySshPasswordPromptDialog = lazy(() =>
  import("./desktop/SshPasswordPromptDialog").then((module) => ({
    default: module.SshPasswordPromptDialog,
  })),
);
const LazyConfirmDialogHost = lazy(() =>
  import("./ConfirmDialogHost").then((module) => ({ default: module.ConfirmDialogHost })),
);
const LazyWorktreeLayoutApprovalDialogHost = lazy(() =>
  import("./WorktreeLayoutApprovalDialogHost").then((module) => ({
    default: module.WorktreeLayoutApprovalDialogHost,
  })),
);
const LazyThreadHandoffDialogHost = lazy(() =>
  import("./chat/ThreadHandoffDialog").then((module) => ({
    default: module.ThreadHandoffDialogHost,
  })),
);
const LazyGuestShareDialogHost = lazy(() =>
  import("./chat/GuestShareControls").then((module) => ({
    default: module.GuestShareDialogHost,
  })),
);
const LazyMoveThreadDialogHost = lazy(() =>
  import("./r3/MoveThreadDialog").then((module) => ({
    default: module.MoveThreadDialogHost,
  })),
);
const LazyThreadWorkspaceDialogHost = lazy(() =>
  import("./chat/ThreadWorkspaceDialog").then((module) => ({
    default: module.ThreadWorkspaceDialogHost,
  })),
);
const LazyThreadGroupDialogHost = lazy(() =>
  import("./ThreadGroupDialog").then((module) => ({ default: module.ThreadGroupDialogHost })),
);
const LazyAddProjectToMachineDialogHost = lazy(() =>
  import("./AddProjectToMachineDialog").then((module) => ({
    default: module.AddProjectToMachineDialogHost,
  })),
);

export function CustomSnoozeDialogHost() {
  const request = useCustomSnoozeRequest((state) => state.request);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves any pending snooze request promise with null when the dialog host unmounts
  useEffect(() => () => finishCustomSnooze(null), []);
  if (!request) return null;
  return (
    <Suspense fallback={null}>
      <LazyCustomSnoozeDialog />
    </Suspense>
  );
}

/** Hosted once at the root, so Cmd-K and Settings can open it from anywhere. */
export function UseInAnotherAppDialogHost() {
  const request = useAtomValue(mcpAppDialogRequestAtom);
  if (request === null) return null;
  return (
    <Suspense fallback={null}>
      <LazyUseInAnotherAppDialog requested={request.environmentId} />
    </Suspense>
  );
}

export function ThemeEditorHost() {
  const open = useThemeEditorStore((store) => store.session !== null);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <LazyThemeEditorHost />
    </Suspense>
  );
}

export function ConnectOnboardingDialog() {
  if (!hasCloudPublicConfig()) return null;
  return (
    <Suspense fallback={null}>
      <LazyConnectOnboardingDialog />
    </Suspense>
  );
}

export function RelayClientInstallDialog() {
  const state = useSyncExternalStore(
    subscribeRelayClientInstallDialog,
    readRelayClientInstallDialogState,
    readRelayClientInstallDialogState,
  );
  if (state.status === "idle") return null;
  return (
    <Suspense fallback={null}>
      <LazyRelayClientInstallDialog />
    </Suspense>
  );
}

export function SshPasswordPromptDialog() {
  if (!isElectron) return null;
  return (
    <Suspense fallback={null}>
      <LazySshPasswordPromptDialog />
    </Suspense>
  );
}

export function ConfirmDialogHost() {
  const state = useSyncExternalStore(
    subscribeConfirmDialogHost,
    readConfirmDialogState,
    readConfirmDialogState,
  );
  if (state.status === "idle") return null;
  return (
    <Suspense fallback={null}>
      <LazyConfirmDialogHost />
    </Suspense>
  );
}

export function WorktreeLayoutApprovalDialogHost() {
  const { request, open } = useSyncExternalStore(
    subscribeWorktreeLayoutApprovalHost,
    readWorktreeLayoutApprovalState,
    readWorktreeLayoutApprovalState,
  );
  if (!open && request === null) return null;
  return (
    <Suspense fallback={null}>
      <LazyWorktreeLayoutApprovalDialogHost />
    </Suspense>
  );
}

export function ThreadHandoffDialogHost() {
  const threadRef = useAtomValue(threadHandoffDialogThreadAtom);
  if (threadRef === null) return null;
  return (
    <Suspense fallback={null}>
      <LazyThreadHandoffDialogHost />
    </Suspense>
  );
}

export function GuestShareDialogHost() {
  const threadRef = useAtomValue(guestShareDialogThreadAtom);
  if (threadRef === null) return null;
  return (
    <Suspense fallback={null}>
      <LazyGuestShareDialogHost />
    </Suspense>
  );
}

export function MoveThreadDialogHost() {
  const threadRef = useAtomValue(moveThreadDialogThreadAtom);
  if (threadRef === null) return null;
  return (
    <Suspense fallback={null}>
      <LazyMoveThreadDialogHost />
    </Suspense>
  );
}

export function ThreadWorkspaceDialogHost() {
  const request = useAtomValue(threadWorkspaceDialogAtom);
  if (request === null) return null;
  return (
    <Suspense fallback={null}>
      <LazyThreadWorkspaceDialogHost />
    </Suspense>
  );
}

export function ThreadGroupDialogHost() {
  return (
    <Suspense fallback={null}>
      <LazyThreadGroupDialogHost />
    </Suspense>
  );
}

export function AddProjectToMachineDialogHost() {
  return (
    <Suspense fallback={null}>
      <LazyAddProjectToMachineDialogHost />
    </Suspense>
  );
}
