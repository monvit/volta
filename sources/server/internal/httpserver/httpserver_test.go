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
	commandrouter "github.com/monvit/volta/server/internal/commandRouter"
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
	series []dbstore.SeriesKey
	query  dbstore.QueryOptions
	agents map[string]dbstore.AgentRecord
}

func (s *testMetricStore) Query(_ context.Context, query dbstore.QueryOptions) ([]dbstore.Point, error) {
	s.query = query
	return s.points, nil
}

func (s *testMetricStore) ListSeries(_ context.Context, agentID string, from, to time.Time) ([]dbstore.SeriesKey, error) {
	s.query.AgentID, s.query.From, s.query.To = agentID, from, to
	return s.series, nil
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
	rec := s.agents[id]
	rec.ID, rec.Hostname, rec.AgentAlias, rec.LastSeen = id, hostname, agentAlias, seenAt
	if rec.FirstSeen.IsZero() {
		rec.FirstSeen = seenAt
	}
	s.agents[id] = rec
	return rec, nil
}

func (s *testMetricStore) GetAgentsByIDs(_ context.Context, ids []string) (map[string]dbstore.AgentRecord, error) {
	out := make(map[string]dbstore.AgentRecord, len(ids))
	for _, id := range ids {
		if rec, ok := s.agents[id]; ok {
			out[id] = rec
		}
	}
	return out, nil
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

			const agentID = "11111111-1111-1111-1111-111111111111"
			store := &testMetricStore{points: []dbstore.Point{
				{TS: time.Unix(1, 0), MetricType: int16(pbt.MetricType_METRIC_TYPE_CPU_UTILIZATION), Value: 42},
				{TS: time.Unix(2, 0), MetricType: int16(pbt.MetricType_METRIC_TYPE_CPU_TEMPERATURE), Value: 55},
			}}
			server := NewHTTPServer(nil, nil, hub.New(eventbus.New(), nil), nil, analysis.New(true, sidecar.URL, time.Second, 100), nil)
			server.store = store
			request := httptest.NewRequest(http.MethodPost, "/api/agents/"+agentID+"/"+route, strings.NewReader(`{"metric_types":[103],"sma_period":3,"ema_period":5}`))
			response := httptest.NewRecorder()
			server.ServeHTTP(response, request)

			if response.Code != http.StatusOK {
				t.Fatalf("status %d: %s", response.Code, response.Body)
			}
			if store.query.AgentID != agentID || store.query.Limit != 100 || !store.query.Newest {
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
	const agentID = "11111111-1111-1111-1111-111111111111"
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
			server.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/agents/"+agentID+"/"+route, strings.NewReader(body)))
			if response.Code != http.StatusBadRequest {
				t.Errorf("%s %s: got %d, want 400", route, body, response.Code)
			}
		}
		badID := httptest.NewRecorder()
		server.ServeHTTP(badID, httptest.NewRequest(http.MethodPost, "/api/agents/not-a-uuid/"+route, strings.NewReader(`{}`)))
		if badID.Code != http.StatusBadRequest {
			t.Errorf("%s bad uuid: got %d, want 400", route, badID.Code)
		}
	}
}

func TestAnalyzeRejectsPairWithoutSeriesKey(t *testing.T) {
	const agentID = "11111111-1111-1111-1111-111111111111"
	server := NewHTTPServer(nil, nil, hub.New(eventbus.New(), nil), nil, analysis.New(true, "http://localhost:8000", time.Second, 10), nil)
	server.store = &testMetricStore{}
	response := httptest.NewRecorder()
	server.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/agents/"+agentID+"/analyze", strings.NewReader(`{"pairs":[["cpu","power"]]}`)))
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

func TestHandleAgentMetricsForwardsDeviceID(t *testing.T) {
	const agentID = "11111111-1111-1111-1111-111111111111"
	store := &testMetricStore{}
	server := NewHTTPServer(nil, nil, hub.New(eventbus.New(), nil), nil, analysis.New(false, "", time.Second, 100), nil)
	server.store = store

	req := httptest.NewRequest(http.MethodGet, "/api/agents/"+agentID+"/metrics?metric_type=200&device_id=gpu:0000:02:00.0&limit=500", nil)
	res := httptest.NewRecorder()
	server.ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("status %d: %s", res.Code, res.Body)
	}
	if store.query.DeviceID == nil || *store.query.DeviceID != "gpu:0000:02:00.0" {
		t.Fatalf("unexpected device_id query: %+v", store.query.DeviceID)
	}
}

func TestAnalysisFiltersByDeviceID(t *testing.T) {
	var received analysis.Request
	sidecar := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := json.NewDecoder(r.Body).Decode(&received); err != nil {
			t.Fatalf("decode: %v", err)
		}
		_, _ = w.Write([]byte(`{"source":"database"}`))
	}))
	defer sidecar.Close()

	gpu0 := "gpu:0000:01:00.0"
	gpu1 := "gpu:0000:02:00.0"
	store := &testMetricStore{points: []dbstore.Point{
		{TS: time.Unix(1, 0), MetricType: int16(pbt.MetricType_METRIC_TYPE_GPU_POWER), DeviceID: &gpu0, Value: 150},
		{TS: time.Unix(2, 0), MetricType: int16(pbt.MetricType_METRIC_TYPE_GPU_POWER), DeviceID: &gpu1, Value: 220},
	}}
	server := NewHTTPServer(nil, nil, hub.New(eventbus.New(), nil), nil, analysis.New(true, sidecar.URL, time.Second, 100), nil)
	server.store = store

	req := httptest.NewRequest(http.MethodPost, "/api/agents/11111111-1111-1111-1111-111111111111/analyze", strings.NewReader(`{"metric_types":[200],"device_id":"gpu:0000:02:00.0"}`))
	res := httptest.NewRecorder()
	server.ServeHTTP(res, req)

	if res.Code != http.StatusOK {
		t.Fatalf("status %d: %s", res.Code, res.Body)
	}
	if store.query.DeviceID == nil || *store.query.DeviceID != gpu1 {
		t.Fatalf("unexpected device_id in query: %+v", store.query.DeviceID)
	}
	if len(received.Points) != 1 || received.Points[0].DeviceID != gpu1 || received.Points[0].Value != 220 {
		t.Fatalf("unexpected forwarded points: %+v", received.Points)
	}
}

func TestListAgentsMergesConnectedAndOfflineFromDB(t *testing.T) {
	reg := &registry.AgentRegistry{}
	tOnline := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	tOffline := time.Date(2026, 2, 1, 10, 0, 0, 0, time.UTC)
	override := "db-override"

	reg.Add(&session.AgentSession{ID: "agent-online", Hostname: "host-online", AgentAlias: "agent-name"})
	reg.Add(&session.AgentSession{ID: "agent-live-only", Hostname: "host-live", AgentAlias: "live-box"})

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
	if len(list.Agents) != 3 {
		t.Fatalf("expected 3 agents, got %d", len(list.Agents))
	}
	if list.Agents[0].Id != "agent-online" || list.Agents[0].Status != pbt.AgentStatus_AGENT_STATUS_CONNECTED || list.Agents[0].Alias != "db-override" || list.Agents[0].Hostname != "host-online" {
		t.Errorf("unexpected first agent: %+v", list.Agents[0])
	}
	if list.Agents[1].Id != "agent-live-only" || list.Agents[1].Status != pbt.AgentStatus_AGENT_STATUS_CONNECTED || list.Agents[1].Alias != "live-box" || list.Agents[1].Hostname != "host-live" {
		t.Errorf("unexpected second agent: %+v", list.Agents[1])
	}
	if list.Agents[2].Id != "agent-offline" || list.Agents[2].Status != pbt.AgentStatus_AGENT_STATUS_DISCONNECTED || list.Agents[2].Alias != "offline-box" || list.Agents[2].Hostname != "host-offline" {
		t.Errorf("unexpected third agent: %+v", list.Agents[2])
	}
	if list.Agents[2].LastSeen == nil || !list.Agents[2].LastSeen.AsTime().Equal(tOffline) {
		t.Errorf("expected offline last_seen %v, got %v", tOffline, list.Agents[2].LastSeen)
	}
}

func TestPatchAgentAliasOfflineStatusAndValidation(t *testing.T) {
	reg := &registry.AgentRegistry{}
	sess := &session.AgentSession{ID: "agent-1", Hostname: "workstation", AgentAlias: "from-config"}
	reg.Add(sess)
	store := &testMetricStore{
		agents: map[string]dbstore.AgentRecord{
			"agent-1": {ID: "agent-1", Hostname: "workstation", AgentAlias: "from-config"},
		},
	}

	server := NewHTTPServer(reg, nil, hub.New(eventbus.New(), nil), nil, analysis.New(false, "", time.Second, 100), []string{"http://localhost:5173"})
	server.store = store

	patchAgent := func(id, body string) *pbt.Agent {
		t.Helper()
		res := httptest.NewRecorder()
		server.ServeHTTP(res, httptest.NewRequest(http.MethodPatch, "/api/agents/"+id, strings.NewReader(body)))
		if res.Code != http.StatusOK {
			t.Fatalf("PATCH %s (%s): status %d: %s", id, body, res.Code, res.Body.String())
		}
		var out pbt.Agent
		if err := protojson.Unmarshal(res.Body.Bytes(), &out); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		return &out
	}

	// 1. Set a server override alias on connected agent.
	updated := patchAgent("agent-1", `{"alias":"  lab-gpu  "}`)
	if updated.Alias != "lab-gpu" || updated.Hostname != "workstation" || updated.Status != pbt.AgentStatus_AGENT_STATUS_CONNECTED {
		t.Fatalf("unexpected updated agent: %+v", updated)
	}

	// 2. Clearing via "" or null reverts to agent-reported alias.
	for _, clearBody := range []string{`{"alias":""}`, `{"alias":null}`} {
		override := "lab-gpu"
		_, _ = store.SetAgentUserAlias(context.Background(), "agent-1", &override)
		if got := patchAgent("agent-1", clearBody); got.Alias != "from-config" {
			t.Fatalf("clear (%s): expected revert to 'from-config', got %q", clearBody, got.Alias)
		}
	}

	// 3. Disconnected persisted agent returns 200 with AGENT_STATUS_DISCONNECTED.
	reg.Remove(sess)
	offline := patchAgent("agent-1", `{"alias":"offline-label"}`)
	if offline.Alias != "offline-label" || offline.Status != pbt.AgentStatus_AGENT_STATUS_DISCONNECTED {
		t.Fatalf("unexpected offline patch response: %+v", offline)
	}

	// 4. Invalid payloads rejected with 400; unknown agent returns 404.
	for _, body := range []string{`{}`, `{"alias":123}`, `{"alias":"bad\nname"}`} {
		res := httptest.NewRecorder()
		server.ServeHTTP(res, httptest.NewRequest(http.MethodPatch, "/api/agents/agent-1", strings.NewReader(body)))
		if res.Code != http.StatusBadRequest {
			t.Errorf("body %s: got %d, want 400", body, res.Code)
		}
	}
	res := httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodPatch, "/api/agents/unknown", strings.NewReader(`{"alias":"foo"}`)))
	if res.Code != http.StatusNotFound {
		t.Errorf("unknown agent: got %d, want 404", res.Code)
	}

	// 5. CORS preflight permits PATCH.
	preflight := httptest.NewRequest(http.MethodOptions, "/api/agents/agent-1", nil)
	preflight.Header.Set("Origin", "http://localhost:5173")
	res = httptest.NewRecorder()
	server.ServeHTTP(res, preflight)
	if res.Code != http.StatusNoContent || !strings.Contains(res.Header().Get("Access-Control-Allow-Methods"), "PATCH") {
		t.Fatalf("unexpected preflight: status=%d allow=%q", res.Code, res.Header().Get("Access-Control-Allow-Methods"))
	}

	// 6. Live agent missing from DB recovers via UpsertAgent.
	reg.Add(&session.AgentSession{ID: "agent-recovered", Hostname: "fresh-host", AgentAlias: "fresh"})
	recovered := patchAgent("agent-recovered", `{"alias":"pinned"}`)
	if recovered.Alias != "pinned" || recovered.Hostname != "fresh-host" || recovered.Status != pbt.AgentStatus_AGENT_STATUS_CONNECTED {
		t.Fatalf("unexpected recovered agent: %+v", recovered)
	}

	// 7. Database disabled returns 503.
	server.store = nil
	res = httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodPatch, "/api/agents/agent-1", strings.NewReader(`{"alias":"foo"}`)))
	if res.Code != http.StatusServiceUnavailable {
		t.Errorf("db disabled: got %d, want 503", res.Code)
	}
}

func TestAgentMetricsPerSeriesLimitQueryParam(t *testing.T) {
	const agentID = "11111111-1111-1111-1111-111111111111"
	store := &testMetricStore{}
	server := NewHTTPServer(nil, nil, hub.New(eventbus.New(), nil), nil, analysis.New(false, "", time.Second, 100), nil)
	server.store = store

	res := httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/api/agents/"+agentID+"/metrics?per_series_limit=60", nil))
	if res.Code != http.StatusOK {
		t.Fatalf("status %d: %s", res.Code, res.Body.String())
	}
	if store.query.PerSeriesLimit != 60 || store.query.Limit != 0 || !store.query.Newest {
		t.Errorf("unexpected query opts: %+v", store.query)
	}
	if got := strings.TrimSpace(res.Body.String()); got != `{"points":[]}` {
		t.Errorf("expected empty array JSON, got %q", got)
	}

	// Only `to` specified in the past must default `from` to `to - 1h`.
	toOnly := httptest.NewRecorder()
	server.ServeHTTP(toOnly, httptest.NewRequest(http.MethodGet, "/api/agents/"+agentID+"/metrics?to=2025-01-01T12:00:00Z", nil))
	if toOnly.Code != http.StatusOK {
		t.Fatalf("to-only: status %d: %s", toOnly.Code, toOnly.Body.String())
	}
	wantTo := time.Date(2025, 1, 1, 12, 0, 0, 0, time.UTC)
	if !store.query.To.Equal(wantTo) || !store.query.From.Equal(wantTo.Add(-time.Hour)) {
		t.Errorf("unexpected to-only range: from=%v to=%v", store.query.From, store.query.To)
	}

	for _, bad := range []string{
		"/api/agents/not-a-uuid/metrics",
		"/api/agents/" + agentID + "/metrics?from=2025-01-01T13:00:00Z&to=2025-01-01T12:00:00Z",
		"/api/agents/" + agentID + "/metrics?per_series_limit=60&newest=false",
		"/api/agents/" + agentID + "/metrics?per_series_limit=0",
		"/api/agents/" + agentID + "/metrics?per_series_limit=-5",
		"/api/agents/" + agentID + "/metrics?per_series_limit=abc",
		"/api/agents/" + agentID + "/metrics?per_series_limit=501",
	} {
		badRes := httptest.NewRecorder()
		server.ServeHTTP(badRes, httptest.NewRequest(http.MethodGet, bad, nil))
		if badRes.Code != http.StatusBadRequest {
			t.Errorf("%s: expected 400, got %d", bad, badRes.Code)
		}
	}
}

func TestHandleStreamDataStatusCodes(t *testing.T) {
	const offlineID = "11111111-1111-1111-1111-111111111111"
	const unknownID = "22222222-2222-2222-2222-222222222222"

	reg := &registry.AgentRegistry{}
	router := commandrouter.New(reg)
	store := &testMetricStore{
		agents: map[string]dbstore.AgentRecord{
			offlineID: {ID: offlineID, Hostname: "offline-host"},
		},
	}

	server := NewHTTPServer(reg, router, hub.New(eventbus.New(), nil), nil, analysis.New(false, "", time.Second, 100), nil)
	server.store = store

	// Known offline agent -> 503.
	res := httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodPost, "/api/agents/"+offlineID+"/stream", nil))
	if res.Code != http.StatusServiceUnavailable {
		t.Fatalf("offline agent: got %d, want 503", res.Code)
	}

	// Unknown agent -> 404.
	res = httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodPost, "/api/agents/"+unknownID+"/stream", nil))
	if res.Code != http.StatusNotFound {
		t.Fatalf("unknown agent: got %d, want 404", res.Code)
	}

	// Store disabled -> 404 when not in registry.
	server.store = nil
	res = httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodPost, "/api/agents/"+offlineID+"/stream", nil))
	if res.Code != http.StatusNotFound {
		t.Fatalf("store disabled: got %d, want 404", res.Code)
	}
}

func TestHandleAgentSeries(t *testing.T) {
	const agentID = "11111111-1111-1111-1111-111111111111"
	gpu := "gpu:0000:01:00.0"
	store := &testMetricStore{}
	server := NewHTTPServer(nil, nil, hub.New(eventbus.New(), nil), nil, analysis.New(false, "", time.Second, 100), nil)
	server.store = store

	// Empty series serializes as [] instead of null.
	res := httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/api/agents/"+agentID+"/series", nil))
	if res.Code != http.StatusOK || strings.TrimSpace(res.Body.String()) != `{"series":[]}` {
		t.Fatalf("empty series: status=%d body=%q", res.Code, res.Body.String())
	}

	// Non-empty series omits device_id for system metrics and includes it for devices.
	store.series = []dbstore.SeriesKey{
		{MetricType: 103},
		{MetricType: 201, DeviceID: &gpu},
	}
	res = httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/api/agents/"+agentID+"/series?from=2025-01-01T11:00:00Z&to=2025-01-01T12:00:00Z", nil))
	if res.Code != http.StatusOK || strings.TrimSpace(res.Body.String()) != `{"series":[{"metric_type":103},{"metric_type":201,"device_id":"gpu:0000:01:00.0"}]}` {
		t.Fatalf("series payload: status=%d body=%q", res.Code, res.Body.String())
	}
	wantFrom := time.Date(2025, 1, 1, 11, 0, 0, 0, time.UTC)
	wantTo := time.Date(2025, 1, 1, 12, 0, 0, 0, time.UTC)
	if store.query.AgentID != agentID || !store.query.From.Equal(wantFrom) || !store.query.To.Equal(wantTo) {
		t.Fatalf("series query forwarded %+v", store.query)
	}

	// Invalid UUID and inverted range return 400.
	for _, bad := range []string{
		"/api/agents/not-a-uuid/series",
		"/api/agents/" + agentID + "/series?from=2025-01-01T13:00:00Z&to=2025-01-01T12:00:00Z",
	} {
		badRes := httptest.NewRecorder()
		server.ServeHTTP(badRes, httptest.NewRequest(http.MethodGet, bad, nil))
		if badRes.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d, want 400", bad, badRes.Code)
		}
	}

	// Store disabled returns 503.
	server.store = nil
	res = httptest.NewRecorder()
	server.ServeHTTP(res, httptest.NewRequest(http.MethodGet, "/api/agents/"+agentID+"/series", nil))
	if res.Code != http.StatusServiceUnavailable {
		t.Fatalf("store disabled: got %d, want 503", res.Code)
	}
}
