package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// subdl/wyzie instances are cached on the server (like osProvider) so the
// daily-quota cooldown (dailyBlocker) survives across fetch batches; a saved
// api_key swaps the cached instance.

func TestLoadProvidersCachesKeyedProviders(t *testing.T) {
	s := newTestServer(t)
	setSetting(s.db, settingProviderOrder, "subdl,wyzie")
	setSetting(s.db, settingSubDLApiKey, "old1")
	setSetting(s.db, settingWyzieApiKey, "old2")

	first, err := s.loadProviders()
	if err != nil || len(first) != 2 {
		t.Fatalf("loadProviders = %v (err %v), want 2 providers", first, err)
	}
	second, _ := s.loadProviders()
	if first[0] != second[0] {
		t.Fatal("subdl instance is rebuilt per call — the quota cooldown would not survive batches")
	}
	if first[1] != second[1] {
		t.Fatal("wyzie instance is rebuilt per call — the quota cooldown would not survive batches")
	}

	setSetting(s.db, "subdl_enabled", "0")
	disabled, _ := s.loadProviders()
	if len(disabled) != 1 || disabled[0].Name() != "wyzie" {
		t.Fatalf("after subdl_enabled=0: %v, want only wyzie", disabled)
	}
	setSetting(s.db, "subdl_enabled", "1")

	req := httptest.NewRequest("POST", "/api/settings", strings.NewReader(`{"subdl":{"api_key":"new1"}}`))
	w := httptest.NewRecorder()
	s.handleSaveSettings(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("settings save status = %d", w.Code)
	}

	third, _ := s.loadProviders()
	if len(third) != 2 {
		t.Fatalf("after settings save: %v, want 2 providers", third)
	}
	if third[0] == first[0] {
		t.Fatal("saving a new subdl api_key must swap the cached instance")
	}
	if third[1] != first[1] {
		t.Fatal("saving subdl settings must not evict the wyzie cache")
	}
	if got := getSetting(s.db, settingSubDLApiKey); got != "new1" {
		t.Fatalf("subdl_api_key = %q, want new1", got)
	}
}
