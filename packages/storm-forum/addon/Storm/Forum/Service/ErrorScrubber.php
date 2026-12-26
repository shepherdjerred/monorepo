<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

/**
 * Removes credentials from error text and keeps everything else.
 *
 * The policy is that of `packages/bugsink-config/src/scrub.ts`, and the cases in
 * `packages/bugsink-config/contracts/scrub-cases.json` hold every language's copy
 * to it. The patterns run on bytes: every delimiter is ASCII, so they never cut a
 * UTF-8 character. Nothing here throws, because a failed scrub must not leak.
 */
final class ErrorScrubber
{
    private const REDACTED = '[REDACTED]';
    private const MAX_TEXT_BYTES = 8192;

    /** Whole names and endings. "tokens" is a count, so it does not match. */
    private const SECRET_KEY = '/(?:^|[_-])(?:authorization|cookies?|dsn)\z|(?:(?:api|access|private|secret)[_-]?key|secret|password|passwd|token|credentials?|signature)\z/i';

    /** Query parameters that are only secret inside a URL. */
    private const SECRET_PARAMETER = '/^(?:sig|key|code)\z/i';

    private const RULES = [
        '/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|\z)/' => self::REDACTED,
        '~(?:https?://)?(?:canary\.|ptb\.)?discord(?:app)?\.com/api/webhooks/\d+/[\w-]+~i' => self::REDACTED,
        '/\b(?:gh[pousr]_|github_pat_|glpat-|xox[abprs]-)[\w-]{10,}/' => self::REDACTED,
        '/\bsk-[\w-]{16,}/' => self::REDACTED,
        '/\bAKIA[0-9A-Z]{16}\b/' => self::REDACTED,
        '/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/' => self::REDACTED,
        // A known scheme has one credential; any other value runs to the end of the line.
        '/\b((?:proxy-)?authorization(?:\\\\*["\'])?\s*[:=]\s*(?:\\\\*["\'])?)(?:((?:bearer|basic|token)\s+)[^\s"\',}\\\\]+|[^\n\r"\',}\\\\]+)/i' => '${1}${2}' . self::REDACTED,
        '/\b((?:set-)?cookie["\']?:)[^\n\r]+/i' => '${1} ' . self::REDACTED,
        '~\bBearer [\w.+/=-]+~' => 'Bearer ' . self::REDACTED,
        // user:password@host
        '~://[^\s/@"\'?#]+@~' => '://' . self::REDACTED . '@',
    ];

    private const ASSIGNED_NAME = '/(?<![\w-])([\w-]++)((?:\\\\*["\'])?)([ \t]{0,8}[:=][ \t]{0,8})/';
    private const OPENING_QUOTE = '/\G\\\\*["\']/';
    /** An object or list is looked inside instead, and these words say nothing. */
    private const PLAIN_VALUE = '/\G(?!(?:null|undefined|true|false)\b)[^\s"\',}{[\]\\\\][^\s"\',}]*/';
    private const QUERY_VALUE = '/\G[^\s"\'&#]+/';

    public static function isSecretKey(string $key): bool
    {
        return preg_match(self::SECRET_KEY, $key) === 1;
    }

    /** Text cut to 8 KiB of valid UTF-8 without its credentials. */
    public static function scrubText(string $text): string
    {
        $scrubbed = strlen($text) > self::MAX_TEXT_BYTES
            ? mb_strcut($text, 0, self::MAX_TEXT_BYTES, 'UTF-8') . '… [truncated]'
            : $text;
        foreach (self::RULES as $secret => $replacement) {
            $scrubbed = preg_replace($secret, $replacement, $scrubbed);
            if ($scrubbed === null) {
                return self::REDACTED;
            }
        }
        return mb_scrub(self::scrubAssignments($scrubbed), 'UTF-8');
    }

    /**
     * `name=value`, `name: "value"`, `"name":"value"` and `?name=value`. A plain
     * name is passed over without its value, because the value can hold another
     * assignment: `error: PASSWORD=x`.
     */
    public static function scrubAssignments(string $text): string
    {
        $scrubbed = '';
        $copied = 0;
        $from = 0;
        while (preg_match(self::ASSIGNED_NAME, $text, $match, PREG_OFFSET_CAPTURE, $from) === 1) {
            [$assignment, $nameStart] = $match[0];
            $start = $nameStart + strlen($assignment);
            $quote = self::matchAt(self::OPENING_QUOTE, $text, $start);
            $isParameter = $nameStart > 0 && in_array($text[$nameStart - 1], ['?', '&'], true);
            $from = $start;
            if (!self::isSecretName($match[1][0], $isParameter)
                || ($quote === '' && $match[2][0] === '' && self::isParserToken($match[1][0], $match[3][0]))) {
                continue;
            }
            $end = $quote === ''
                ? $start + strlen(self::matchAt($isParameter ? self::QUERY_VALUE : self::PLAIN_VALUE, $text, $start))
                : self::endOfQuoted($text, $start + strlen($quote), $quote);
            if ($end > $start) {
                $scrubbed .= substr($text, $copied, $start - $copied) . $quote . self::REDACTED . $quote;
                $copied = $end;
                $from = $end;
            }
        }
        return preg_last_error() === PREG_NO_ERROR ? $scrubbed . substr($text, $copied) : self::REDACTED;
    }

    private static function matchAt(string $pattern, string $text, int $offset): string
    {
        return preg_match($pattern, $text, $match, 0, $offset) === 1 ? ($match[0] ?? '') : '';
    }

    private static function isSecretName(string $name, bool $isParameter): bool
    {
        // The header rule has done authorization.
        if (str_ends_with(strtolower($name), 'authorization')) {
            return false;
        }
        return self::isSecretKey($name) || ($isParameter && preg_match(self::SECRET_PARAMETER, $name) === 1);
    }

    /** "Unexpected token: x" is a parser talking. */
    private static function isParserToken(string $name, string $separator): bool
    {
        return strtolower($name) === 'token' && str_contains($separator, ':');
    }

    /** Where a quoted value ends, or the end of its line when it was cut off. */
    private static function endOfQuoted(string $text, int $start, string $quote): int
    {
        for ($end = strpos($text, $quote, $start); $end !== false; $end = strpos($text, $quote, $end + 1)) {
            $slashes = 0;
            while ($end - $slashes > $start && $text[$end - $slashes - 1] === '\\') {
                $slashes++;
            }
            if ($slashes % 2 === 0) {
                return $end + strlen($quote);
            }
        }
        $line = strpos($text, "\n", $start);
        return $line === false ? strlen($text) : $line;
    }
}
