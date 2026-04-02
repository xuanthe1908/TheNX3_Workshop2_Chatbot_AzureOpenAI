package main

import (
	"encoding/base64"
	"fmt"
	"strings"
)

func resolveUploadsInMessages(messages []chatMessage, uploads *uploadStore) error {
	for mi := range messages {
		content := messages[mi].Content

		parts, ok := content.([]any)
		if !ok {
			continue
		}

		for pi := range parts {
			part, ok := parts[pi].(map[string]any)
			if !ok {
				continue
			}
			t, _ := part["type"].(string)
			if t != "image_url" {
				continue
			}
			img, ok := part["image_url"].(map[string]any)
			if !ok {
				continue
			}
			u, _ := img["url"].(string)
			if !strings.HasPrefix(u, "upload:") {
				continue
			}
			id := strings.TrimPrefix(u, "upload:")
			it, found := uploads.get(id)
			if !found {
				return fmt.Errorf("upload not found: %s", id)
			}
			if !strings.HasPrefix(it.ContentType, "image/") {
				return fmt.Errorf("upload is not an image: %s", it.Filename)
			}

			b64 := base64.StdEncoding.EncodeToString(it.Bytes)
			img["url"] = fmt.Sprintf("data:%s;base64,%s", it.ContentType, b64)
			part["image_url"] = img
			parts[pi] = part
		}

		messages[mi].Content = parts
	}
	return nil
}
