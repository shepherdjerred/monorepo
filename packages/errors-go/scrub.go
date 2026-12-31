package errorsgo

import (
	"regexp"
	"strings"
	"unicode/utf8"
)

// The policy is that of packages/errors-config/src/scrub.ts, and the cases in
// packages/errors-config/contracts/scrub-cases.json hold every language's copy
// to it.
const (
	redacted     = "[REDACTED]"
	maxTextBytes = 8192
)

type scrubRule struct {
	secret      *regexp.Regexp
	replacement string
}

var (
	secretKeyPattern = regexp.MustCompile(`(?i)(?:^|[_-])(?:authorization|cookies?|dsn)$|(?:(?:api|access|private|secret)[_-]?key|secret|password|passwd|token|credentials?|signature)$`)

	assignedName = regexp.MustCompile(`([\w-]+)((?:\\*["'])?)([ \t]{0,8}[:=][ \t]{0,8})`)
	openingQuote = regexp.MustCompile(`^\\*["']`)
	queryValue   = regexp.MustCompile(`^[^\s"'&#]+`)
	// An object or list is looked inside instead, and these words say nothing.
	plainValue = regexp.MustCompile(`^[^\s"',}{[\]\\][^\s"',}]*`)
	emptyValue = regexp.MustCompile(`^(?:null|undefined|true|false)\b`)

	scrubRules = []scrubRule{
		{regexp.MustCompile(`-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|\z)`), redacted},
		{regexp.MustCompile(`(?i)(?:https?://)?(?:canary\.|ptb\.)?discord(?:app)?\.com/api/webhooks/\d+/[\w-]+`), redacted},
		{regexp.MustCompile(`\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-)[\w-]{10,}`), redacted},
		{regexp.MustCompile(`\bsk-[\w-]{16,}`), redacted},
		{regexp.MustCompile(`\bAKIA[0-9A-Z]{16}\b`), redacted},
		{regexp.MustCompile(`\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+`), redacted},
		// A known scheme has one credential; any other value runs to the end of the line.
		{regexp.MustCompile(`(?i)\b((?:proxy-)?authorization(?:\\*["'])?\s*[:=]\s*(?:\\*["'])?)(?:((?:bearer|basic|token)\s+)[^\s"',}\\]+|[^\n\r"',}\\]+)`), "${1}${2}" + redacted},
		{regexp.MustCompile(`(?i)\b((?:set-)?cookie["']?:)[^\n\r]+`), "${1} " + redacted},
		{regexp.MustCompile(`\bBearer [\w.+/=-]+`), "Bearer " + redacted},
		// user:password@host
		{regexp.MustCompile(`://[^\s/@"'?#]+@`), "://" + redacted + "@"},
	}
)

// IsSecretKey reports whether a field with this name holds a credential.
func IsSecretKey(key string) bool {
	return secretKeyPattern.MatchString(key)
}

// ScrubText removes credentials from free text, keeps everything else, and cuts
// the text to 8 KiB.
func ScrubText(text string) string {
	if len(text) > maxTextBytes {
		end := maxTextBytes
		for end > 0 && !utf8.RuneStart(text[end]) {
			end--
		}
		text = text[:end] + "… [truncated]"
	}
	text = strings.ToValidUTF8(text, "\uFFFD")
	for _, rule := range scrubRules {
		text = rule.secret.ReplaceAllString(text, rule.replacement)
	}
	return scrubAssignments(text)
}

// scrubAssignments handles name=value, name: "value", "name":"value" and
// ?name=value. A plain name is passed over without its value, because the value
// can hold another assignment: error: PASSWORD=x.
func scrubAssignments(text string) string {
	var scrubbed strings.Builder
	copied := 0
	for from := 0; ; {
		found := assignedName.FindStringSubmatchIndex(text[from:])
		if found == nil {
			break
		}
		start := from + found[1]
		first := from + found[2]
		assignment := assignment{
			name:        text[first : from+found[3]],
			isQuoted:    found[4] != found[5],
			hasColon:    strings.Contains(text[from+found[6]:start], ":"),
			isParameter: first > 0 && (text[first-1] == '?' || text[first-1] == '&'),
		}
		from = start
		quote, length := assignment.secretValue(text[start:])
		if length == 0 {
			continue
		}
		scrubbed.WriteString(text[copied:start] + quote + redacted + quote)
		copied = start + length
		from = copied
	}
	return scrubbed.String() + text[copied:]
}

type assignment struct {
	name        string
	isQuoted    bool
	hasColon    bool
	isParameter bool
}

// secretValue returns the opening quote of a secret at the start of rest and the
// length of the secret with its quotes, or 0 when there is nothing to remove.
func (a assignment) secretValue(rest string) (quote string, length int) {
	if !a.isSecret() {
		return "", 0
	}
	quote = openingQuote.FindString(rest)
	switch {
	case quote != "":
		return quote, len(quote) + quotedLength(rest[len(quote):], quote)
	case !a.isQuoted && a.hasColon && strings.EqualFold(a.name, "token"):
		// "Unexpected token: x" is a parser talking.
		return "", 0
	case a.isParameter:
		return "", len(queryValue.FindString(rest))
	case emptyValue.MatchString(rest):
		return "", 0
	default:
		return "", len(plainValue.FindString(rest))
	}
}

func (a assignment) isSecret() bool {
	name := strings.ToLower(a.name)
	// The header rule has done authorization.
	if strings.HasSuffix(name, "authorization") {
		return false
	}
	return IsSecretKey(name) || (a.isParameter && (name == "sig" || name == "key" || name == "code" || name == "t"))
}

// quotedLength is where a quoted value ends, or the end of its line when it was
// cut off.
func quotedLength(rest, quote string) int {
	for from := 0; ; {
		found := strings.Index(rest[from:], quote)
		if found < 0 {
			break
		}
		end := from + found
		before := strings.TrimRight(rest[:end], `\`)
		if (end-len(before))%2 == 0 {
			return end + len(quote)
		}
		from = end + 1
	}
	if line := strings.IndexByte(rest, '\n'); line >= 0 {
		return line
	}
	return len(rest)
}

// ScrubTags copies tags with credentials removed by name and by content.
func ScrubTags(tags map[string]string) map[string]string {
	scrubbed := make(map[string]string, len(tags))
	for key, value := range tags {
		if IsSecretKey(key) {
			scrubbed[key] = redacted
			continue
		}
		scrubbed[key] = ScrubText(value)
	}
	return scrubbed
}
