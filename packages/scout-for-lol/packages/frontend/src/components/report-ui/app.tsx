import { useEffect, useId, useRef, useState } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { z } from "zod";
import {
  getExampleMatch,
  RiotMatchIdSchema,
  type AnyMatch,
  type RiotMatchId,
} from "@scout-for-lol/data/index.ts";
// Import from browser-safe entry point to avoid satori/resvg dependencies
import { Report } from "@scout-for-lol/report/html/report.tsx";
import { ArenaReport } from "@scout-for-lol/report/html/arena/report.tsx";
const MatchTypeSchema = z.enum(["ranked", "unranked", "aram", "arena"]);
type MatchType = z.infer<typeof MatchTypeSchema>;

const ViewModeSchema = z.enum(["match-viewer"]);
type ViewMode = z.infer<typeof ViewModeSchema>;

const MATCH_TYPES: { value: MatchType; label: string }[] = [
  { value: "ranked", label: "Ranked Match (Solo)" },
  { value: "unranked", label: "Unranked Match" },
  { value: "aram", label: "ARAM Match" },
  { value: "arena", label: "Arena Match" },
];

// Common form field styles
const formLabelStyle: React.CSSProperties = {
  display: "block",
  marginBottom: "5px",
  fontWeight: "bold",
};

const formInputStyle: React.CSSProperties = {
  width: "100%",
  padding: "8px",
  borderRadius: "4px",
  border: "1px solid var(--scout-color-border)",
  color: "var(--scout-color-text)",
  backgroundColor: "var(--scout-color-surface)",
  boxSizing: "border-box",
};

function MatchReportRenderer({ match }: { match: AnyMatch }): React.ReactNode {
  return match.queueType === "arena" ? (
    <ArenaReport match={match} />
  ) : (
    <Report match={match} />
  );
}

export function App() {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <ReportApp />
    </QueryClientProvider>
  );
}

function ReportApp() {
  const getInitialViewMode = (): ViewMode => {
    const params = new URLSearchParams(globalThis.location.search);
    const view = params.get("view");
    const result = ViewModeSchema.safeParse(view);
    return result.success ? result.data : "match-viewer";
  };

  const getInitialMatchType = (): MatchType => {
    const params = new URLSearchParams(globalThis.location.search);
    const queryType = params.get("type");
    const result = MatchTypeSchema.safeParse(queryType);
    return result.success ? result.data : "ranked";
  };

  const [viewMode, setViewMode] = useState<ViewMode>(getInitialViewMode());
  const [matchType, setMatchType] = useState<MatchType>(getInitialMatchType());
  const [matchId, setMatchId] = useState("");
  const [region, setRegion] = useState("na1");
  const [apiToken, setApiToken] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const requestId = useId();
  const request = useRef<{
    matchId: RiotMatchId;
    region: string;
    apiToken: string;
  }>(null);
  const matchQuery = useQuery({
    queryKey: ["report-ui", "riot-match", requestId],
    enabled: false,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const input = request.current;
      if (input === null)
        throw new Error("A match lookup must be submitted first.");
      const { fetchMatchFromRiot } = await import("../../lib/report-ui/api.ts");
      return fetchMatchFromRiot(
        input.matchId,
        input.region,
        input.apiToken,
        signal,
      );
    },
  });
  const matchValue = Loaded.fromQuery(matchQuery);
  const isLoading = matchValue.fetching || matchQuery.isPaused;

  const exampleMatch = getExampleMatch(matchType);

  // Update URL when view mode or match type changes - this is a side effect that must happen after render

  useEffect(() => {
    const params = new URLSearchParams(globalThis.location.search);
    params.set("view", viewMode);
    params.set("type", matchType);
    globalThis.history.replaceState(null, "", `?${params.toString()}`);
  }, [viewMode, matchType]);

  useEffect(() => {
    localStorage.removeItem("riot-api-token");
  }, []);

  const handleFetchMatch = async () => {
    if (!matchId || !apiToken) {
      setValidationError("Please enter both match ID and API token");
      return;
    }
    const parsed = RiotMatchIdSchema.safeParse(matchId.trim());
    if (!parsed.success) {
      setValidationError("Enter a match ID such as NA1_1234567890.");
      return;
    }
    if (request.current !== null) return;
    setSubmitted(true);
    setValidationError(null);
    request.current = { matchId: parsed.data, region, apiToken };
    try {
      await matchQuery.refetch();
    } finally {
      request.current = null;
    }
  };

  return (
    <div
      style={{
        minHeight: "100vh",
        color: "var(--scout-color-text)",
        backgroundColor: "var(--scout-color-canvas)",
      }}
    >
      {/* Header with tabs */}
      <div
        style={{
          backgroundColor: "var(--scout-color-surface)",
          borderBottom: "2px solid var(--scout-color-border)",
          padding: "0 20px",
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            maxWidth: "1400px",
            margin: "0 auto",
          }}
        >
          <h1
            style={{
              fontSize: "20px",
              fontWeight: 700,
              color: "var(--scout-color-text)",
              margin: "16px 0",
            }}
          >
            Scout for LoL - Report UI
          </h1>
          <div style={{ display: "flex", gap: "4px" }}>
            <button
              onClick={() => {
                setViewMode("match-viewer");
              }}
              style={{
                padding: "12px 20px",
                backgroundColor: "var(--scout-color-primary)",
                color: "var(--scout-color-primary-text)",
                border: "none",
                borderBottom: "2px solid var(--scout-color-primary)",
                cursor: "pointer",
                fontSize: "14px",
                fontWeight: 600,
                transition: "all 0.2s ease",
              }}
            >
              Match Viewer
            </button>
          </div>
        </div>
      </div>

      {/* Content area */}
      <div style={{ padding: "20px", maxWidth: "1400px", margin: "0 auto" }}>
        <h2 style={{ marginBottom: "8px" }}>Match Viewer</h2>
        <p
          style={{
            color: "var(--scout-color-text-muted)",
            marginBottom: "24px",
          }}
        >
          Browser-compatible report viewer for Scout for LoL
        </p>

        {/* Example Match Selector */}
        <div style={{ marginBottom: "20px" }}>
          <label
            htmlFor="match-type"
            style={{ marginRight: "10px", fontWeight: "bold" }}
          >
            Example Match Type:
          </label>
          <select
            id="match-type"
            value={matchType}
            onChange={(e) => {
              const result = MatchTypeSchema.safeParse(e.target.value);
              if (result.success) {
                setMatchType(result.data);
              }
            }}
            style={{
              padding: "8px 12px",
              fontSize: "14px",
              borderRadius: "4px",
              border: "1px solid var(--scout-color-border)",
              cursor: "pointer",
            }}
          >
            {MATCH_TYPES.map((type) => (
              <option key={type.value} value={type.value}>
                {type.label}
              </option>
            ))}
          </select>
        </div>

        {/* Riot API Match Fetcher */}
        <div
          style={{
            marginBottom: "20px",
            padding: "15px",
            borderRadius: "4px",
            backgroundColor: "var(--scout-color-surface-raised)",
            border: "1px solid var(--scout-color-border)",
          }}
        >
          <h3 style={{ marginTop: 0 }}>Fetch Real Match from Riot API</h3>
          <div style={{ marginBottom: "10px" }}>
            <label htmlFor="riot-api-token" style={formLabelStyle}>
              Riot API Token:
            </label>
            <input
              id="riot-api-token"
              type="password"
              disabled={isLoading}
              value={apiToken}
              onChange={(e) => {
                setApiToken(e.target.value);
              }}
              placeholder="Paste your API token here"
              style={{
                ...formInputStyle,
                marginBottom: "10px",
              }}
            />
            <small style={{ color: "var(--scout-color-text-muted)" }}>
              Get a token at{" "}
              <a
                href="https://developer.riotgames.com"
                target="_blank"
                rel="noreferrer"
              >
                developer.riotgames.com
              </a>
              .
            </small>
          </div>

          <div style={{ display: "flex", gap: "10px", marginBottom: "10px" }}>
            <div style={{ flex: 1 }}>
              <label htmlFor="match-id" style={formLabelStyle}>
                Match ID:
              </label>
              <input
                id="match-id"
                type="text"
                disabled={isLoading}
                value={matchId}
                onChange={(e) => {
                  setMatchId(e.target.value);
                }}
                placeholder="e.g., NA1_1234567890"
                style={formInputStyle}
              />
            </div>
            <div style={{ flex: 0.5 }}>
              <label htmlFor="region" style={formLabelStyle}>
                Region:
              </label>
              <select
                id="region"
                disabled={isLoading}
                value={region}
                onChange={(e) => {
                  setRegion(e.target.value);
                }}
                style={formInputStyle}
              >
                <option value="na1">NA1</option>
                <option value="euw1">EUW1</option>
                <option value="kr">KR</option>
                <option value="br1">BR1</option>
              </select>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              void handleFetchMatch();
            }}
            disabled={isLoading}
            style={{
              padding: "10px 20px",
              backgroundColor: isLoading
                ? "var(--scout-color-interactive-disabled)"
                : "var(--scout-color-primary)",
              color: "var(--scout-color-primary-text)",
              border: "none",
              borderRadius: "4px",
              cursor: isLoading ? "default" : "pointer",
              fontSize: "14px",
              fontWeight: "bold",
            }}
          >
            {isLoading ? "Loading..." : "Fetch Match"}
          </button>

          {validationError !== null && (
            <div
              role="alert"
              style={{
                marginTop: "10px",
                color: "var(--scout-color-danger)",
                fontSize: "14px",
              }}
            >
              {validationError}
            </div>
          )}
          {submitted && validationError === null && (
            <LoadingBlock
              values={{ match: isLoading ? Loaded.loading() : matchValue }}
              fallback={
                <p role="status">
                  {matchQuery.isPaused
                    ? "Waiting for a connection…"
                    : "Fetching match…"}
                </p>
              }
              renderError={(errors) => (
                <p role="alert" style={{ color: "var(--scout-color-danger)" }}>
                  {Loaded.messageOf(errors[0].error)}
                </p>
              )}
            >
              {() => (
                <p>
                  Riot returned match data. Parsing is unavailable in this
                  preview.
                </p>
              )}
            </LoadingBlock>
          )}
        </div>

        <section>
          <h2
            style={{
              fontSize: "14px",
              color: "var(--scout-color-text-muted)",
            }}
          >
            Preview
          </h2>
          <div
            style={{
              zoom: 0.6,
              transformOrigin: "top left",
              width: "fit-content",
              padding: "20px",
              maxWidth: "100vw",
            }}
          >
            <MatchReportRenderer match={exampleMatch} />
          </div>
        </section>
      </div>
    </div>
  );
}
