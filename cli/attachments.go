package main

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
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

type uploadedAttachment struct {
	file       attachedFile
	runnerPath string
	runnerID   string
	digest     string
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

func (c *client) uploadFile(path, runnerID, sessionID string) (uploadedAttachment, error) {
	contents, err := os.ReadFile(path)
	if err != nil {
		return uploadedAttachment{}, err
	}
	name := filepath.Base(path)
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", name)
	if err != nil {
		return uploadedAttachment{}, err
	}
	if _, err := part.Write(contents); err != nil {
		return uploadedAttachment{}, err
	}
	_ = writer.WriteField("runner", runnerID)
	_ = writer.WriteField("sessionId", sessionID)
	if err := writer.Close(); err != nil {
		return uploadedAttachment{}, err
	}

	request, err := http.NewRequest(http.MethodPost, strings.TrimRight(c.server, "/")+"/api/upload", &body)
	if err != nil {
		return uploadedAttachment{}, err
	}
	request.Header.Set("x-arondo-token", c.token)
	request.Header.Set("Content-Type", writer.FormDataContentType())
	response, err := c.http.Do(request)
	if err != nil {
		return uploadedAttachment{}, err
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(response.Body)
	if err != nil {
		return uploadedAttachment{}, err
	}
	if response.StatusCode != http.StatusOK {
		apiBody := map[string]any{"error": string(raw)}
		_ = json.Unmarshal(raw, &apiBody)
		return uploadedAttachment{}, fmt.Errorf("upload %s failed (%d): %v", name, response.StatusCode, apiBody["error"])
	}
	var result struct {
		Path           string `json:"path"`
		ServerFilename string `json:"serverFilename"`
		RunnerID       string `json:"runnerId"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return uploadedAttachment{}, err
	}
	if result.Path == "" {
		return uploadedAttachment{}, errors.New("upload response did not include a runner path")
	}
	if result.RunnerID != "" {
		runnerID = result.RunnerID
	}
	if runnerID == "" {
		return uploadedAttachment{}, errors.New("upload response did not identify the selected runner")
	}
	digest := sha256.Sum256(contents)
	return uploadedAttachment{
		file: attachedFile{
			Name:           name,
			ServerFilename: result.ServerFilename,
			Size:           int64(len(contents)),
			MimeType:       mime.TypeByExtension(filepath.Ext(name)),
		},
		runnerPath: result.Path,
		runnerID:   runnerID,
		digest:     hex.EncodeToString(digest[:]),
	}, nil
}

// attachmentCacheKey fingerprints the prompt plus each attachment's name and
// content. Runner-side upload paths differ on every run, so they must stay out
// of the key; otherwise an identical prompt and file would never hit the cache.
func attachmentCacheKey(prompt string, attachments []string) string {
	hash := sha256.New()
	writeField := func(value string) {
		// Length-prefix each field so names containing separators cannot make
		// two different inputs produce the same input stream.
		_, _ = fmt.Fprintf(hash, "%d:", len(value))
		_, _ = io.WriteString(hash, value)
	}
	writeField("arondo-once-cache-v1")
	writeField(strings.TrimSpace(prompt))
	for _, attachment := range attachments {
		writeField(attachment)
	}
	return hex.EncodeToString(hash.Sum(nil))
}

// Mirrors the web UI: the displayed message lists file names while the agent
// prompt carries the runner-local paths.
func (c *client) attachFiles(args *arguments, runnerID, sessionID string) (string, error) {
	var notes, pathNotes, attachments []string
	for _, path := range args.attachments {
		fmt.Fprintf(os.Stderr, "Uploading %s...\n", path)
		uploaded, err := c.uploadFile(path, runnerID, sessionID)
		if err != nil {
			return "", err
		}
		runnerID = uploaded.runnerID
		args.files = append(args.files, uploaded.file)
		notes = append(notes, "📎 Uploaded a file: "+uploaded.file.Name)
		pathNotes = append(pathNotes, "Uploaded file path: "+uploaded.runnerPath)
		attachments = append(attachments, uploaded.digest+":"+uploaded.file.Name)
	}
	args.displayMessage = args.prompt + "\n" + strings.Join(notes, "\n")
	args.agentPrompt = args.prompt + "\n\n" + strings.Join(pathNotes, "\n")
	args.cacheKey = attachmentCacheKey(args.prompt, attachments)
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
