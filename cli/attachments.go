package main

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

const maxAttachmentSize = 50 * 1024 * 1024

type attachedFile struct {
	Name           string `json:"name"`
	ServerFilename string `json:"serverFilename,omitempty"`
	Size           int64  `json:"size"`
	MimeType       string `json:"mimeType,omitempty"`
}

func validateAttachments(paths []string) error {
	for _, path := range paths {
		info, err := os.Stat(path)
		if err != nil {
			return fmt.Errorf("--attach %s: %w", path, err)
		}
		if !info.Mode().IsRegular() {
			return fmt.Errorf("--attach %s: not a regular file", path)
		}
		if info.Size() > maxAttachmentSize {
			return fmt.Errorf("--attach %s: file too large (max %d MB)", path, maxAttachmentSize/1024/1024)
		}
	}
	return nil
}

func newSessionID() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:]), nil
}

func (c *client) uploadFile(path, runnerID, sessionID string) (attachedFile, string, string, error) {
	contents, err := os.ReadFile(path)
	if err != nil {
		return attachedFile{}, "", "", err
	}
	name := filepath.Base(path)
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", name)
	if err != nil {
		return attachedFile{}, "", "", err
	}
	if _, err := part.Write(contents); err != nil {
		return attachedFile{}, "", "", err
	}
	_ = writer.WriteField("runner", runnerID)
	_ = writer.WriteField("sessionId", sessionID)
	if err := writer.Close(); err != nil {
		return attachedFile{}, "", "", err
	}

	request, err := http.NewRequest(http.MethodPost, strings.TrimRight(c.server, "/")+"/api/upload", &body)
	if err != nil {
		return attachedFile{}, "", "", err
	}
	request.Header.Set("x-arondo-token", c.token)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	response, err := c.http.Do(request)
	if err != nil {
		return attachedFile{}, "", "", err
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(response.Body)
	if err != nil {
		return attachedFile{}, "", "", err
	}
	if response.StatusCode != http.StatusOK {
		apiBody := map[string]any{"error": string(raw)}
		_ = json.Unmarshal(raw, &apiBody)
		return attachedFile{}, "", "", fmt.Errorf("upload %s failed (%d): %v", name, response.StatusCode, apiBody["error"])
	}
	var result struct {
		Path           string `json:"path"`
		ServerFilename string `json:"serverFilename"`
		RunnerID       string `json:"runnerId"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return attachedFile{}, "", "", err
	}
	if result.Path == "" {
		return attachedFile{}, "", "", errors.New("upload response did not include a runner path")
	}
	if result.RunnerID != "" {
		runnerID = result.RunnerID
	}
	if runnerID == "" {
		return attachedFile{}, "", "", errors.New("upload response did not identify the selected runner")
	}
	return attachedFile{
		Name:           name,
		ServerFilename: result.ServerFilename,
		Size:           int64(len(contents)),
		MimeType:       mime.TypeByExtension(filepath.Ext(name)),
	}, result.Path, runnerID, nil
}

// Mirrors the web UI: the displayed message lists file names while the agent
// prompt carries the runner-local paths.
func (c *client) attachFiles(args *arguments, runnerID, sessionID string) (string, error) {
	var notes, pathNotes []string
	for _, path := range args.attachments {
		fmt.Fprintf(os.Stderr, "Uploading %s...\n", path)
		file, runnerPath, resolvedRunnerID, err := c.uploadFile(path, runnerID, sessionID)
		if err != nil {
			return "", err
		}
		runnerID = resolvedRunnerID
		args.files = append(args.files, file)
		notes = append(notes, "📎 Uploaded a file: "+file.Name)
		pathNotes = append(pathNotes, "Uploaded file path: "+runnerPath)
	}
	args.displayMessage = args.prompt + "\n" + strings.Join(notes, "\n")
	args.agentPrompt = args.prompt + "\n\n" + strings.Join(pathNotes, "\n")
	return runnerID, nil
}

func applyMessageFiles(payload map[string]any, args arguments) {
	if len(args.files) == 0 {
		return
	}
	payload["message"] = args.displayMessage
	payload["prompt"] = args.agentPrompt
	payload["files"] = args.files
}
