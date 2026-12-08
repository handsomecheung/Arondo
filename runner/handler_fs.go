package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const defaultChunkSize int64 = 64 * 1024   // 64KB per chunk
const maxFileUploadSize = 50 * 1024 * 1024 // 50MB
const maxReadLines = 300
const maxReadTextBytes = 32 * 1024
const defaultSearchMaxResults = 50
const maxSearchResultsLimit = 100
const maxSearchFileBytes = 1024 * 1024
const maxSearchLineChars = 240

type fsReadRequest struct {
	Path      string `json:"path"`
	Offset    int64  `json:"offset,omitempty"`
	Length    int64  `json:"length,omitempty"`
	Encoding  string `json:"encoding,omitempty"`
	StartLine int    `json:"startLine,omitempty"`
	EndLine   int    `json:"endLine,omitempty"`
}

type fsReadResponse struct {
	OK         bool   `json:"ok"`
	Path       string `json:"path"`
	Content    string `json:"content"`
	Size       int64  `json:"size"`
	TotalSize  int64  `json:"totalSize"`
	Offset     int64  `json:"offset"`
	HasMore    bool   `json:"hasMore"`
	Encoding   string `json:"encoding,omitempty"`
	StartLine  int    `json:"startLine,omitempty"`
	EndLine    int    `json:"endLine,omitempty"`
	TotalLines int    `json:"totalLines,omitempty"`
}

func (h *Handler) handleFsRead(msg *Message) {
	req, err := parsePayload[fsReadRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}

	absPath, err := filepath.Abs(req.Path)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid path: "+err.Error())
		return
	}

	info, err := os.Stat(absPath)
	if err != nil {
		h.sendError(msg.ID, "NOT_FOUND", "file not found: "+err.Error())
		return
	}
	if info.IsDir() {
		h.sendError(msg.ID, "BAD_REQUEST", "path is a directory")
		return
	}

	if req.StartLine > 0 || req.EndLine > 0 {
		h.handleFsReadLines(msg.ID, absPath, info.Size(), req)
		return
	}

	length := req.Length
	if length <= 0 {
		length = defaultChunkSize
	}

	file, err := os.Open(absPath)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "failed to open file: "+err.Error())
		return
	}
	defer file.Close()

	if req.Offset > 0 {
		if _, err := file.Seek(req.Offset, io.SeekStart); err != nil {
			h.sendError(msg.ID, "INTERNAL", "failed to seek: "+err.Error())
			return
		}
	}

	buf := make([]byte, length)
	n, err := io.ReadFull(file, buf)
	if err != nil && err != io.ErrUnexpectedEOF && err != io.EOF {
		h.sendError(msg.ID, "INTERNAL", "failed to read file: "+err.Error())
		return
	}
	buf = buf[:n]

	var content string
	encoding := req.Encoding
	if encoding == "base64" {
		content = base64.StdEncoding.EncodeToString(buf)
	} else {
		content = string(buf)
		encoding = "utf-8"
	}

	h.sendResponse(msg.ID, fsReadResponse{
		OK:        true,
		Path:      absPath,
		Content:   content,
		Size:      int64(n),
		TotalSize: info.Size(),
		Offset:    req.Offset,
		HasMore:   req.Offset+int64(n) < info.Size(),
		Encoding:  encoding,
	})
}

type fsExistsRequest struct {
	Paths []string `json:"paths"`
}

type FileInfo struct {
	Exists bool   `json:"exists"`
	IsDir  bool   `json:"isDir,omitempty"`
	Diff   string `json:"diff,omitempty"`
}

type fsInfosResponse struct {
	OK      bool                `json:"ok"`
	Results map[string]FileInfo `json:"results"`
}

func (h *Handler) handleFsInfos(msg *Message) {
	req, err := parsePayload[fsExistsRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}

	results := make(map[string]FileInfo, len(req.Paths))
	for _, p := range req.Paths {
		absPath, err := filepath.Abs(p)
		if err != nil {
			results[p] = FileInfo{Exists: false}
			continue
		}
		info, statErr := os.Stat(absPath)
		if statErr != nil {
			results[p] = FileInfo{Exists: false}
			continue
		}
		if info.IsDir() {
			results[p] = FileInfo{Exists: true, IsDir: true}
			continue
		}

		diffText := ""
		dir := filepath.Dir(absPath)

		cmd := execCommand("git", "diff", "HEAD", "--", absPath)
		cmd.Dir = dir
		var stdout, stderr bytes.Buffer
		cmd.Stdout = &stdout
		cmd.Stderr = &stderr
		err = cmd.Run()

		if err == nil {
			diffText = stdout.String()
		} else {
			cmd2 := execCommand("git", "diff", "--", absPath)
			cmd2.Dir = dir
			var stdout2, stderr2 bytes.Buffer
			cmd2.Stdout = &stdout2
			cmd2.Stderr = &stderr2
			err2 := cmd2.Run()
			if err2 == nil {
				diffText = stdout2.String()
			}
		}

		statusCmd := execCommand("git", "status", "--porcelain", "--", absPath)
		statusCmd.Dir = dir
		if statusOut, statusErr := statusCmd.Output(); statusErr == nil {
			statusStr := strings.TrimSpace(string(statusOut))
			if strings.HasPrefix(statusStr, "??") {
				repoRootCmd := execCommand("git", "rev-parse", "--show-toplevel")
				repoRootCmd.Dir = dir
				if repoRootOut, repoRootErr := repoRootCmd.Output(); repoRootErr == nil {
					repoRoot := strings.TrimSpace(string(repoRootOut))
					relPath, relErr := filepath.Rel(repoRoot, absPath)
					if relErr == nil {
						diffText = buildNewFileDiff(repoRoot, relPath)
					}
				}
			}
		}

		results[p] = FileInfo{
			Exists: true,
			Diff:   diffText,
		}
	}

	h.sendResponse(msg.ID, fsInfosResponse{OK: true, Results: results})
}

type fsListRequest struct {
	Path       string `json:"path"`
	ShowHidden bool   `json:"showHidden"`
}

type dirEntry struct {
	Name string `json:"name"`
	Path string `json:"path"`
}

type fsEntry struct {
	Name  string `json:"name"`
	Path  string `json:"path"`
	IsDir bool   `json:"isDir"`
}

type fsListResponse struct {
	OK          bool       `json:"ok"`
	CurrentPath string     `json:"currentPath"`
	ParentPath  *string    `json:"parentPath"`
	Directories []dirEntry `json:"directories"`
	Entries     []fsEntry  `json:"entries"`
}

func (h *Handler) handleFsList(msg *Message) {
	req, err := parsePayload[fsListRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}

	requestedPath := req.Path
	if requestedPath == "" {
		requestedPath = "/"
	}
	currentPath, err := filepath.Abs(requestedPath)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid path: "+err.Error())
		return
	}

	entries, err := os.ReadDir(currentPath)
	if err != nil {
		h.sendError(msg.ID, "NOT_FOUND", "failed to read directory: "+err.Error())
		return
	}

	var dirs []dirEntry
	var entriesList []fsEntry
	for _, entry := range entries {
		if !req.ShowHidden && strings.HasPrefix(entry.Name(), ".") {
			continue
		}
		isDir := entry.IsDir()
		if !isDir {
			info, err := entry.Info()
			if err == nil {
				if info.Mode()&os.ModeSymlink != 0 {
					target, err := os.Stat(filepath.Join(currentPath, entry.Name()))
					if err == nil && target.IsDir() {
						isDir = true
					}
				}
			}
		}

		if isDir {
			dirs = append(dirs, dirEntry{
				Name: entry.Name(),
				Path: filepath.Join(currentPath, entry.Name()),
			})
		}
		entriesList = append(entriesList, fsEntry{
			Name:  entry.Name(),
			Path:  filepath.Join(currentPath, entry.Name()),
			IsDir: isDir,
		})
	}

	sort.Slice(dirs, func(i, j int) bool {
		return strings.ToLower(dirs[i].Name) < strings.ToLower(dirs[j].Name)
	})

	sort.Slice(entriesList, func(i, j int) bool {
		if entriesList[i].IsDir != entriesList[j].IsDir {
			return entriesList[i].IsDir
		}
		return strings.ToLower(entriesList[i].Name) < strings.ToLower(entriesList[j].Name)
	})

	resp := fsListResponse{
		OK:          true,
		CurrentPath: currentPath,
		Directories: dirs,
		Entries:     entriesList,
	}
	if currentPath != "/" {
		parent := filepath.Dir(currentPath)
		resp.ParentPath = &parent
	}

	h.sendResponse(msg.ID, resp)
}

type fsMkdirRequest struct {
	ParentPath string `json:"parentPath"`
	Name       string `json:"name"`
}

type fsMkdirResponse struct {
	OK   bool   `json:"ok"`
	Path string `json:"path"`
}

func (h *Handler) handleFsMkdir(msg *Message) {
	req, err := parsePayload[fsMkdirRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "BAD_REQUEST", "invalid payload: "+err.Error())
		return
	}

	name := strings.TrimSpace(req.Name)
	if name == "" || name == "." || name == ".." || filepath.Base(name) != name {
		h.sendError(msg.ID, "BAD_REQUEST", "directory name must be a single non-empty path component")
		return
	}

	parentPath, err := filepath.Abs(req.ParentPath)
	if err != nil {
		h.sendError(msg.ID, "BAD_REQUEST", "invalid parent path: "+err.Error())
		return
	}

	path := filepath.Join(parentPath, name)
	if err := os.Mkdir(path, 0o755); err != nil {
		h.sendError(msg.ID, "INTERNAL", "failed to create directory: "+err.Error())
		return
	}

	h.sendResponse(msg.ID, fsMkdirResponse{OK: true, Path: path})
}

type fsMkdtempRequest struct {
	Purpose string `json:"purpose,omitempty"`
}

type fsMkdtempResponse struct {
	OK   bool   `json:"ok"`
	Path string `json:"path"`
}

func (h *Handler) handleFsMkdtemp(msg *Message) {
	req, _ := parsePayload[fsMkdtempRequest](msg)
	switch req.Purpose {
	case "automation-session":
		dir, err := createAutomationWorkspace()
		if err != nil {
			h.sendError(msg.ID, "INTERNAL", "failed to create automation workspace: "+err.Error())
			return
		}
		h.sendResponse(msg.ID, fsMkdtempResponse{OK: true, Path: dir})
	case "no-project-session":
		dir, err := os.MkdirTemp("", "arondo-session-")
		if err != nil {
			h.sendError(msg.ID, "INTERNAL", "failed to create session directory: "+err.Error())
			return
		}
		h.sendResponse(msg.ID, fsMkdtempResponse{OK: true, Path: dir})
	default:
		h.sendError(msg.ID, "BAD_REQUEST", "unsupported fs.mkdtemp purpose")
	}
}

type fsUploadRequest struct {
	Filename string `json:"filename"`
	Content  string `json:"content"` // base64-encoded
}

type fsUploadResponse struct {
	OK   bool   `json:"ok"`
	Path string `json:"path"`
	Dir  string `json:"dir"`
}

func (h *Handler) handleFsUpload(msg *Message) {
	req, err := parsePayload[fsUploadRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "invalid payload: "+err.Error())
		return
	}

	if req.Filename == "" {
		h.sendError(msg.ID, "BAD_REQUEST", "filename is required")
		return
	}

	data, err := base64.StdEncoding.DecodeString(req.Content)
	if err != nil {
		h.sendError(msg.ID, "BAD_REQUEST", "invalid base64 content: "+err.Error())
		return
	}
	if len(data) > maxFileUploadSize {
		h.sendError(msg.ID, "TOO_LARGE", fmt.Sprintf("file too large: %d bytes (max %d)", len(data), maxFileUploadSize))
		return
	}

	dir, err := os.MkdirTemp("", "arondo-upload-*")
	if err != nil {
		h.sendError(msg.ID, "INTERNAL", "failed to create temp dir: "+err.Error())
		return
	}

	destPath := filepath.Join(dir, filepath.Base(req.Filename))
	if err := os.WriteFile(destPath, data, 0o644); err != nil {
		h.sendError(msg.ID, "INTERNAL", "failed to write file: "+err.Error())
		return
	}

	h.sendResponse(msg.ID, fsUploadResponse{
		OK:   true,
		Path: destPath,
		Dir:  dir,
	})
}

func (h *Handler) handleFsReadLines(reqID, absPath string, totalSize int64, req fsReadRequest) {
	if req.Encoding == "base64" {
		h.sendError(reqID, "BAD_REQUEST", "startLine/endLine cannot be combined with base64 encoding")
		return
	}

	startLine := req.StartLine
	if startLine <= 0 {
		startLine = 1
	}
	endLine := req.EndLine
	if endLine <= 0 {
		endLine = startLine + 199
	}
	if endLine < startLine {
		endLine = startLine
	}
	if endLine-startLine+1 > maxReadLines {
		endLine = startLine + maxReadLines - 1
	}

	file, err := os.Open(absPath)
	if err != nil {
		h.sendError(reqID, "INTERNAL", "failed to open file: "+err.Error())
		return
	}
	defer file.Close()

	// Probe initial bytes for NUL to reject binary files before line scanning.
	probe := make([]byte, 8192)
	pn, probeErr := file.Read(probe)
	if probeErr != nil && probeErr != io.EOF {
		h.sendError(reqID, "INTERNAL", "failed to read file: "+probeErr.Error())
		return
	}
	if bytes.IndexByte(probe[:pn], 0) >= 0 {
		h.sendError(reqID, "BAD_REQUEST", "cannot read binary file as text lines")
		return
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		h.sendError(reqID, "INTERNAL", "failed to seek file: "+err.Error())
		return
	}

	reader := bufio.NewReaderSize(file, 64*1024)
	var outLines []string
	var collectedBytes int
	actualEnd := startLine - 1
	lineNum := 0
	cappedByBytes := false

	for {
		line, readErr := reader.ReadString('\n')
		if len(line) > 0 {
			lineNum++
			trimmedLine := strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
			if lineNum >= startLine && lineNum <= endLine && !cappedByBytes {
				if collectedBytes > 0 && collectedBytes+len(trimmedLine)+1 > maxReadTextBytes {
					cappedByBytes = true
				} else {
					if len(trimmedLine) > maxReadTextBytes {
						trimmedLine = trimmedLine[:maxReadTextBytes] + "... (line truncated)"
						cappedByBytes = true
					}
					outLines = append(outLines, trimmedLine)
					collectedBytes += len(trimmedLine) + 1
					actualEnd = lineNum
				}
			}
		}
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			h.sendError(reqID, "INTERNAL", "failed to read file: "+readErr.Error())
			return
		}
	}

	content := strings.Join(outLines, "\n")
	if actualEnd < startLine {
		actualEnd = 0
	}

	h.sendResponse(reqID, fsReadResponse{
		OK:         true,
		Path:       absPath,
		Content:    content,
		Size:       int64(len(content)),
		TotalSize:  totalSize,
		Offset:     0,
		HasMore:    actualEnd > 0 && actualEnd < lineNum || (actualEnd == 0 && startLine <= lineNum),
		Encoding:   "utf-8",
		StartLine:  startLine,
		EndLine:    actualEnd,
		TotalLines: lineNum,
	})
}

type fsSearchRequest struct {
	Path          string `json:"path"`
	Query         string `json:"query"`
	MaxResults    int    `json:"maxResults,omitempty"`
	CaseSensitive bool   `json:"caseSensitive,omitempty"`
	FilePattern   string `json:"filePattern,omitempty"`
}

type fsSearchMatch struct {
	Path string `json:"path"`
	Line int    `json:"line"`
	Text string `json:"text"`
}

type fsSearchResponse struct {
	OK        bool            `json:"ok"`
	RootPath  string          `json:"rootPath"`
	Matches   []fsSearchMatch `json:"matches"`
	Truncated bool            `json:"truncated"`
}

var searchIgnoredDirs = map[string]bool{
	".git":         true,
	"node_modules": true,
	".next":        true,
	".next-test":   true,
	"dist":         true,
	"build":        true,
	"out":          true,
	"coverage":     true,
	"__pycache__":  true,
	".venv":        true,
	"venv":         true,
	"vendor":       true,
	"target":       true,
}

func matchesSearchFilePattern(relPath, baseName, pattern string) bool {
	if pattern == "" {
		return true
	}
	if matched, err := filepath.Match(pattern, baseName); err == nil && matched {
		return true
	}
	return strings.Contains(filepath.ToSlash(relPath), filepath.ToSlash(pattern))
}

func (h *Handler) handleFsSearch(msg *Message) {
	req, err := parsePayload[fsSearchRequest](msg)
	if err != nil {
		h.sendError(msg.ID, "BAD_REQUEST", "invalid payload: "+err.Error())
		return
	}
	if req.Query == "" {
		h.sendError(msg.ID, "BAD_REQUEST", "query is required")
		return
	}

	absPath, err := filepath.Abs(req.Path)
	if err != nil {
		h.sendError(msg.ID, "BAD_REQUEST", "invalid path: "+err.Error())
		return
	}

	if _, err := os.Stat(absPath); err != nil {
		h.sendError(msg.ID, "NOT_FOUND", "path not found: "+err.Error())
		return
	}

	maxResults := req.MaxResults
	if maxResults <= 0 {
		maxResults = defaultSearchMaxResults
	}
	if maxResults > maxSearchResultsLimit {
		maxResults = maxSearchResultsLimit
	}

	needle := req.Query
	if !req.CaseSensitive {
		needle = strings.ToLower(needle)
	}

	matches := []fsSearchMatch{}
	truncated := false

	walkErr := filepath.WalkDir(absPath, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if d.IsDir() {
			if p != absPath && searchIgnoredDirs[d.Name()] {
				return filepath.SkipDir
			}
			return nil
		}
		if d.Type()&os.ModeSymlink != 0 {
			return nil
		}

		info, infoErr := d.Info()
		if infoErr != nil || info.Size() > maxSearchFileBytes {
			return nil
		}

		relPath, relErr := filepath.Rel(absPath, p)
		if relErr != nil || relPath == "." {
			relPath = filepath.Base(p)
		}
		if !matchesSearchFilePattern(relPath, d.Name(), req.FilePattern) {
			return nil
		}

		data, readErr := os.ReadFile(p)
		if readErr != nil || bytes.IndexByte(data, 0) >= 0 {
			return nil
		}

		lines := strings.Split(string(data), "\n")
		for idx, rawLine := range lines {
			line := strings.TrimSuffix(rawLine, "\r")
			haystack := line
			if !req.CaseSensitive {
				haystack = strings.ToLower(haystack)
			}
			if !strings.Contains(haystack, needle) {
				continue
			}
			if len(matches) >= maxResults {
				truncated = true
				return filepath.SkipAll
			}
			display := strings.TrimSpace(line)
			if len(display) > maxSearchLineChars {
				display = display[:maxSearchLineChars] + "..."
			}
			matches = append(matches, fsSearchMatch{
				Path: filepath.ToSlash(relPath),
				Line: idx + 1,
				Text: display,
			})
		}
		return nil
	})
	if walkErr != nil {
		h.sendError(msg.ID, "INTERNAL", "search failed: "+walkErr.Error())
		return
	}

	h.sendResponse(msg.ID, fsSearchResponse{
		OK:        true,
		RootPath:  absPath,
		Matches:   matches,
		Truncated: truncated,
	})
}
