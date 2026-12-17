package alias

import (
	"errors"
	"strings"
	"testing"
)

func TestNormalize(t *testing.T) {
	cases := []struct {
		name    string
		in      string
		want    string
		wantErr bool
	}{
		{name: "empty", in: "", want: ""},
		{name: "whitespace only clears", in: "   \t  ", want: ""},
		{name: "trimmed ascii", in: "  gpu-node-01  ", want: "gpu-node-01"},
		{name: "internal spaces", in: "Lab GPU Box", want: "Lab GPU Box"},
		{name: "non ascii", in: "węzeł-obliczeniowy-1", wantErr: true},
		{name: "exact max length", in: strings.Repeat("a", MaxAliasLength), want: strings.Repeat("a", MaxAliasLength)},
		{name: "too long", in: strings.Repeat("a", MaxAliasLength+1), wantErr: true},
		{name: "control char newline", in: "node\n1", wantErr: true},
		{name: "non ascii whitespace", in: "\u00a0node-1\u00a0", wantErr: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := Normalize(tc.in)
			if tc.wantErr {
				if !errors.Is(err, ErrInvalidAlias) {
					t.Fatalf("expected ErrInvalidAlias, got err=%v value=%q", err, got)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got != tc.want {
				t.Errorf("got %q, want %q", got, tc.want)
			}
		})
	}
}

func TestSanitizeHostname(t *testing.T) {
	if got := SanitizeHostname("  worker-01.local\n "); got != "worker-01.local" {
		t.Errorf("got %q, want %q", got, "worker-01.local")
	}
	if got := SanitizeHostname("host\x00name\t1"); got != "hostname1" {
		t.Errorf("got %q, want %q", got, "hostname1")
	}
	if got := SanitizeHostname("węzeł-01"); got != "wze-01" {
		t.Errorf("got %q, want %q", got, "wze-01")
	}
	long := strings.Repeat("a", MaxHostnameLength+20)
	if got := SanitizeHostname(long); len(got) != MaxHostnameLength {
		t.Errorf("got len %d, want %d", len(got), MaxHostnameLength)
	}
}
