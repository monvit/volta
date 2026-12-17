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
	pbt "github.com/monvit/volta/server/pb/types"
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
}

func (s *testMetricStore) Query(_ context.Context, query dbstore.QueryOptions) ([]dbstore.Point, error) {
	s.query = query
	return s.points, nil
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

func TestHandleAgentMetricsForwardsDeviceID(t *testing.T) {
	store := &testMetricStore{}
	server := NewHTTPServer(nil, nil, hub.New(eventbus.New(), nil), nil, analysis.New(false, "", time.Second, 100), nil)
	server.store = store

	req := httptest.NewRequest(http.MethodGet, "/api/agents/agent-1/metrics?metric_type=200&device_id=gpu:0000:02:00.0&limit=500", nil)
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

	req := httptest.NewRequest(http.MethodPost, "/api/agents/agent-1/analyze", strings.NewReader(`{"metric_types":[200],"device_id":"gpu:0000:02:00.0"}`))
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
