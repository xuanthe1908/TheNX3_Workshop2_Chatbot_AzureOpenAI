package main

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"io"
	"mime"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type uploadItem struct {
	ID          string
	Filename    string
	ContentType string
	Bytes       []byte
	CreatedAt   time.Time
}

type uploadStore struct {
	mu    sync.RWMutex
	items map[string]uploadItem
}

func newUploadStore() *uploadStore {
	return &uploadStore{items: map[string]uploadItem{}}
}

func (s *uploadStore) put(it uploadItem) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.items[it.ID] = it
}

func (s *uploadStore) get(id string) (uploadItem, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	it, ok := s.items[id]
	return it, ok
}

func newUploadID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

func sanitizeFilename(name string) string {
	name = strings.TrimSpace(name)
	if name == "" {
		return "file"
	}
	// keep only base name
	name = filepath.Base(name)
	// very small sanitization for header safety
	name = strings.ReplaceAll(name, "\n", "_")
	name = strings.ReplaceAll(name, "\r", "_")
	return name
}

func guessContentType(filename string, declared string) string {
	declared = strings.TrimSpace(strings.Split(declared, ";")[0])
	if declared != "" && declared != "application/octet-stream" {
		return declared
	}
	if ext := strings.ToLower(filepath.Ext(filename)); ext != "" {
		if ct := mime.TypeByExtension(ext); ct != "" {
			return ct
		}
	}
	return "application/octet-stream"
}

func handleUpload(store *uploadStore) http.HandlerFunc {
	const maxBytes = 10 << 20 // 10MB

	type resp struct {
		ID          string `json:"id"`
		Name        string `json:"name"`
		Size        int    `json:"size"`
		ContentType string `json:"contentType"`
		URL         string `json:"url"`
	}

	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}

		r.Body = http.MaxBytesReader(w, r.Body, maxBytes+1024)
		if err := r.ParseMultipartForm(maxBytes); err != nil {
			writeError(w, http.StatusBadRequest, "invalid multipart form")
			return
		}

		f, fh, err := r.FormFile("file")
		if err != nil {
			writeError(w, http.StatusBadRequest, "file is required")
			return
		}
		defer f.Close()

		name := sanitizeFilename(fh.Filename)
		data, err := io.ReadAll(io.LimitReader(f, maxBytes))
		if err != nil {
			writeError(w, http.StatusBadRequest, "failed to read file")
			return
		}
		if len(data) == 0 {
			writeError(w, http.StatusBadRequest, "empty file")
			return
		}

		id := newUploadID()
		ct := guessContentType(name, fh.Header.Get("Content-Type"))

		store.put(uploadItem{
			ID:          id,
			Filename:    name,
			ContentType: ct,
			Bytes:       data,
			CreatedAt:   time.Now(),
		})

		url := fmt.Sprintf("/uploads/%s", id)
		writeJSON(w, http.StatusOK, resp{
			ID:          id,
			Name:        name,
			Size:        len(data),
			ContentType: ct,
			URL:         url,
		})
	}
}

func handleGetUpload(store *uploadStore) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			w.WriteHeader(http.StatusMethodNotAllowed)
			return
		}

		id := strings.TrimPrefix(r.URL.Path, "/uploads/")
		id = strings.TrimSpace(id)
		if id == "" || strings.Contains(id, "/") {
			http.NotFound(w, r)
			return
		}

		it, ok := store.get(id)
		if !ok {
			http.NotFound(w, r)
			return
		}

		w.Header().Set("Content-Type", it.ContentType)
		w.Header().Set("Content-Disposition", fmt.Sprintf("inline; filename=%q", it.Filename))
		http.ServeContent(w, r, it.Filename, it.CreatedAt, bytes.NewReader(it.Bytes))
	}
}
