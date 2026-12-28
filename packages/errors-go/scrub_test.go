package errorsgo

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

type scrubCases struct {
	Text []struct {
		Name   string `json:"name"`
		Input  string `json:"input"`
		Output string `json:"output"`
	} `json:"text"`
	Keys struct {
		Secret []string `json:"secret"`
		Plain  []string `json:"plain"`
	} `json:"keys"`
}

func readScrubCases(t *testing.T) scrubCases {
	t.Helper()
	data, err := os.ReadFile("../bugsink-config/contracts/scrub-cases.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases scrubCases
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	if len(cases.Text) == 0 || len(cases.Keys.Secret) == 0 || len(cases.Keys.Plain) == 0 {
		t.Fatal("the shared cases are empty")
	}
	return cases
}

func TestSharedScrubCases(t *testing.T) {
	cases := readScrubCases(t)
	for _, tc := range cases.Text {
		t.Run(tc.Name, func(t *testing.T) {
			if got := ScrubText(tc.Input); got != tc.Output {
				t.Errorf("got %q, want %q", got, tc.Output)
			}
			if got := ScrubText(tc.Output); got != tc.Output {
				t.Errorf("not stable: %q became %q", tc.Output, got)
			}
		})
	}
	for _, key := range cases.Keys.Secret {
		if !IsSecretKey(key) {
			t.Errorf("%s should be a secret key", key)
		}
	}
	for _, key := range cases.Keys.Plain {
		if IsSecretKey(key) {
			t.Errorf("%s should be an ordinary key", key)
		}
	}
}

func TestScrubAssignmentsScansHostileTextOnce(t *testing.T) {
	for _, part := range []string{"a=", "a", `password=\"`, "token:"} {
		if scrubAssignments(strings.Repeat(part, 200_000/len(part))) == "" {
			t.Errorf("%q vanished", part)
		}
	}
}

func TestScrubTextCutsLongTextBetweenCharacters(t *testing.T) {
	got := ScrubText(strings.Repeat("€", 5000))
	if !strings.HasSuffix(got, "€… [truncated]") || len(got) > maxTextBytes+20 {
		t.Fatalf("unexpected cut: %d bytes ending %q", len(got), got[len(got)-24:])
	}
}
