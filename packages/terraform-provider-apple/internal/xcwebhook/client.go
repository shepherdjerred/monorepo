// Package xcwebhook implements a typed client for Apple's private Xcode Cloud
// /ci/api webhook endpoints, reusing session cookies exported from the pinned
// asc web session without re-implementing Apple SRP/Hashcash/2FA auth.
package xcwebhook

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// DefaultBaseURL is Apple's App Store Connect private Xcode Cloud CI API origin.
const DefaultBaseURL = "https://appstoreconnect.apple.com/ci/api"

// ErrNotFound indicates the requested Xcode Cloud webhook does not exist.
var ErrNotFound = errors.New("xcode cloud webhook not found")

// SessionExporter supplies an exported asc web-session JSON bundle.
type SessionExporter interface {
	ExportWebSessionBundle(ctx context.Context) ([]byte, error)
}

// Webhook represents an Xcode Cloud build webhook configuration.
type Webhook struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	URL     string `json:"url"`
	Enabled bool   `json:"enabled"`
}

type webhookContent struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}

type webhookDestination struct {
	ID      string         `json:"id"`
	Content webhookContent `json:"content"`
}

func (d webhookDestination) webhook() (Webhook, error) {
	if d.ID == "" {
		return Webhook{}, errors.New("received an empty id for an Xcode Cloud webhook")
	}
	if d.Content.Name == "" || d.Content.URL == "" {
		return Webhook{}, errors.New("missing name or URL in Xcode Cloud webhook content")
	}
	// Xcode Cloud has no delivery toggle. Every registered destination is active.
	return Webhook{ID: d.ID, Name: d.Content.Name, URL: d.Content.URL, Enabled: true}, nil
}

// Client calls Apple's private /ci/api webhook endpoints with asc session cookies.
type Client struct {
	baseURL    string
	teamID     string
	exporter   SessionExporter
	httpClient *http.Client
}

// New constructs an Xcode Cloud webhook client targeting baseURL (or DefaultBaseURL).
func New(baseURL, teamID string, exporter SessionExporter) *Client {
	if baseURL == "" {
		baseURL = DefaultBaseURL
	}
	return &Client{
		baseURL:  strings.TrimRight(baseURL, "/"),
		teamID:   teamID,
		exporter: exporter,
		httpClient: &http.Client{
			Timeout: 30 * time.Second,
		},
	}
}

type exportedCookie struct {
	Name   string `json:"name"`
	Value  string `json:"value"`
	Domain string `json:"domain"`
	Path   string `json:"path"`
}

type sessionBundle struct {
	Cookies []exportedCookie `json:"cookies"`
}

func (c *Client) buildCookieHeader(ctx context.Context, target *url.URL) (string, error) {
	raw, err := c.exporter.ExportWebSessionBundle(ctx)
	if err != nil {
		return "", fmt.Errorf("export asc web session: %w", err)
	}
	var bundle sessionBundle
	if err := json.Unmarshal(raw, &bundle); err != nil {
		return "", fmt.Errorf("decode asc web session bundle: %w", err)
	}
	host := strings.ToLower(target.Hostname())
	pairs := make([]string, 0, len(bundle.Cookies))
	for _, entry := range bundle.Cookies {
		if entry.Name == "" || !cookieMatchesHost(entry.Domain, host) {
			continue
		}
		pairs = append(pairs, entry.Name+"="+entry.Value)
	}
	return strings.Join(pairs, "; "), nil
}

func cookieMatchesHost(domain, host string) bool {
	if domain == "" {
		return true
	}
	trimmed := strings.TrimPrefix(strings.ToLower(domain), ".")
	return host == trimmed || strings.HasSuffix(host, "."+trimmed)
}

func (c *Client) webhooksPath(productID string) string {
	return fmt.Sprintf("%s/teams/%s/products/%s/webhooks", c.baseURL, url.PathEscape(c.teamID), url.PathEscape(productID))
}

func prepareRequest(ctx context.Context, method, endpoint string, body any) (*http.Request, error) {
	var reader io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return nil, fmt.Errorf("encode webhook payload: %w", err)
		}
		reader = bytes.NewReader(encoded)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, reader)
	if err != nil {
		return nil, fmt.Errorf("build webhook request: %w", err)
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("X-Requested-With", "XMLHttpRequest")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return req, nil
}

func decodeWebhookResponse(method string, statusCode int, respBody []byte, dst any, redactSecret string) error {
	if statusCode == http.StatusNotFound {
		return fmt.Errorf("%w: HTTP 404", ErrNotFound)
	}
	if statusCode < 200 || statusCode >= 300 {
		msg := strings.TrimSpace(string(respBody))
		if redactSecret != "" {
			msg = strings.ReplaceAll(msg, redactSecret, "[REDACTED]")
		}
		return fmt.Errorf("xcode cloud webhook %s returned HTTP %d: %s", method, statusCode, msg)
	}
	if dst != nil && len(bytes.TrimSpace(respBody)) > 0 {
		if err := json.Unmarshal(respBody, dst); err != nil {
			return fmt.Errorf("decode xcode cloud webhook response (API schema may have changed): %w", err)
		}
	}
	return nil
}

func (c *Client) doJSON(ctx context.Context, method, endpoint string, body, dst any, redactSecret string) error {
	parsedURL, err := url.Parse(endpoint)
	if err != nil {
		return fmt.Errorf("parse webhook endpoint: %w", err)
	}
	cookieHeader, err := c.buildCookieHeader(ctx, parsedURL)
	if err != nil {
		return err
	}
	req, err := prepareRequest(ctx, method, endpoint, body)
	if err != nil {
		return err
	}
	if cookieHeader != "" {
		req.Header.Set("Cookie", cookieHeader)
	}

	resp, err := c.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("xcode cloud webhook %s failed: %w", method, err)
	}
	defer func() { _ = resp.Body.Close() }()

	respBody, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("read webhook response: %w", err)
	}
	return decodeWebhookResponse(method, resp.StatusCode, respBody, dst, redactSecret)
}

// List lists all Xcode Cloud webhooks configured for productID.
func (c *Client) List(ctx context.Context, productID string) ([]Webhook, error) {
	var raw json.RawMessage
	if err := c.doJSON(ctx, http.MethodGet, c.webhooksPath(productID), nil, &raw, ""); err != nil {
		if errors.Is(err, ErrNotFound) {
			return nil, errors.New("webhook collection returned HTTP 404")
		}
		return nil, err
	}
	return decodeWebhookList(raw)
}

func decodeWebhookList(raw json.RawMessage) ([]Webhook, error) {
	if bytes.HasPrefix(bytes.TrimSpace(raw), []byte("[")) {
		var items []webhookDestination
		if err := json.Unmarshal(raw, &items); err != nil {
			return nil, fmt.Errorf("decode Xcode Cloud webhook list: %w", err)
		}
		webhooks := make([]Webhook, 0, len(items))
		for _, item := range items {
			hook, err := item.webhook()
			if err != nil {
				return nil, err
			}
			webhooks = append(webhooks, hook)
		}
		return webhooks, nil
	}
	var resp struct {
		Webhooks []Webhook `json:"webhooks"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("decode Xcode Cloud webhook list: %w", err)
	}
	if resp.Webhooks == nil {
		return nil, errors.New("webhook list is missing the webhooks field")
	}
	return resp.Webhooks, nil
}

// Get fetches one Xcode Cloud webhook by productID and webhookID.
func (c *Client) Get(ctx context.Context, productID, webhookID string) (*Webhook, error) {
	items, err := c.List(ctx, productID)
	if err != nil {
		return nil, err
	}
	for i := range items {
		if items[i].ID == webhookID {
			return &items[i], nil
		}
	}
	return nil, fmt.Errorf("%w: product %q webhook %q", ErrNotFound, productID, webhookID)
}

// Create registers a new Xcode Cloud webhook on productID.
func (c *Client) Create(ctx context.Context, productID string, in *Webhook) (*Webhook, error) {
	// Like App Store Connect, allocate a UUIDv4 (RFC 9562 §5.4) before the PUT.
	var id [16]byte
	if _, err := rand.Read(id[:]); err != nil {
		return nil, fmt.Errorf("generate Xcode Cloud webhook ID: %w", err)
	}
	id[6] = (id[6] & 0x0f) | 0x40
	id[8] = (id[8] & 0x3f) | 0x80
	webhookID := fmt.Sprintf("%x-%x-%x-%x-%x", id[:4], id[4:6], id[6:8], id[8:10], id[10:])
	return c.Update(ctx, productID, webhookID, in)
}

// Update updates an existing Xcode Cloud webhook in-place.
func (c *Client) Update(ctx context.Context, productID, webhookID string, in *Webhook) (*Webhook, error) {
	if !in.Enabled {
		return nil, errors.New("disabled webhooks are unsupported in Xcode Cloud. Remove the webhook to stop delivery")
	}
	endpoint := fmt.Sprintf("%s/%s", c.webhooksPath(productID), url.PathEscape(webhookID))
	payload := webhookContent{Name: in.Name, URL: in.URL}
	var out webhookDestination
	if err := c.doJSON(ctx, http.MethodPut, endpoint, payload, &out, in.URL); err != nil {
		return nil, err
	}
	hook, err := out.webhook()
	if err != nil {
		return nil, err
	}
	if !strings.EqualFold(hook.ID, webhookID) {
		return nil, errors.New("unexpected webhook ID returned by Xcode Cloud")
	}
	return &hook, nil
}

// Delete removes an Xcode Cloud webhook.
func (c *Client) Delete(ctx context.Context, productID, webhookID string) error {
	endpoint := fmt.Sprintf("%s/%s", c.webhooksPath(productID), url.PathEscape(webhookID))
	return c.doJSON(ctx, http.MethodDelete, endpoint, nil, nil, "")
}
