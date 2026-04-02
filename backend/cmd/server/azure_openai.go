package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
)

type HTTPStatusError struct {
	Status  int
	Message string
	Details any
}

func (e *HTTPStatusError) Error() string {
	return fmt.Sprintf("http %d: %s", e.Status, e.Message)
}

type AzureOpenAIClient struct {
	Endpoint   string
	APIKey     string
	Deployment string
	APIVersion string
	HTTP       *http.Client
}

type azureChatCompletionsRequest struct {
	Messages    []chatMessage `json:"messages"`
	Temperature float64       `json:"temperature,omitempty"`
	Stream      bool          `json:"stream,omitempty"`
}

type azureChatCompletionsResponse struct {
	Choices []struct {
		Message chatMessage `json:"message"`
	} `json:"choices"`
}

type openAIChatCompletionsRequest struct {
	Model       string        `json:"model"`
	Messages    []chatMessage `json:"messages"`
	Temperature float64       `json:"temperature,omitempty"`
	Stream      bool          `json:"stream,omitempty"`
}

type openAIChatCompletionsResponse struct {
	Choices []struct {
		Message chatMessage `json:"message"`
	} `json:"choices"`
}

func (c *AzureOpenAIClient) Chat(ctx context.Context, messages []chatMessage) (chatMessage, error) {
	httpClient := c.HTTP
	if httpClient == nil {
		httpClient = http.DefaultClient
	}

	url, body, headers, err := c.buildChatRequest(messages, false)
	if err != nil {
		return chatMessage{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return chatMessage{}, err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}

	resp, err := httpClient.Do(req)
	if err != nil {
		return chatMessage{}, err
	}
	defer resp.Body.Close()

	respBody, _ := io.ReadAll(resp.Body)
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var details any
		_ = json.Unmarshal(respBody, &details)
		msg := "request failed"
		if len(respBody) > 0 {
			msg = string(respBody)
		}
		return chatMessage{}, &HTTPStatusError{
			Status:  resp.StatusCode,
			Message: msg,
			Details: details,
		}
	}

	return parseChatResponse(respBody)
}

type azureChatCompletionsStreamResponse struct {
	Choices []struct {
		Delta struct {
			Content string `json:"content,omitempty"`
		} `json:"delta"`
	} `json:"choices"`
}

func (c *AzureOpenAIClient) ChatStream(ctx context.Context, messages []chatMessage, onDelta func(string)) error {
	httpClient := c.HTTP
	if httpClient == nil {
		httpClient = http.DefaultClient
	}

	url, body, headers, err := c.buildChatRequest(messages, true)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return err
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}

	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(resp.Body)
		var details any
		_ = json.Unmarshal(body, &details)
		msg := "request failed"
		if len(body) > 0 {
			msg = string(body)
		}
		return &HTTPStatusError{
			Status:  resp.StatusCode,
			Message: msg,
			Details: details,
		}
	}

	sc := bufio.NewScanner(resp.Body)
	// Allow larger SSE lines
	buf := make([]byte, 0, 64*1024)
	sc.Buffer(buf, 1024*1024)

	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		if !strings.HasPrefix(line, "data:") {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, "data:"))
		if data == "[DONE]" {
			return nil
		}
		d := parseStreamDelta(data)
		if d != "" && onDelta != nil {
			onDelta(d)
		}
	}
	return sc.Err()
}

func (c *AzureOpenAIClient) isAzureStyle() bool {
	// Azure OpenAI resources typically end with ".openai.azure.com"
	// If the user points to an OpenAI-compatible proxy (base_url), we should use /v1/chat/completions.
	e := strings.ToLower(strings.TrimSpace(c.Endpoint))
	return strings.Contains(e, ".openai.azure.com")
}

func (c *AzureOpenAIClient) buildChatRequest(messages []chatMessage, stream bool) (url string, body []byte, headers map[string]string, err error) {
	endpoint := strings.TrimRight(c.Endpoint, "/")
	headers = map[string]string{
		"Content-Type": "application/json",
	}

	if c.isAzureStyle() {
		reqBody := azureChatCompletionsRequest{
			Messages:    messages,
			Temperature: 0.2,
			Stream:      stream,
		}
		body, err = json.Marshal(reqBody)
		if err != nil {
			return "", nil, nil, err
		}
		url = fmt.Sprintf("%s/openai/deployments/%s/chat/completions?api-version=%s", endpoint, c.Deployment, c.APIVersion)
		headers["api-key"] = c.APIKey
		return url, body, headers, nil
	}

	// OpenAI-compatible mode (proxy): POST {base_url}/v1/chat/completions
	reqBody := openAIChatCompletionsRequest{
		Model:       c.Deployment, // reuse env var as model name
		Messages:    messages,
		Temperature: 0.2,
		Stream:      stream,
	}
	body, err = json.Marshal(reqBody)
	if err != nil {
		return "", nil, nil, err
	}
	url = endpoint + "/v1/chat/completions"
	headers["Authorization"] = "Bearer " + c.APIKey
	return url, body, headers, nil
}

func parseChatResponse(body []byte) (chatMessage, error) {
	var outAzure azureChatCompletionsResponse
	if err := json.Unmarshal(body, &outAzure); err == nil && len(outAzure.Choices) > 0 {
		return outAzure.Choices[0].Message, nil
	}
	var outOpenAI openAIChatCompletionsResponse
	if err := json.Unmarshal(body, &outOpenAI); err == nil && len(outOpenAI.Choices) > 0 {
		return outOpenAI.Choices[0].Message, nil
	}
	return chatMessage{}, fmt.Errorf("no choices returned")
}

func parseStreamDelta(data string) string {
	var evt azureChatCompletionsStreamResponse
	if err := json.Unmarshal([]byte(data), &evt); err == nil && len(evt.Choices) > 0 {
		return evt.Choices[0].Delta.Content
	}
	return ""
}
