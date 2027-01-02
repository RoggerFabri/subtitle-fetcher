package main

import (
	"fmt"
	"net/http"
	"time"
)

func (s *server) handleHealth(w http.ResponseWriter, r *http.Request) {
	defaults := providerDefaults()
	for k := range defaults {
		if getSetting(s.db, k) == "" {
			setSetting(s.db, k, defaults[k])
		}
	}

	orderStr := getSetting(s.db, settingProviderOrder)
	if orderStr == "" {
		orderStr = defaults[settingProviderOrder]
	}
	order := normalizeProviderOrder(orderStr)

	providers := map[string]any{}
	for _, name := range order {
		enabled := getSetting(s.db, name+"_enabled") != "0"
		p := map[string]any{
			"configured": false,
			"enabled":    enabled,
		}
		switch name {
		case "opensubtitles":
			u := getSetting(s.db, settingOSUsername)
			pw := getSetting(s.db, settingOSPassword)
			k := getSetting(s.db, settingOSApiKey)
			p["configured"] = u != "" && pw != "" && k != ""
			p["username"] = u
		case "subdl":
			k := getSetting(s.db, settingSubDLApiKey)
			p["configured"] = k != ""
		case "wyzie":
			p["configured"] = getSetting(s.db, settingWyzieApiKey) != ""
		case "subsource":
			p["configured"] = getSetting(s.db, settingSubSourceApiKey) != ""
		}
		providers[name] = p
	}

	jsonOK(w, map[string]any{
		"providers":      providers,
		"provider_order": order,
	})
}

func (s *server) handleTestConnection(w http.ResponseWriter, r *http.Request) {
	providers, err := s.loadProviders()
	if err != nil {
		jsonOK(w, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	if len(providers) == 0 {
		jsonOK(w, map[string]any{"ok": false, "error": "no providers configured"})
		return
	}
	for _, p := range providers {
		if p.Name() == "opensubtitles" {
			if err := p.Open(); err != nil {
				jsonOK(w, map[string]any{"ok": false, "error": err.Error()})
				return
			}
			defer p.Close()
			cl, err2 := s.makeClient()
			if err2 != nil {
				jsonOK(w, map[string]any{"ok": false, "error": err2.Error()})
				return
			}
			defer cl.logout()
			info, err3 := cl.getUser()
			if err3 != nil {
				jsonOK(w, map[string]any{"ok": false, "error": err3.Error()})
				return
			}
			jsonOK(w, s.openSubtitlesStatus(info))
			return
		}
	}
	jsonOK(w, map[string]any{"ok": false, "error": "opensubtitles not configured"})
}

func (s *server) handleTestProvider(w http.ResponseWriter, r *http.Request) {
	providerName := r.URL.Query().Get("provider")
	if providerName == "" {
		jsonError(w, "missing provider param", http.StatusBadRequest)
		return
	}

	switch providerName {
	case "opensubtitles":
		cl, err := s.makeClient()
		if err != nil {
			jsonOK(w, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		defer cl.logout()
		info, err := cl.getUser()
		if err != nil {
			jsonOK(w, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		jsonOK(w, s.openSubtitlesStatus(info))
	case "subdl":
		p := s.subDL()
		if p == nil {
			jsonOK(w, map[string]any{"ok": false, "error": "API key not configured"})
			return
		}
		res, err := p.searchContext(r.Context(), map[string]string{
			"api_key":       p.apiKey,
			"languages":     "EN",
			"type":          "movie",
			"film_name":     "test",
			"subs_per_page": "1",
		})
		if err != nil {
			jsonOK(w, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		jsonOK(w, map[string]any{
			"ok":      true,
			"results": len(res),
		})
	case "wyzie":
		k := getSetting(s.db, settingWyzieApiKey)
		if k == "" {
			jsonOK(w, map[string]any{"ok": false, "error": "API key not configured"})
			return
		}
		p := newWyzieProvider(k)
		res, err := p.search("0816692", 0, 0, false) // Interstellar
		if err != nil {
			jsonOK(w, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		jsonOK(w, map[string]any{"ok": true, "results": len(res)})
	case "subsource":
		k := getSetting(s.db, settingSubSourceApiKey)
		if k == "" {
			jsonOK(w, map[string]any{"ok": false, "error": "API key not configured"})
			return
		}
		p := newSubSourceProvider(k)
		entries, err := p.searchMovies("0816692", "Interstellar", -1) // Interstellar
		if err != nil {
			jsonOK(w, map[string]any{"ok": false, "error": err.Error()})
			return
		}
		jsonOK(w, map[string]any{"ok": true, "results": len(entries)})
	default:
		jsonError(w, "unknown provider: "+providerName, http.StatusBadRequest)
	}
}

// openSubtitlesStatus is a successful connection test. remaining_downloads is
// present only once a download has revealed the real allowance.
func (s *server) openSubtitlesStatus(info *userInfo) map[string]any {
	status := map[string]any{"ok": true, "level": info.Level, "vip": info.VIP}
	s.osProviderMu.Lock()
	p := s.osProvider
	s.osProviderMu.Unlock()
	if p != nil {
		if left, known := p.downloadsLeft(time.Now()); known {
			status["remaining_downloads"] = left
		}
	}
	return status
}

// The Settings probe, picker and batch workers share the same request budget.
// Compare the key here so an imported credential also gets a fresh budget.
func (s *server) subDL() *subdlProvider {
	s.provMu.Lock()
	defer s.provMu.Unlock()
	key := getSetting(s.db, settingSubDLApiKey)
	if key == "" {
		return nil
	}
	if s.subdlProv == nil || s.subdlProv.apiKey != key {
		s.subdlProv = newSubDLProvider(key)
		s.subdlProv.ctx = s.ctx
	}
	return s.subdlProv
}

// The Settings probe, picker and batch workers share the same request budget.
// Compare the key here so an imported credential also gets a fresh budget.
func (s *server) subSource() *subsourceProvider {
	s.provMu.Lock()
	defer s.provMu.Unlock()
	key := getSetting(s.db, settingSubSourceApiKey)
	if key == "" {
		return nil
	}
	if s.subsourceProv == nil || s.subsourceProv.apiKey != key {
		s.subsourceProv = newSubSourceProvider(key)
		s.subsourceProv.ctx = s.ctx
	}
	return s.subsourceProv
}

func (s *server) loadProviders() ([]subtitleProvider, error) {
	defaults := providerDefaults()
	for k := range defaults {
		if getSetting(s.db, k) == "" {
			setSetting(s.db, k, defaults[k])
		}
	}

	order := getSetting(s.db, settingProviderOrder)
	if order == "" {
		order = defaults[settingProviderOrder]
	}

	var out []subtitleProvider
	for _, name := range normalizeProviderOrder(order) {
		if name == "" {
			continue
		}
		if getSetting(s.db, name+"_enabled") == "0" {
			continue
		}
		switch name {
		case "opensubtitles":
			u, pw, k := getSetting(s.db, settingOSUsername),
				getSetting(s.db, settingOSPassword),
				getSetting(s.db, settingOSApiKey)
			if u != "" && pw != "" && k != "" {
				s.osProviderMu.Lock()
				if s.osProvider == nil {
					s.osProvider = newOpenSubtitlesProvider(u, pw, k)
					s.osProvider.ctx = s.ctx
				}
				p := s.osProvider
				s.osProviderMu.Unlock()
				out = append(out, p)
			}
		case "subdl":
			if p := s.subDL(); p != nil {
				out = append(out, p)
			}
		case "wyzie":
			if k := getSetting(s.db, settingWyzieApiKey); k != "" {
				s.provMu.Lock()
				if s.wyzieProv == nil {
					s.wyzieProv = newWyzieProvider(k)
				}
				p := s.wyzieProv
				s.provMu.Unlock()
				out = append(out, p)
			}
		case "subsource":
			if p := s.subSource(); p != nil {
				out = append(out, p)
			}
		}
	}
	return out, nil
}

// makeClient reads the OpenSubtitles prefixed keys.
func (s *server) makeClient() (*client, error) {
	username := getSetting(s.db, settingOSUsername)
	password := getSetting(s.db, settingOSPassword)
	apiKey := getSetting(s.db, settingOSApiKey)
	if username == "" || password == "" || apiKey == "" {
		return nil, fmt.Errorf("credentials not configured — open Settings")
	}
	cl := newClient(apiKey, username, password)
	if err := cl.login(); err != nil {
		return nil, err
	}
	return cl, nil
}
