package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNormalizeProviderOrderAppendsSubsource(t *testing.T) {
	got := normalizeProviderOrder("opensubtitles,subdl,wyzie")
	want := []string{"opensubtitles", "subdl", "wyzie", "subsource"}
	if len(got) != len(want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
	if again := normalizeProviderOrder(strings.Join(got, ",")); len(again) != 4 {
		t.Fatalf("normalize is not idempotent: %v", again)
	}
	if def := normalizeProviderOrder(""); len(def) != 4 {
		t.Fatalf("empty order = %v, want the default four", def)
	}
}

func TestSubsourceSettingsRoundTrip(t *testing.T) {
	s := newTestServer(t)

	post := func(body string) {
		req := httptest.NewRequest(http.MethodPost, "/api/settings", strings.NewReader(body))
		rec := httptest.NewRecorder()
		s.handleSaveSettings(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("save: %d %s", rec.Code, rec.Body.String())
		}
	}
	post(`{"subsource":{"enabled":true,"api_key":"ss-key"}}`)

	rec := httptest.NewRecorder()
	s.handleGetSettings(rec, httptest.NewRequest(http.MethodGet, "/api/settings", nil))
	var got struct {
		Subsource struct {
			Enabled bool `json:"enabled"`
		} `json:"subsource"`
		Order []string `json:"provider_order"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if !got.Subsource.Enabled || getSetting(s.db, settingSubSourceApiKey) != "ss-key" {
		t.Fatalf("round trip lost the key: %+v", got)
	}
	found := false
	for _, name := range got.Order {
		if name == "subsource" {
			found = true
		}
	}
	if !found {
		t.Fatalf("subsource missing from order %v", got.Order)
	}

	// A masked/empty api_key must not clear the stored key (existing rule).
	post(`{"subsource":{"enabled":true,"api_key":""}}`)
	if getSetting(s.db, settingSubSourceApiKey) != "ss-key" {
		t.Fatal("empty api_key cleared the stored key")
	}
	// Disabling sticks.
	post(`{"subsource":{"enabled":false,"api_key":""}}`)
	if getSetting(s.db, "subsource_enabled") != "0" {
		t.Fatal("enabled=false did not stick")
	}
}

func TestSubsourceHealthConfigured(t *testing.T) {
	s := newTestServer(t)
	setSetting(s.db, settingProviderOrder, "opensubtitles,subdl,wyzie,subsource")

	rec := httptest.NewRecorder()
	s.handleHealth(rec, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	var without struct {
		Providers map[string]struct {
			Configured bool `json:"configured"`
		} `json:"providers"`
	}
	json.Unmarshal(rec.Body.Bytes(), &without)
	if without.Providers["subsource"].Configured {
		t.Fatal("subsource reported configured without a key")
	}

	setSetting(s.db, settingSubSourceApiKey, "ss-key")
	rec = httptest.NewRecorder()
	s.handleHealth(rec, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	json.Unmarshal(rec.Body.Bytes(), &without)
	if !without.Providers["subsource"].Configured {
		t.Fatal("subsource not reported configured with a key")
	}
}

func TestSubsourceLoadedInOrder(t *testing.T) {
	s := newTestServer(t)
	setSetting(s.db, settingProviderOrder, "opensubtitles,subdl,wyzie,subsource")
	setSetting(s.db, settingSubSourceApiKey, "first-key")
	setSetting(s.db, settingSubDLApiKey, "dl-key")
	setSetting(s.db, settingWyzieApiKey, "wy-key")

	providers, err := s.loadProviders()
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	var cached *subsourceProvider
	for _, p := range providers {
		names = append(names, p.Name())
		if ss, ok := p.(*subsourceProvider); ok {
			cached = ss
		}
	}
	if len(names) != 3 || names[2] != "subsource" {
		t.Fatalf("providers = %v (opensubtitles needs user+pass+key, skipped here)", names)
	}
	if cached == nil || cached.apiKey != "first-key" {
		t.Fatalf("subsource provider = %+v", cached)
	}

	// The cached instance is reused across loads, and a key change evicts it.
	again, _ := s.loadProviders()
	for _, p := range again {
		if ss, ok := p.(*subsourceProvider); ok && ss != cached {
			t.Fatal("subsource provider not cached")
		}
	}
	setSetting(s.db, settingSubSourceApiKey, "second-key")
	rebuilt, _ := s.loadProviders()
	for _, p := range rebuilt {
		if ss, ok := p.(*subsourceProvider); ok {
			if ss == cached || ss.apiKey != "second-key" {
				t.Fatal("key change did not rebuild the cached provider")
			}
		}
	}
}
