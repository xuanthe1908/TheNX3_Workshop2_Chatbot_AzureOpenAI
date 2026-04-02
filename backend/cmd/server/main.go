package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

type config struct {
	Port            string
	AzureEndpoint   string
	AzureAPIKey     string
	AzureDeployment string
	AzureAPIVersion string
	AllowOrigins    []string
}

func getEnv(key, fallback string) string {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	return v
}

func loadConfig() (config, error) {
	cfg := config{
		Port:            getEnv("PORT", "8080"),
		AzureEndpoint:   strings.TrimRight(getEnv("AZURE_OPENAI_ENDPOINT", ""), "/"),
		AzureAPIKey:     getEnv("AZURE_OPENAI_API_KEY", ""),
		AzureDeployment: getEnv("AZURE_OPENAI_DEPLOYMENT", ""),
		AzureAPIVersion: getEnv("AZURE_OPENAI_API_VERSION", ""),
	}

	origins := strings.TrimSpace(getEnv("CORS_ALLOW_ORIGINS", "http://localhost:3000"))
	if origins != "" {
		for _, o := range strings.Split(origins, ",") {
			o = strings.TrimSpace(o)
			if o != "" {
				cfg.AllowOrigins = append(cfg.AllowOrigins, o)
			}
		}
	}

	var missing []string
	if cfg.AzureEndpoint == "" {
		missing = append(missing, "AZURE_OPENAI_ENDPOINT")
	}
	if cfg.AzureAPIKey == "" {
		missing = append(missing, "AZURE_OPENAI_API_KEY")
	}
	if cfg.AzureDeployment == "" {
		missing = append(missing, "AZURE_OPENAI_DEPLOYMENT")
	}
	if cfg.AzureAPIVersion == "" {
		missing = append(missing, "AZURE_OPENAI_API_VERSION")
	}
	if len(missing) > 0 {
		return config{}, fmt.Errorf("missing env vars: %s", strings.Join(missing, ", "))
	}
	return cfg, nil
}

type chatRequest struct {
	Messages []chatMessage `json:"messages"`
}

type chatMessage struct {
	Role    string `json:"role"`
	Content any    `json:"content"`
}

type chatResponse struct {
	Message chatMessage `json:"message"`
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

func withCORS(allowOrigins []string, next http.Handler) http.Handler {
	allowAll := false
	allowed := map[string]struct{}{}
	for _, o := range allowOrigins {
		if o == "*" {
			allowAll = true
		} else if o != "" {
			allowed[o] = struct{}{}
		}
	}

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" {
			if allowAll {
				w.Header().Set("Access-Control-Allow-Origin", "*")
			} else {
				if _, ok := allowed[origin]; ok {
					w.Header().Set("Access-Control-Allow-Origin", origin)
					w.Header().Add("Vary", "Origin")
				}
			}
			w.Header().Set("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		}

		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func main() {
	// Optional local dotenv for convenience (no dependency).
	_ = loadDotEnv(".env")

	cfg, err := loadConfig()
	if err != nil {
		log.Fatalf("config error: %v", err)
	}

	azureClient := &AzureOpenAIClient{
		Endpoint:   cfg.AzureEndpoint,
		APIKey:     cfg.AzureAPIKey,
		Deployment: cfg.AzureDeployment,
		APIVersion: cfg.AzureAPIVersion,
		HTTP: &http.Client{
			Timeout: 60 * time.Second,
		},
	}

	uploads := newUploadStore()

	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("/api/uploads", handleUpload(uploads))
	mux.HandleFunc("/uploads/", handleGetUpload(uploads))
	mux.HandleFunc("/api/chat", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}

		var req chatRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid json")
			return
		}
		if len(req.Messages) == 0 {
			writeError(w, http.StatusBadRequest, "messages is required")
			return
		}
		if err := resolveUploadsInMessages(req.Messages, uploads); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}

		ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
		defer cancel()

		msg, err := azureClient.Chat(ctx, req.Messages)
		if err != nil {
			var httpErr *HTTPStatusError
			if errors.As(err, &httpErr) {
				writeJSON(w, httpErr.Status, map[string]any{
					"error":   httpErr.Message,
					"details": httpErr.Details,
				})
				return
			}
			writeError(w, http.StatusInternalServerError, err.Error())
			return
		}

		writeJSON(w, http.StatusOK, chatResponse{Message: msg})
	})
	mux.HandleFunc("/api/chat/stream", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			writeError(w, http.StatusMethodNotAllowed, "method not allowed")
			return
		}

		var req chatRequest
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			writeError(w, http.StatusBadRequest, "invalid json")
			return
		}
		if len(req.Messages) == 0 {
			writeError(w, http.StatusBadRequest, "messages is required")
			return
		}
		if err := resolveUploadsInMessages(req.Messages, uploads); err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}

		flusher, ok := w.(http.Flusher)
		if !ok {
			writeError(w, http.StatusInternalServerError, "streaming not supported")
			return
		}

		w.Header().Set("Content-Type", "text/event-stream")
		w.Header().Set("Cache-Control", "no-cache")
		w.Header().Set("Connection", "keep-alive")

		ctx, cancel := context.WithTimeout(r.Context(), 5*time.Minute)
		defer cancel()

		sendEvent := func(event string, data any) {
			if event != "" {
				_, _ = fmt.Fprintf(w, "event: %s\n", event)
			}
			b, _ := json.Marshal(data)
			_, _ = fmt.Fprintf(w, "data: %s\n\n", b)
			flusher.Flush()
		}

		sendEvent("meta", map[string]any{"ok": true})

		err := azureClient.ChatStream(ctx, req.Messages, func(delta string) {
			sendEvent("delta", map[string]string{"delta": delta})
		})
		if err != nil {
			var httpErr *HTTPStatusError
			if errors.As(err, &httpErr) {
				sendEvent("error", map[string]any{
					"error":   httpErr.Message,
					"details": httpErr.Details,
					"status":  httpErr.Status,
				})
				return
			}
			sendEvent("error", map[string]any{"error": err.Error()})
			return
		}

		sendEvent("done", map[string]bool{"done": true})
	})

	addr := ":" + cfg.Port
	log.Printf("backend listening on %s", addr)
	srv := &http.Server{
		Addr:              addr,
		Handler:           withCORS(cfg.AllowOrigins, mux),
		ReadHeaderTimeout: 10 * time.Second,
	}
	log.Fatal(srv.ListenAndServe())
}
