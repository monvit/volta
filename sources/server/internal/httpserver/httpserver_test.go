package httpserver

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/monvit/volta/server/internal/analysis"
	dbstore "github.com/monvit/volta/server/internal/db"
	eventbus "github.com/monvit/volta/server/internal/eventBus"
	"github.com/monvit/volta/server/internal/hub"
	"github.com/monvit/volta/server/internal/registry"
	"github.com/monvit/volta/server/internal/session"
	pbt "github.com/monvit/volta/server/pb/types"
	"google.golang.org/protobuf/encoding/protojson"
)

func TestWriteJSONPassesRawMessageThrough(t *testing.T) {
	response := httptest.NewRecorder()

	writeJSON(response, http.StatusOK, json.RawMessage(`{"source":"database","series":[]}`))

	if got := response.Body.String(); got != "{\"source\":\"database\",\"series\":[]}\n" {
		t.Fatalf("unexpected body: %q", got)
	}
}

type testMetricStore struct {
	points []dbstore.Point
	query  dbstore.QueryOptions
	agents map[string]dbstore.AgentRecord
}

func (s *testMetricStore) Query(_ context.Context, query dbstore.QueryOptions) ([]dbstore.Point, error) {
	s.query = query
	return s.points, nil
}

func (s *testMetricStore) ListAgents(_ context.Context) ([]dbstore.AgentRecord, error) {
	out := make([]dbstore.AgentRecord, 0, len(s.agents))
	for _, rec := range s.agents {
		out = append(out, rec)
	}
	return out, nil
}

func (s *testMetricStore) UpsertAgent(_ context.Context, id, hostname, agentAlias string, seenAt time.Time) (dbstore.AgentRecord, error) {
	if s.agents == nil {
		s.agents = make(map[string]dbstore.AgentRecord)
	}
	rec, ok := s.agents[id]
	if ok {
		rec.Hostname = hostname
		rec.AgentAlias = agentAlias
		rec.LastSeen = seenAt
	} else {
		rec = dbstore.AgentRecord{
			ID:         id,
			Hostname:   hostname,
			AgentAlias: agentAlias,
			FirstSeen:  seenAt,
			LastSeen:   seenAt,
		}
	}
	s.agents[id] = rec
	return rec, nil
}

func (s *testMetricStore) SetAgentUserAlias(_ context.Context, id string, userAlias *string) (dbstore.AgentRecord, error) {
	rec, ok := s.agents[id]
	if !ok {
		return dbstore.AgentRecord{}, dbstore.ErrAgentNotFound
	}
	rec.UserAlias = userAlias
	s.agents[id] = rec
	return rec, nil
}

func TestAnalysisRoutesForwardOptionsAndMetrics(t *testing.T) {
	for _, route := range []string{"analyze", "report"} {
		t.Run(route, func(t *testing.T) {
			var received analysis.Request
			sidecar := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != "/"+route {
					t.Errorf("unexpected sidecar path: %s", r.URL.Path)
				}
				if err := json.NewDecoder(r.Body).Decode(&received); err != nil {
					t.Fatalf("decode: %v", err)
				}
				if route == "report" {
					w.Header().Set("Content-Type", "application/pdf")
					_, _ = w.Write([]byte("%PDF-1.4\n%%EOF\n"))
				} else {
					_, _ = w.Write([]byte(`{"source":"database"}`))
				}
			}))
			defer sidecar.Close()

			store := &testMetricStore{points: []dbstore.Point{
				{TS: time.Unix(1, 0), MetricType: int16(pbt.MetricType_METRIC_TYPE_CPU_UTILIZATION), Value: 42},
				{TS: time.Unix(2, 0), MetricType: int16(pbt.MetricType_METRIC_TYPE_CPU_TEMPERATURE), Value: 55},
			}}
			server := NewHTTPServer(nil, nil, hub.New(eventbus.New(), nil), nil, analysis.New(true, sidecar.URL, time.Second, 100), nil)
			server.store = store
			request := httptest.NewRequest(http.MethodPost, "/api/agents/agent-1/"+route, strings.NewReader(`{"metric_types":[103],"sma_period":3,"ema_period":5}`))
			response := httptest.NewRecorder()
			server.ServeHTTP(response, request)

			if response.Code != http.StatusOK {
				t.Fatalf("status %d: %s", response.Code, response.Body)
			}
			if store.query.AgentID != "agent-1" || store.query.Limit != 100 || !store.query.Newest {
				t.Errorf("unexpected query: %+v", store.query)
			}
			if len(store.query.MetricTypes) != 1 || store.query.MetricTypes[0] != int16(pbt.MetricType_METRIC_TYPE_CPU_UTILIZATION) {
				t.Errorf("unexpected metric types: %+v", store.query.MetricTypes)
			}
			if len(store.query.Series) != 0 || len(received.Notices) != 0 {
				t.Errorf("unexpected series or notices: %+v notices=%v", store.query.Series, received.Notices)
			}
			if received.Source != "database" || len(received.Points) != 1 || received.Points[0].MetricType != "METRIC_TYPE_CPU_UTILIZATION" || received.Points[0].DeviceID != "system" {
				t.Errorf("unexpected points: %+v", received)
			}
			if received.Options.SMAPeriod != 3 || received.Options.EMAPeriod != 5 {
				t.Errorf("unexpected options: %+v", received.Options)
			}
			if received.Options.EDSK != nil || len(received.Options.EnergyBaselines) != 0 {
				t.Errorf("unexpected EDS defaults: %+v", received.Options)
			}
			if route == "report" && (response.Header().Get("Content-Type") != "application/pdf" || response.Header().Get("Cache-Control") != "no-store" || response.Body.String() != "%PDF-1.4\n%%EOF\n") {
				t.Errorf("unexpected report response: %v %q", response.Header(), response.Body.String())
			}
		})
	}
}

func TestAnalysisRoutesValidatePeriods(t *testing.T) {
	store := &testMetricStore{}
	server := NewHTTPServer(nil, nil, hub.New(eventbus.New(), nil), nil, analysis.New(true, "http://localhost:8000", time.Second, 100), nil)
	server.store = store
	for _, route := range []string{"analyze", "report"} {
		for _, body := range []string{
			`{"sma_period":0}`,
			`{"ema_period":-1}`,
			`{"sma_period":1.5}`,
			`{"eds_k":1}`,
			`{"eds_k":0.5}`,
			`{"energy_baselines":{"invalid":{"energy_j":10,"duration_sec":1}}}`,
			`{"energy_baselines":{"METRIC_TYPE_GPU_POWER@gpu:0":{"energy_j":0,"duration_sec":1}}}`,
		} {
			response := httptest.NewRecorder()
			server.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/agents/1/"+route, strings.NewReader(body)))
			if response.Code != http.StatusBadRequest {
				t.Errorf("%s %s: got %d, want 400", route, body, response.Code)
			}
		}
	}
}

func TestAnalyzeRejectsPairWithoutSeriesKey(t *testing.T) {
	server := NewHTTPServer(nil, nil, hub.New(eventbus.New(), nil), nil, analysis.New(true, "http://localhost:8000", time.Second, 10), nil)
	server.store = &testMetricStore{}
	response := httptest.NewRecorder()
	server.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/agents/agent-1/analyze", strings.NewReader(`{"pairs":[["cpu","power"]]}`)))
	if response.Code != http.StatusBadRequest {
		t.Fatalf("got status %d, want 400", response.Code)
	}
}

func TestHandleAnalyzeRequiresDatabaseAndAnalysis(t *testing.T) {
	analyzer := analysis.New(false, "http://localhost:8000", time.Second, 100)
	server := NewHTTPServer(nil, nil, hub.New(eventbus.New(), nil), nil, analyzer, nil)

	request := httptest.NewRequest(http.MethodPost, "/api/agents/123/analyze", nil)
	response := httptest.NewRecorder()
	server.ServeHTTP(response, request)

	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("got status %d, want 503", response.Code)
	}
}

func TestListAgentsMergesConnectedAndOfflineFromDB(t *testing.T) {
	reg := &registry.AgentRegistry{}
	tOnline := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	tOffline := time.Date(2026, 2, 1, 10, 0, 0, 0, time.UTC)
	override := "db-override"

	reg.Add(&session.AgentSession{ID: "agent-online"}, "host-online", "agent-name", tOnline)

	store := &testMetricStore{
		agents: map[string]dbstore.AgentRecord{
			"agent-online": {
				ID:         "agent-online",
				Hostname:   "host-online",
				AgentAlias: "agent-name",
				UserAlias:  &override,
				FirstSeen:  tOnline,
				LastSeen:   tOnline,
			},
			"agent-offline": {
				ID:         "agent-offline",
				Hostname:   "host-offline",
				AgentAlias: "offline-box",
				FirstSeen:  tOffline,
				LastSeen:   tOffline,
			},
		},
	}

	server := NewHTTPServer(reg, nil, hub.New(eventbus.New(), nil), nil, analysis.New(false, "", time.Second, 100), nil)
	server.store = store

	res := httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/api/agents", nil))
	if res.Code != http.StatusOK {
		t.Fatalf("got status %d: %s", res.Code, res.Body.String())
	}

	var list pbt.ListAgentsResponse
	if err := protojson.Unmarshal(res.Body.Bytes(), &list); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(list.Agents) != 2 {
		t.Fatalf("expected 2 agents, got %d", len(list.Agents))
	}
	if list.Agents[0].Id != "agent-online" || list.Agents[0].Status != pbt.AgentStatus_AGENT_STATUS_CONNECTED || list.Agents[0].Alias != "db-override" || list.Agents[0].Hostname != "host-online" {
		t.Errorf("unexpected first agent: %+v", list.Agents[0])
	}
	if list.Agents[1].Id != "agent-offline" || list.Agents[1].Status != pbt.AgentStatus_AGENT_STATUS_DISCONNECTED || list.Agents[1].Alias != "offline-box" || list.Agents[1].Hostname != "host-offline" {
		t.Errorf("unexpected second agent: %+v", list.Agents[1])
	}
	if list.Agents[1].LastSeen == nil || !list.Agents[1].LastSeen.AsTime().Equal(tOffline) {
		t.Errorf("expected offline last_seen %v, got %v", tOffline, list.Agents[1].LastSeen)
	}
}

func TestPatchAgentAliasAndClearRevertsToAgentAlias(t *testing.T) {
	reg := &registry.AgentRegistry{}
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	reg.Add(&session.AgentSession{ID: "agent-1"}, "workstation", "from-config", now)

	store := &testMetricStore{
		agents: map[string]dbstore.AgentRecord{
			"agent-1": {
				ID:         "agent-1",
				Hostname:   "workstation",
				AgentAlias: "from-config",
				FirstSeen:  now,
				LastSeen:   now,
			},
		},
	}

	server := NewHTTPServer(reg, nil, hub.New(eventbus.New(), nil), nil, analysis.New(false, "", time.Second, 100), []string{"http://localhost:5173"})
	server.store = store

	// 1. Set a server override alias
	res := httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodPatch, "/api/agents/agent-1", strings.NewReader(`{"alias":"  lab-gpu  "}`)))
	if res.Code != http.StatusOK {
		t.Fatalf("set alias status %d: %s", res.Code, res.Body.String())
	}
	var updated pbt.Agent
	if err := protojson.Unmarshal(res.Body.Bytes(), &updated); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if updated.Alias != "lab-gpu" || updated.Hostname != "workstation" || updated.Status != pbt.AgentStatus_AGENT_STATUS_CONNECTED {
		t.Fatalf("unexpected updated agent: %+v", &updated)
	}

	// 2. Clearing alias reverts to agent-reported alias
	res = httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodPatch, "/api/agents/agent-1", strings.NewReader(`{"alias":""}`)))
	if res.Code != http.StatusOK {
		t.Fatalf("clear alias status %d: %s", res.Code, res.Body.String())
	}
	updated.Reset()
	if err := protojson.Unmarshal(res.Body.Bytes(), &updated); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if updated.Alias != "from-config" {
		t.Fatalf("expected revert to 'from-config', got %q", updated.Alias)
	}

	// 3. Invalid payloads rejected with 400
	for _, body := range []string{
		`{}`,
		`{"alias":123}`,
		`{"alias":"bad\nname"}`,
		`{"alias":"` + strings.Repeat("a", 65) + `"}`,
	} {
		res = httptest.NewRecorder()
		server.ServeHTTP(res, httptest.NewRequest(http.MethodPatch, "/api/agents/agent-1", strings.NewReader(body)))
		if res.Code != http.StatusBadRequest {
			t.Errorf("body %s: got %d, want 400", body, res.Code)
		}
	}

	// 4. Unknown agent returns 404
	res = httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodPatch, "/api/agents/unknown", strings.NewReader(`{"alias":"foo"}`)))
	if res.Code != http.StatusNotFound {
		t.Errorf("unknown agent: got %d, want 404", res.Code)
	}

	// 5. CORS preflight permits PATCH
	preflight := httptest.NewRequest(http.MethodOptions, "/api/agents/agent-1", nil)
	preflight.Header.Set("Origin", "http://localhost:5173")
	res = httptest.NewRecorder()
	server.ServeHTTP(res, preflight)
	if res.Code != http.StatusNoContent {
		t.Fatalf("preflight status %d, want 204", res.Code)
	}
	if !strings.Contains(res.Header().Get("Access-Control-Allow-Methods"), "PATCH") {
		t.Errorf("expected PATCH in Access-Control-Allow-Methods, got %q", res.Header().Get("Access-Control-Allow-Methods"))
	}
}

func TestPatchAgentAliasInMemoryFallbackWhenDBDisabled(t *testing.T) {
	reg := &registry.AgentRegistry{}
	now := time.Now().UTC()
	sess := &session.AgentSession{ID: "agent-mem"}
	reg.Add(sess, "mem-host", "", now)
	reg.Remove(sess, now.Add(time.Minute))

	server := NewHTTPServer(reg, nil, hub.New(eventbus.New(), nil), nil, analysis.New(false, "", time.Second, 100), nil)

	res := httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodPatch, "/api/agents/agent-mem", strings.NewReader(`{"alias":"offline-alias"}`)))
	if res.Code != http.StatusOK {
		t.Fatalf("status %d: %s", res.Code, res.Body.String())
	}

	var updated pbt.Agent
	if err := protojson.Unmarshal(res.Body.Bytes(), &updated); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if updated.Alias != "offline-alias" || updated.Status != pbt.AgentStatus_AGENT_STATUS_DISCONNECTED {
		t.Fatalf("unexpected updated offline agent: %+v", &updated)
	}
}

func TestAgentMetricsPerSeriesLimitQueryParam(t *testing.T) {
	store := &testMetricStore{}
	server := NewHTTPServer(nil, nil, hub.New(eventbus.New(), nil), nil, analysis.New(false, "", time.Second, 100), nil)
	server.store = store

	res := httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/api/agents/agent-1/metrics?per_series_limit=60&newest=true", nil))
	if res.Code != http.StatusOK {
		t.Fatalf("status %d: %s", res.Code, res.Body.String())
	}
	if store.query.PerSeriesLimit != 60 || store.query.Limit != 0 || !store.query.Newest {
		t.Errorf("unexpected query opts: %+v", store.query)
	}

	for _, bad := range []string{"0", "-5", "abc", "501"} {
		badRes := httptest.NewRecorder()
		server.ServeHTTP(badRes, httptest.NewRequest(http.MethodGet, "/api/agents/agent-1/metrics?per_series_limit="+bad, nil))
		if badRes.Code != http.StatusBadRequest {
			t.Errorf("per_series_limit=%s: expected 400, got %d", bad, badRes.Code)
		}
	}
}

func TestListAgentsMergesFreshRegistryAliasOverStaleDB(t *testing.T) {
	reg := &registry.AgentRegistry{}
	tOld := time.Date(2026, 2, 1, 10, 0, 0, 0, time.UTC)
	tNew := tOld.Add(5 * time.Minute)
	dbOverride := "pinned-user-alias"

	// Simulate UpsertAgent failing on reconnect so DB still holds old agent_alias/last_seen.
	reg.Add(&session.AgentSession{ID: "agent-renamed"}, "host-1", "fresh-alias", tNew)
	reg.Add(&session.AgentSession{ID: "agent-cleared"}, "host-2", "", tNew)
	reg.Add(&session.AgentSession{ID: "agent-overridden"}, "host-3", "new-agent-alias", tNew)

	store := &testMetricStore{
		agents: map[string]dbstore.AgentRecord{
			"agent-renamed": {
				ID:         "agent-renamed",
				Hostname:   "host-1",
				AgentAlias: "stale-alias",
				FirstSeen:  tOld,
				LastSeen:   tOld,
			},
			"agent-cleared": {
				ID:         "agent-cleared",
				Hostname:   "host-2",
				AgentAlias: "stale-alias",
				FirstSeen:  tOld,
				LastSeen:   tOld,
			},
			"agent-overridden": {
				ID:         "agent-overridden",
				Hostname:   "host-3",
				AgentAlias: "stale-alias",
				UserAlias:  &dbOverride,
				FirstSeen:  tOld,
				LastSeen:   tOld,
			},
		},
	}

	server := NewHTTPServer(reg, nil, hub.New(eventbus.New(), nil), nil, analysis.New(false, "", time.Second, 100), nil)
	server.store = store

	res := httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/api/agents", nil))
	if res.Code != http.StatusOK {
		t.Fatalf("got status %d: %s", res.Code, res.Body.String())
	}

	var list pbt.ListAgentsResponse
	if err := protojson.Unmarshal(res.Body.Bytes(), &list); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}

	byID := make(map[string]*pbt.Agent, len(list.Agents))
	for _, a := range list.Agents {
		byID[a.Id] = a
	}

	if got := byID["agent-renamed"].GetAlias(); got != "fresh-alias" {
		t.Errorf("agent-renamed alias = %q, want %q", got, "fresh-alias")
	}
	if got := byID["agent-cleared"].GetAlias(); got != "" {
		t.Errorf("agent-cleared alias = %q, want empty", got)
	}
	if got := byID["agent-overridden"].GetAlias(); got != dbOverride {
		t.Errorf("agent-overridden alias = %q, want %q", got, dbOverride)
	}
}
