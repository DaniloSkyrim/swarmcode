import {
  AuthOrchestrationOperateScope,
  type ContextMenuItem,
  type ContextMenuSource,
  type EnvironmentId,
  type LocalApi,
} from "@t3tools/contracts";
import { useGT } from "gt-react";

import { readEnvironmentScopeDenied } from "~/state/session";

import { type ThreadActionMenuId, threadActionRequiresOperate } from "../threadActionMenu.logic";

/** A read-only connection's thread menu says why its actions are off instead of only greying them out. */
export function useReadOnlyThreadMenu() {
  const gt = useGT();
  return (contextMenu: LocalApi["contextMenu"], environmentId: EnvironmentId) =>
    <T extends string>(
      items: readonly ContextMenuItem<T>[],
      position?: { readonly x: number; readonly y: number },
      source?: ContextMenuSource,
    ): Promise<T | null> => {
      if (!readEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope)) {
        return contextMenu.show(items, position, source);
      }
      const reason = gt("Read-only");
      return contextMenu.show(
        items.map((item) =>
          item.disabled === true && threadActionRequiresOperate(item.id as ThreadActionMenuId)
            ? { ...item, detail: reason }
            : item,
        ),
        position,
        source,
      );
    };
}
