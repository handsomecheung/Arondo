package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestHandleFsMkdtempPurposes(t *testing.T) {
	payloadBytes, _ := json.Marshal(fsMkdtempRequest{
		Purpose: "automation-session",
	})
	msg := &Message{
		ID:      "test-1",
		Type:    TypeRequest,
		Method:  "fs.mkdtemp",
		Payload: payloadBytes,
	}

	req, err := parsePayload[fsMkdtempRequest](msg)
	if err != nil {
		t.Fatalf("unexpected parse error: %v", err)
	}
	if req.Purpose != "automation-session" {
		t.Fatalf("expected Purpose to be automation-session, got %q", req.Purpose)
	}
}

func TestHandleFsInfosDirectoryAndFile(t *testing.T) {
	tempDir := t.TempDir()
	subDir := filepath.Join(tempDir, "subdir")
	if err := os.MkdirAll(subDir, 0o755); err != nil {
		t.Fatalf("failed to create subdir: %v", err)
	}
	testFile := filepath.Join(tempDir, "test.txt")
	if err := os.WriteFile(testFile, []byte("hello"), 0o644); err != nil {
		t.Fatalf("failed to write file: %v", err)
	}
	missingPath := filepath.Join(tempDir, "missing")

	var upgrader = websocket.Upgrader{}
	responseChan := make(chan *Message, 1)

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			t.Logf("upgrade failed: %v", err)
			return
		}
		defer conn.Close()

		for {
			_, data, err := conn.ReadMessage()
			if err != nil {
				break
			}
			var msg Message
			if err := json.Unmarshal(data, &msg); err == nil {
				if msg.ID == "test-infos" {
					responseChan <- &msg
				}
			}
		}
	}))
	defer server.Close()

	wsURL := strings.Replace(server.URL, "http://", "ws://", 1)
	client := NewClient(wsURL, "test-token")
	if err := client.connect(); err != nil {
		t.Fatalf("failed to connect test client: %v", err)
	}
	defer client.Stop()

	h := client.handler

	payloadBytes, _ := json.Marshal(fsExistsRequest{
		Paths: []string{subDir, testFile, missingPath},
	})
	msg := &Message{
		ID:      "test-infos",
		Type:    TypeRequest,
		Method:  "fs.infos",
		Payload: payloadBytes,
	}

	h.handleFsInfos(msg)

	var responseMsg *Message
	select {
	case responseMsg = <-responseChan:
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for response message")
	}

	var res fsInfosResponse
	if err := json.Unmarshal(responseMsg.Payload, &res); err != nil {
		t.Fatalf("failed to parse response payload: %v", err)
	}

	if !res.OK {
		t.Fatalf("expected OK true, got false")
	}

	if subInfo, ok := res.Results[subDir]; !ok || !subInfo.Exists || !subInfo.IsDir {
		t.Fatalf("expected subDir to exist as directory, got: %+v", subInfo)
	}

	if fileInfo, ok := res.Results[testFile]; !ok || !fileInfo.Exists || fileInfo.IsDir {
		t.Fatalf("expected testFile to exist as file, got: %+v", fileInfo)
	}

	if missingInfo, ok := res.Results[missingPath]; !ok || missingInfo.Exists {
		t.Fatalf("expected missingPath to not exist, got: %+v", missingInfo)
	}
}

func TestHandleFsReadBase64AndOffset(t *testing.T) {
	tempDir := t.TempDir()
	testFile := filepath.Join(tempDir, "sample.bin")
	data := []byte{0x00, 0x01, 0x02, 0x03, 0xFF, 0xFE, 0xFD, 0xFC}
	if err := os.WriteFile(testFile, data, 0o644); err != nil {
		t.Fatalf("failed to write binary file: %v", err)
	}

	var upgrader = websocket.Upgrader{}
	responseChan := make(chan *Message, 2)

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()

		for {
			_, msgBytes, err := conn.ReadMessage()
			if err != nil {
				break
			}
			var msg Message
			if err := json.Unmarshal(msgBytes, &msg); err == nil {
				if msg.ID == "test-read-b64" {
					responseChan <- &msg
				}
			}
		}
	}))
	defer server.Close()

	wsURL := strings.Replace(server.URL, "http://", "ws://", 1)
	client := NewClient(wsURL, "test-token")
	if err := client.connect(); err != nil {
		t.Fatalf("failed to connect test client: %v", err)
	}
	defer client.Stop()

	h := client.handler

	payloadBytes, _ := json.Marshal(fsReadRequest{
		Path:     testFile,
		Offset:   2,
		Length:   4,
		Encoding: "base64",
	})
	msg := &Message{
		ID:      "test-read-b64",
		Type:    TypeRequest,
		Method:  "fs.read",
		Payload: payloadBytes,
	}

	h.handleFsRead(msg)

	var responseMsg *Message
	select {
	case responseMsg = <-responseChan:
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for response message")
	}

	var res fsReadResponse
	if err := json.Unmarshal(responseMsg.Payload, &res); err != nil {
		t.Fatalf("failed to parse response payload: %v", err)
	}

	if !res.OK {
		t.Fatalf("expected OK true, got false, payload: %s", string(responseMsg.Payload))
	}
	if res.Encoding != "base64" {
		t.Fatalf("expected encoding base64, got %q", res.Encoding)
	}
	if res.TotalSize != int64(len(data)) {
		t.Fatalf("expected totalSize %d, got %d", len(data), res.TotalSize)
	}
	if res.Size != 4 {
		t.Fatalf("expected size 4, got %d", res.Size)
	}
	// bytes at index 2..5 are [0x02, 0x03, 0xFF, 0xFE] -> base64 is "AgP//g=="
	if res.Content != "AgP//g==" {
		t.Fatalf("expected content AgP//g==, got %q", res.Content)
	}
}

func invokeTestHandler(t *testing.T, id, method string, payload any, fn func(*Handler, *Message)) *Message {
	t.Helper()
	var upgrader = websocket.Upgrader{}
	responseChan := make(chan *Message, 1)

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()

		for {
			_, msgBytes, err := conn.ReadMessage()
			if err != nil {
				break
			}
			var msg Message
			if err := json.Unmarshal(msgBytes, &msg); err == nil && msg.ID == id {
				responseChan <- &msg
			}
		}
	}))
	defer server.Close()

	wsURL := strings.Replace(server.URL, "http://", "ws://", 1)
	client := NewClient(wsURL, "test-token")
	if err := client.connect(); err != nil {
		t.Fatalf("failed to connect test client: %v", err)
	}
	defer client.Stop()

	payloadBytes, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("failed to marshal payload: %v", err)
	}

	fn(client.handler, &Message{
		ID:      id,
		Type:    TypeRequest,
		Method:  method,
		Payload: payloadBytes,
	})

	select {
	case responseMsg := <-responseChan:
		return responseMsg
	case <-time.After(3 * time.Second):
		t.Fatalf("timed out waiting for response message %s", id)
		return nil
	}
}

func TestHandleFsReadLineRangeAndBinaryGuard(t *testing.T) {
	tempDir := t.TempDir()
	textFile := filepath.Join(tempDir, "lines.txt")
	if err := os.WriteFile(textFile, []byte("line1\nline2\nline3\nline4\nline5\n"), 0o644); err != nil {
		t.Fatalf("failed to write text file: %v", err)
	}

	respMsg := invokeTestHandler(t, "test-read-lines", "fs.read", fsReadRequest{
		Path:      textFile,
		StartLine: 2,
		EndLine:   4,
	}, (*Handler).handleFsRead)

	var res fsReadResponse
	if err := json.Unmarshal(respMsg.Payload, &res); err != nil {
		t.Fatalf("failed to parse response: %v", err)
	}
	if !res.OK || res.Content != "line2\nline3\nline4" {
		t.Fatalf("unexpected line slice response: %+v", res)
	}
	if res.StartLine != 2 || res.EndLine != 4 || res.TotalLines != 5 || !res.HasMore {
		t.Fatalf("unexpected line metadata: %+v", res)
	}

	binFile := filepath.Join(tempDir, "bin.dat")
	if err := os.WriteFile(binFile, []byte{0x41, 0x00, 0x42}, 0o644); err != nil {
		t.Fatalf("failed to write binary file: %v", err)
	}
	errMsg := invokeTestHandler(t, "test-read-bin-lines", "fs.read", fsReadRequest{
		Path:      binFile,
		StartLine: 1,
		EndLine:   10,
	}, (*Handler).handleFsRead)
	var errRes ErrorResponse
	if err := json.Unmarshal(errMsg.Payload, &errRes); err != nil {
		t.Fatalf("failed to parse error response: %v", err)
	}
	if errRes.OK || errRes.Error.Code != "BAD_REQUEST" {
		t.Fatalf("expected BAD_REQUEST error response for binary file line read, got: %+v", errRes)
	}
}

func TestHandleFsSearch(t *testing.T) {
	tempDir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(tempDir, "src"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(tempDir, "node_modules", "pkg"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tempDir, "src", "main.ts"), []byte("const alpha = 1;\nconst Beta = 2;\nconst alphaTwo = 3;\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tempDir, "src", "notes.md"), []byte("Alpha in markdown\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tempDir, "node_modules", "pkg", "index.js"), []byte("const alpha = 99;\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tempDir, "src", "bin.dat"), []byte("alpha\x00binary"), 0o644); err != nil {
		t.Fatal(err)
	}

	respMsg := invokeTestHandler(t, "test-search-1", "fs.search", fsSearchRequest{
		Path:        tempDir,
		Query:       "alpha",
		FilePattern: "*.ts",
		MaxResults:  1,
	}, (*Handler).handleFsSearch)

	var res fsSearchResponse
	if err := json.Unmarshal(respMsg.Payload, &res); err != nil {
		t.Fatalf("failed to parse search response: %v", err)
	}
	if !res.OK || !res.Truncated || len(res.Matches) != 1 {
		t.Fatalf("unexpected search response: %+v", res)
	}
	if res.Matches[0].Path != "src/main.ts" || res.Matches[0].Line != 1 {
		t.Fatalf("unexpected first match: %+v", res.Matches[0])
	}

	respAll := invokeTestHandler(t, "test-search-2", "fs.search", fsSearchRequest{
		Path:  tempDir,
		Query: "ALPHA",
	}, (*Handler).handleFsSearch)
	var resAll fsSearchResponse
	if err := json.Unmarshal(respAll.Payload, &resAll); err != nil {
		t.Fatalf("failed to parse search response: %v", err)
	}
	if len(resAll.Matches) != 3 {
		t.Fatalf("expected 3 matches across src/*.ts and src/*.md (skipping node_modules & binary), got %d: %+v", len(resAll.Matches), resAll.Matches)
	}
}

func TestHandleGitStatusDetails(t *testing.T) {
	repoDir := t.TempDir()
	runGit := func(args ...string) {
		t.Helper()
		cmd := execCommand("git", args...)
		cmd.Dir = repoDir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
		}
	}
	runGit("init")
	runGit("config", "user.email", "test@example.com")
	runGit("config", "user.name", "Test User")
	if err := os.WriteFile(filepath.Join(repoDir, "README.md"), []byte("hello\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	runGit("add", "README.md")
	runGit("commit", "-m", "init")
	if err := os.WriteFile(filepath.Join(repoDir, "dirty.txt"), []byte("dirty\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	respMsg := invokeTestHandler(t, "test-git-status", "git.status", gitDiffRequest{
		WorkDir: repoDir,
	}, (*Handler).handleGitStatus)

	var res gitStatusResponse
	if err := json.Unmarshal(respMsg.Payload, &res); err != nil {
		t.Fatalf("failed to parse git status response: %v", err)
	}
	if !res.OK || !res.IsGitRepo || !res.HasChanges {
		t.Fatalf("unexpected git status response: %+v", res)
	}
	if !strings.Contains(res.StatusText, "dirty.txt") || res.Branch == "" {
		t.Fatalf("expected StatusText to include dirty.txt and non-empty Branch, got: %+v", res)
	}
}
