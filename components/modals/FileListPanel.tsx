import type { ReactNode } from "react";
import { IconCornerLeftUp, IconFolder, IconFile } from "@/components/Icons";
import MiddleTruncatePath from "@/components/MiddleTruncatePath";

export interface FileListEntry {
  name: string;
  path: string;
  isDir: boolean;
}

interface Props {
  currentPath: string;
  parentPath: string | null;
  loading: boolean;
  entries: FileListEntry[];
  selectedPath?: string | null;
  onGoUp: () => void;
  onItemClick: (entry: FileListEntry) => void;
  onItemDoubleClick?: (entry: FileListEntry) => void;
  onItemIconClick?: (entry: FileListEntry) => void;
  renderIcon?: (entry: FileListEntry) => ReactNode;
  itemClassName?: (entry: FileListEntry) => string;
  panelClassName?: string;
  listClassName?: string;
  beforeList?: ReactNode;
  loadingMessage?: string;
  emptyMessage?: string;
}

export default function FileListPanel({
  currentPath,
  parentPath,
  loading,
  entries,
  selectedPath,
  onGoUp,
  onItemClick,
  onItemDoubleClick,
  onItemIconClick,
  renderIcon,
  itemClassName,
  panelClassName,
  listClassName,
  beforeList,
  loadingMessage = "Loading…",
  emptyMessage = "Empty directory",
}: Props) {
  return (
    <div className={panelClassName}>
      <div className="fs-current-path fs-current-path-truncated" title={currentPath}>
        <MiddleTruncatePath path={currentPath} />
      </div>
      {beforeList}
      <div className={`fs-list${listClassName ? ` ${listClassName}` : ""}`}>
        {parentPath !== null && (
          <div className="fs-item fs-parent" onClick={onGoUp}>
            <span className="fs-item-icon"><IconCornerLeftUp /></span>
            <span className="fs-item-name">.. (Go Up)</span>
          </div>
        )}
        {loading ? (
          <div className="fs-list-status">{loadingMessage}</div>
        ) : entries.length === 0 ? (
          <div className="fs-list-status fs-list-status-empty">{emptyMessage}</div>
        ) : (
          entries.map((entry) => {
            const isActive = selectedPath === entry.path;
            return (
              <div
                key={entry.path}
                className={`fs-item${isActive ? " active" : ""}${itemClassName ? ` ${itemClassName(entry)}` : ""}`}
                onClick={() => onItemClick(entry)}
                onDoubleClick={onItemDoubleClick ? () => onItemDoubleClick(entry) : undefined}
              >
                <span
                  className="fs-item-icon"
                  onClick={onItemIconClick ? (e) => {
                    e.stopPropagation();
                    onItemIconClick(entry);
                  } : undefined}
                  title={onItemIconClick ? "Open folder" : undefined}
                >
                  {renderIcon
                    ? renderIcon(entry)
                    : entry.isDir ? <IconFolder /> : <IconFile />}
                </span>
                <span className="fs-item-name" title={entry.name}>{entry.name}</span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
