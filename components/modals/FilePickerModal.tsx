import { useEffect, useState } from "react";
import { IconX, IconPlus } from "@/components/Icons";
import FileListPanel, { type FileListEntry } from "@/components/modals/FileListPanel";

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  currentPath: string;
  onChangePath: (p: string) => void;
  parentPath: string | null;
  entries: FileListEntry[];
  loading: boolean;
  onSelect: (path: string) => void;
  mode?: "file-or-directory" | "directory";
  onCreateDirectory?: (name: string) => Promise<void>;
}

function basename(path: string): string {
  return path.split("/").filter(Boolean).pop() || "";
}

export default function FilePickerModal({
  open,
  onClose,
  title,
  currentPath,
  onChangePath,
  parentPath,
  entries,
  loading,
  onSelect,
  mode = "file-or-directory",
  onCreateDirectory,
}: Props) {
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [isDirectoryFormOpen, setIsDirectoryFormOpen] = useState(false);
  const [isCreatingDirectory, setIsCreatingDirectory] = useState(false);
  const [directoryName, setDirectoryName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);

  useEffect(() => {
    setSelectedPath(null);
    setIsDirectoryFormOpen(false);
    setDirectoryName("");
    setCreateError(null);
  }, [currentPath, open]);

  if (!open) return null;

  const handleGoUp = () => {
    if (parentPath !== null) {
      setSelectedPath(null);
      onChangePath(parentPath);
    }
  };

  const openDirectory = (entry: FileListEntry) => {
    setSelectedPath(null);
    onChangePath(entry.path);
  };

  const handleItemClick = (entry: FileListEntry) => {
    if (mode === "directory") {
      if (selectedPath === entry.path) {
        openDirectory(entry);
      } else {
        setSelectedPath(entry.path);
      }
      return;
    }
    if (entry.isDir) {
      openDirectory(entry);
    } else {
      setSelectedPath(entry.path);
    }
  };

  const handleItemDoubleClick = (entry: FileListEntry) => {
    if (entry.isDir) {
      openDirectory(entry);
    } else if (mode !== "directory") {
      onSelect(entry.path);
    }
  };

  const handleConfirm = () => {
    onSelect(selectedPath || currentPath);
  };

  const handleCreateDirectory = async () => {
    if (!onCreateDirectory) return;
    const name = directoryName.trim();
    if (!name) return;

    setIsCreatingDirectory(true);
    setCreateError(null);
    try {
      await onCreateDirectory(name);
      setIsDirectoryFormOpen(false);
      setDirectoryName("");
    } catch (error) {
      setCreateError(error instanceof Error ? error.message : "Failed to create directory");
    } finally {
      setIsCreatingDirectory(false);
    }
  };

  const fallbackName = mode === "directory" ? currentPath : "Directory";
  const selectedName = selectedPath ? basename(selectedPath) : basename(currentPath) || fallbackName;

  const directoryForm = onCreateDirectory ? (
    <>
      {isDirectoryFormOpen ? (
        <div className="fs-create-directory">
          <input
            autoFocus
            className="fs-create-directory-input"
            value={directoryName}
            onChange={(e) => setDirectoryName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleCreateDirectory();
            }}
            placeholder="New directory name"
            aria-label="New directory name"
            disabled={isCreatingDirectory}
          />
          <button
            className="modal-btn-primary fs-create-directory-button"
            onClick={handleCreateDirectory}
            disabled={!directoryName.trim() || isCreatingDirectory}
          >
            {isCreatingDirectory ? "Creating…" : "Create"}
          </button>
        </div>
      ) : (
        <button
          className="modal-btn-primary fs-create-directory-button"
          onClick={() => setIsDirectoryFormOpen(true)}
        >
          <IconPlus /> New Directory
        </button>
      )}
      {createError && <div className="fs-create-directory-error">{createError}</div>}
    </>
  ) : null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal file-picker-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <span className="modal-title">{title}</span>
          <button className="modal-close-btn" onClick={onClose} aria-label="Close modal">
            <IconX />
          </button>
        </div>
        <div className="modal-body">
          <FileListPanel
            panelClassName="file-picker-panel"
            listClassName="file-picker-list"
            currentPath={currentPath}
            parentPath={parentPath}
            loading={loading}
            entries={entries}
            selectedPath={selectedPath}
            onGoUp={handleGoUp}
            onItemClick={handleItemClick}
            onItemDoubleClick={handleItemDoubleClick}
            onItemIconClick={mode === "directory" ? openDirectory : undefined}
            beforeList={directoryForm}
            loadingMessage={mode === "directory" ? "Loading directories…" : "Loading items…"}
            emptyMessage={mode === "directory" ? "No directories found." : "No items found."}
          />
        </div>
        <div className="modal-footer">
          <button className="modal-btn-secondary" onClick={onClose}>Cancel</button>
          <button className="modal-btn-primary" onClick={handleConfirm}>
            {selectedPath && mode !== "directory"
              ? `Select File: ${selectedName}`
              : `Select Directory: ${selectedName}`}
          </button>
        </div>
      </div>
    </div>
  );
}
